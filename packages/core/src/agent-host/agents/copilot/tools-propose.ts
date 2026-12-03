import { defineTool, s, ToolError } from '@vendua/agent-runtime';
import { isDate } from '../../../admin/context.ts';
import type { Sql } from '../../../platform/db.ts';
import {
  AVAILABILITY,
  COUPON_KINDS,
  PAUSE_UNTIL,
  proposeTx,
  type ActionKind,
  type CouponInput,
  type CouponUpdateInput,
  type OperationsInput,
  type PauseInput,
  type PriceInput,
  type ProductInput,
  type SpecialDayInput,
} from '../../../copilot/actions.ts';
import { zonedInstant } from '../../../platform/tz.ts';
import { refused, todayIn, who, type Ctx } from './shared.ts';

// Duá never changes the store: each of these writes a proposal the merchant confirms on its card
// (copilot_actions). The route the card replays already ran once, rolled back, so what can't be
// done is refused here, with the store's reason.

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function propose(ctx: Ctx, kind: ActionKind, input: unknown) {
  const w = await who(ctx);
  try {
    const p = await proposeTx(ctx.tx, {
      tenant: w.tenant,
      merchant: w.merchant,
      turnId: ctx.turnId,
      kind,
      input,
    });
    const ref = `proposta.${p.id.slice(0, 8)}`;
    // the card itself shows every value: the ledger names it, so a reply can point at it without
    // pasting the whole card into a sentence
    ctx.figure(ref, { value: p.id, text: p.title, kind: 'text' });
    const byWhatsApp =
      (ctx.state.context.subject as { channel?: string } | null)?.channel === 'whatsapp';
    return {
      content: `Proposta pronta: o cartão "${p.title}" já mostra cada valor que muda. Nada mudou ainda: só a pessoa aplica, ${byWhatsApp ? 'respondendo SIM aqui no WhatsApp (preço e cupom, só no painel)' : 'tocando em Confirmar no cartão'}. Diga em uma frase o que preparou, sem repetir os valores do cartão; se quiser nomeá-lo, cite {{${ref}}}.`,
      data: { action: p.id, kind },
    };
  } catch (e) {
    return refused(e);
  }
}

export const proposePauseTool = defineTool<PauseInput, Sql>({
  name: 'propose_pause',
  description:
    'Prepara a pausa da loja (para de aceitar pedidos). Use minutes (5 a 10080) para um tempo, ou until="today" (até o fim do dia) ou until="resume" (até a pessoa retomar). message: aviso opcional que os clientes veem.',
  effect: 'write',
  input: s.object({
    minutes: s.int({ min: 5, max: 10_080 }).optional(),
    until: s.enum(PAUSE_UNTIL).optional(),
    message: s.string({ min: 1, max: 200 }).optional(),
  }),
  run: (ctx: Ctx, input) => {
    if ((input.minutes === undefined) === (input.until === undefined))
      throw new ToolError('Informe minutes OU until, um dos dois.');
    return propose(ctx, 'store.pause', input);
  },
});

export const proposeResumeTool = defineTool<Record<string, never>, Sql>({
  name: 'propose_resume',
  description: 'Prepara a volta da loja a aceitar pedidos (encerra a pausa).',
  effect: 'write',
  input: s.object({}),
  run: (ctx: Ctx) => propose(ctx, 'store.resume', {}),
});

export const proposeOperationsTool = defineTool<OperationsInput, Sql>({
  name: 'propose_operations',
  description:
    'Prepara mudança no tempo de preparo (prepTimeMinutes, 1 a 600) e/ou no aviso de muitos pedidos (demand: "high" liga o aviso na loja, "normal" desliga).',
  effect: 'write',
  input: s.object({
    prepTimeMinutes: s.int({ min: 1, max: 600 }).optional(),
    demand: s.enum(['normal', 'high'] as const).optional(),
  }),
  run: (ctx: Ctx, input) => {
    if (input.prepTimeMinutes === undefined && input.demand === undefined)
      throw new ToolError('Diga o que mudar: prepTimeMinutes ou demand.');
    return propose(ctx, 'store.operations', input);
  },
});

export const proposeSpecialDayTool = defineTool<SpecialDayInput, Sql>({
  name: 'propose_special_day',
  description:
    'Prepara um dia especial: a loja fechada (closed=true) ou com outro horário (closed=false com open e close "HH:MM") numa data AAAA-MM-DD de hoje em diante. label: nome opcional ("Natal"). Substitui o que já estiver marcado nesse dia.',
  effect: 'write',
  input: s.object({
    date: s.string({ min: 10, max: 10 }),
    closed: s.boolean(),
    open: s.string({ min: 5, max: 5 }).optional(),
    close: s.string({ min: 5, max: 5 }).optional(),
    label: s.string({ min: 1, max: 60 }).optional(),
  }),
  run: async (ctx: Ctx, input) => {
    if (!isDate(input.date)) throw new ToolError('date é uma data real no formato AAAA-MM-DD.');
    const w = await who(ctx);
    if (input.date < todayIn(w.tz, ctx.now))
      throw new ToolError('Essa data já passou. Confirme o dia com a pessoa.');
    if (
      !input.closed &&
      !(input.open && input.close && HHMM.test(input.open) && HHMM.test(input.close))
    )
      throw new ToolError('Com closed=false, informe open e close (HH:MM).');
    const day: SpecialDayInput = { date: input.date, closed: input.closed };
    if (!input.closed) Object.assign(day, { open: input.open, close: input.close });
    if (input.label) day.label = input.label;
    return propose(ctx, 'store.special_day', day);
  },
});

export const proposeProductTool = defineTool<
  {
    product: string;
    priceCents?: number | undefined;
    availability?: ProductInput['availability'];
    stockQuantity?: number | undefined;
    untrackStock?: boolean | undefined;
  },
  Sql
>({
  name: 'propose_product_change',
  description:
    'Prepara mudança num produto pelo código curto do menu (p3): preço novo em centavos (priceCents), disponibilidade (available, sold_out_today = esgotado só hoje, sold_out, hidden = esconder do cardápio) e/ou estoque contado (stockQuantity; untrackStock=true para não controlar).',
  effect: 'write',
  input: s.object({
    product: s.string({ min: 1, max: 20 }),
    priceCents: s.int({ min: 0, max: 10_000_000 }).optional(),
    availability: s.enum(AVAILABILITY).optional(),
    stockQuantity: s.int({ min: 0, max: 1_000_000 }).optional(),
    untrackStock: s.boolean().optional(),
  }),
  run: (ctx: Ctx, input) => {
    const productId = ctx.resolve(input.product, 'product');
    const p: ProductInput = { productId };
    if (input.priceCents !== undefined) p.priceCents = input.priceCents;
    if (input.availability !== undefined) p.availability = input.availability;
    if (input.untrackStock) p.stockQuantity = null;
    else if (input.stockQuantity !== undefined) p.stockQuantity = input.stockQuantity;
    if (Object.keys(p).length === 1)
      throw new ToolError('Diga o que mudar: priceCents, availability ou stockQuantity.');
    return propose(ctx, 'product.update', p);
  },
});

export const proposePricesTool = defineTool<{ products: string[]; percent: number }, Sql>({
  name: 'propose_price_change',
  description:
    'Prepara um reajuste percentual de preço em vários produtos de uma vez (códigos curtos do menu). percent: -90 a 300, sem zero; a loja arredonda para 10 centavos.',
  effect: 'write',
  input: s.object({
    products: s.array(s.string({ min: 1, max: 20 }), { min: 1, max: 300 }),
    percent: s.int({ min: -90, max: 300 }),
  }),
  run: (ctx: Ctx, input) => {
    if (input.percent === 0) throw new ToolError('percent não pode ser zero.');
    const productIds = [...new Set(input.products.map((a) => ctx.resolve(a, 'product')))];
    const p: PriceInput = { productIds, percent: input.percent };
    return propose(ctx, 'products.price', p);
  },
});

const CODE = /^[A-Za-z0-9_-]{3,32}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** a coupon that ends within minutes of being proposed is a mistake, not a coupon */
const MIN_COUPON_LIFE_MS = 30 * 60_000;

/**
 * A coupon's end as the model wrote it: a bare date is the end of that day in the store's
 * calendar (never UTC midnight, the evening before there); one already past is refused.
 */
async function endsAtOf(ctx: Ctx, raw: string): Promise<string> {
  const day = DAY.exec(raw);
  // a calendar date that exists: 2026-02-31 must not roll into March
  if (day && !isDate(raw))
    throw new ToolError('endsAt é uma data AAAA-MM-DD que existe, ou um horário ISO com fuso.');
  const at = day
    ? zonedInstant(
        (await who(ctx)).tz,
        {
          year: +day[1]!,
          month: +day[2]!,
          day: +day[3]!,
          weekday: new Date(Date.UTC(+day[1]!, +day[2]! - 1, +day[3]!)).getUTCDay(),
        },
        23 * 60 + 59,
      )
    : new Date(raw);
  if (Number.isNaN(at.getTime()))
    throw new ToolError('endsAt é uma data AAAA-MM-DD ou um horário ISO com fuso.');
  if (at.getTime() < ctx.now.getTime() + MIN_COUPON_LIFE_MS)
    throw new ToolError(
      'Essa validade já passou ou acaba em minutos. Pergunte à pessoa até quando o cupom vale.',
    );
  return at.toISOString();
}

export const proposeCouponTool = defineTool<CouponInput, Sql>({
  name: 'propose_coupon',
  description:
    'Prepara um cupom novo. code: 3 a 32 letras/números; kind: percent (value 1–100), fixed (value em centavos) ou free_delivery (value 0). Opcionais: minSubtotalCents, maxDiscountCents, endsAt (AAAA-MM-DD = vale até o fim desse dia; ou ISO com fuso; sem endsAt o cupom não acaba), maxRedemptions, perPhoneLimit, firstOrderOnly, label.',
  effect: 'write',
  input: s.object({
    code: s.string({ min: 3, max: 32 }),
    kind: s.enum(COUPON_KINDS),
    value: s.int({ min: 0, max: 10_000_000 }),
    label: s.string({ min: 1, max: 120 }).optional(),
    minSubtotalCents: s.int({ min: 0, max: 10_000_000 }).optional(),
    maxDiscountCents: s.int({ min: 1, max: 10_000_000 }).optional(),
    endsAt: s.string({ min: 10, max: 40 }).optional(),
    maxRedemptions: s.int({ min: 1, max: 1_000_000 }).optional(),
    perPhoneLimit: s.int({ min: 1, max: 1000 }).optional(),
    firstOrderOnly: s.boolean().optional(),
  }),
  run: async (ctx: Ctx, input) => {
    if (!CODE.test(input.code)) throw new ToolError('code: só letras, números, _ e -.');
    const c: CouponInput = { ...input, code: input.code.toUpperCase() };
    if (input.endsAt) c.endsAt = await endsAtOf(ctx, input.endsAt);
    return propose(ctx, 'coupon.create', c);
  },
});

export const proposeCouponChangeTool = defineTool<
  {
    coupon: string;
    active?: boolean | undefined;
    endsAt?: string | undefined;
    noEnd?: boolean | undefined;
    maxRedemptions?: number | undefined;
  },
  Sql
>({
  name: 'propose_coupon_change',
  description:
    'Prepara mudança num cupom pelo código curto (c2): desativar/reativar (active), nova validade (endsAt AAAA-MM-DD = até o fim desse dia, ou ISO com fuso; noEnd=true tira a data) ou limite de usos (maxRedemptions).',
  effect: 'write',
  input: s.object({
    coupon: s.string({ min: 1, max: 20 }),
    active: s.boolean().optional(),
    endsAt: s.string({ min: 10, max: 40 }).optional(),
    noEnd: s.boolean().optional(),
    maxRedemptions: s.int({ min: 1, max: 1_000_000 }).optional(),
  }),
  run: async (ctx: Ctx, input) => {
    const p: CouponUpdateInput = { couponId: ctx.resolve(input.coupon, 'coupon') };
    if (input.active !== undefined) p.active = input.active;
    if (input.noEnd) p.endsAt = null;
    else if (input.endsAt !== undefined) p.endsAt = await endsAtOf(ctx, input.endsAt);
    if (input.maxRedemptions !== undefined) p.maxRedemptions = input.maxRedemptions;
    if (Object.keys(p).length === 1)
      throw new ToolError('Diga o que mudar: active, endsAt ou maxRedemptions.');
    return propose(ctx, 'coupon.update', p);
  },
});

const proposeLinkOptionsTool = defineTool<
  { source: string; group: string; products: string[] },
  Sql
>({
  name: 'propose_link_option_group',
  description:
    'Prepara vínculo de um grupo de opções de um produto para outros produtos. Use os códigos de produto do catálogo e o nome exato do grupo. A pessoa confirma no cartão.',
  effect: 'write',
  input: s.object({
    source: s.string({ min: 1, max: 20 }),
    group: s.string({ min: 1, max: 60 }),
    products: s.array(s.string({ min: 1, max: 20 }), { min: 1, max: 60 }),
  }),
  run: async (ctx: Ctx, input) => {
    const source = ctx.resolve(input.source, 'product');
    const groups = await ctx.tx<{ id: string; name: string }[]>`
      select id, name from modifier_groups where tenant_id = ${ctx.tenantId} and product_id = ${source}
      order by sort
    `;
    const matches = groups.filter(
      (group) =>
        group.name.toLocaleLowerCase('pt-BR') === input.group.trim().toLocaleLowerCase('pt-BR'),
    );
    if (matches.length !== 1)
      throw new ToolError(
        `Confirme um grupo pelo nome. Grupos deste produto: ${groups.map((group) => group.name).join(', ') || 'nenhum'}.`,
      );
    const productIds = [
      ...new Set(input.products.map((code) => ctx.resolve(code, 'product'))),
    ].filter((id) => id !== source);
    if (!productIds.length) throw new ToolError('Indique pelo menos um produto de destino.');
    return propose(ctx, 'products.link_options', { groupId: matches[0]!.id, productIds });
  },
});

export const PROPOSE_TOOLS = [
  proposePauseTool,
  proposeResumeTool,
  proposeOperationsTool,
  proposeSpecialDayTool,
  proposeProductTool,
  proposePricesTool,
  proposeLinkOptionsTool,
  proposeCouponTool,
  proposeCouponChangeTool,
];
