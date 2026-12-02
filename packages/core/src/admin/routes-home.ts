import { printTroubleTx } from '../modules/printing/jobs.ts';
import type { Sql } from '../platform/db.ts';
import { HttpError, bodyJson } from '../platform/http.ts';
import { audit } from './audit.ts';
import { waLinkedTx } from '../store-whatsapp/proactive.ts';
import { roleAtLeast, type AdminDeps, type Role } from './context.ts';
import { handlers } from './handlers.ts';
import { onboardingOf, setupChecklist } from './routes-onboarding.ts';
import { demandOf, loadSettings, statusOf } from './routes-store.ts';

// Início in one read: the living header, "precisa de você", the setup checklist
// and the live feed. Everything is scoped to the store's local day.

export function mountHome(d: AdminDeps) {
  const { admin } = d;
  const { read, write, named } = handlers(d);

  admin.get(
    '/home',
    named('home').read('attendant', async (tx, t, m) => {
      const s = await loadSettings(tx, t.id);
      const tz = s.hours?.timezone || 'America/Sao_Paulo';
      const st = statusOf(s);
      const manager = roleAtLeast(m.role, 'manager');
      // every read below is independent: one batch, one round trip
      const [
        [todayRow],
        spark,
        waitingRows,
        inProgressRows,
        platform,
        pix,
        low,
        lowInsumos,
        wl,
        { checklist, orders: totalOrders },
        feed,
        liveRows,
        best,
        [busiestRow],
        prints,
      ] = await Promise.all([
        tx<
          {
            salesCents: number;
            orders: number;
            lastWeekSalesCents: number;
            lastWeekOrders: number;
          }[]
        >`
          with bounds as (
            select (date_trunc('day', now() at time zone ${tz}) at time zone ${tz}) as day_start,
                   now() - (date_trunc('day', now() at time zone ${tz}) at time zone ${tz}) as elapsed
          )
          select
            coalesce(sum(total_cents) filter (where coalesce(sale_at, placed_at) >= b.day_start), 0)::int as "salesCents",
            count(*) filter (where coalesce(sale_at, placed_at) >= b.day_start)::int as orders,
            -- same weekday last week, up to the same time of day: a fair "vs."
            coalesce(sum(total_cents) filter (
              where coalesce(sale_at, placed_at) >= b.day_start - interval '7 days' and coalesce(sale_at, placed_at) < b.day_start - interval '7 days' + b.elapsed
            ), 0)::int as "lastWeekSalesCents",
            count(*) filter (
              where coalesce(sale_at, placed_at) >= b.day_start - interval '7 days' and coalesce(sale_at, placed_at) < b.day_start - interval '7 days' + b.elapsed
            )::int as "lastWeekOrders"
          from bounds b left join orders o on o.tenant_id = ${t.id} and o.state not in ('cancelled', 'refunded')
            and coalesce(o.sale_at, o.placed_at) >= b.day_start - interval '7 days'
          group by b.day_start, b.elapsed
        `,
        tx<{ date: string; salesCents: number }[]>`
        select d::date::text as date,
               coalesce(sum(o.total_cents), 0)::int as "salesCents"
        from generate_series((now() at time zone ${tz})::date - 6, (now() at time zone ${tz})::date, interval '1 day') d
        left join orders o on o.tenant_id = ${t.id} and o.state not in ('cancelled', 'refunded')
          and (coalesce(o.sale_at, o.placed_at) at time zone ${tz})::date = d::date
        group by d order by d
      `,
        tx<{ n: number; late: number; oldest: string | null }[]>`
          select count(*)::int as n,
                 count(*) filter (where placed_at < now() - make_interval(mins => ${s.accept_target_minutes ?? 5}))::int as late,
                 min(placed_at) as oldest
          from orders where tenant_id = ${t.id} and state = 'placed'
            and (scheduled_for is null or scheduled_for <= (now() at time zone ${tz})::date)
        `,
        tx<{ n: number }[]>`
          select count(*)::int as n from orders
          where tenant_id = ${t.id} and state in ('confirmed', 'preparing', 'ready', 'out_for_delivery')
        `,
        platformAttention(tx, t.id, m.role, !!s.billing_hold),
        manager
          ? tx<{ n: number }[]>`
              select count(*)::int as n from orders
              where tenant_id = ${t.id} and payment ->> 'method' = 'pix' and payment ->> 'status' = 'pending'
                and state not in ('cancelled', 'refunded') and placed_at > now() - interval '3 days'
            `
          : [],
        manager
          ? tx<{ id: string; name: string; stock: number }[]>`
              select id, name, stock_quantity as stock from products
              where tenant_id = ${t.id} and status = 'active' and stock_quantity is not null
                and (stock_quantity = 0 or (low_stock_threshold is not null and stock_quantity <= low_stock_threshold))
              order by stock_quantity limit 5
            `
          : [],
        // insumos at zero, below it or in their aviso: one line, the list is on their screen
        manager
          ? tx<{ n: number; name: string | null }[]>`
              select count(*)::int as n, min(name) filter (where stock_milli <= 0) as name
              from ingredients
              where tenant_id = ${t.id} and stock_milli is not null
                and (stock_milli <= 0 or (low_milli is not null and stock_milli <= low_milli))
            `
          : [],
        manager
          ? tx<{ id: string; name: string; n: number }[]>`
              select p.id, p.name, count(*)::int as n from notify_requests n join products p on p.id = n.product_id
              where n.tenant_id = ${t.id} and n.subject = 'product' and n.notified_at is null
                and p.deleted_at is null
              group by p.id order by n desc limit 3
            `
          : [],
        setupChecklist(tx, t.id, s),
        // each order once, at its latest step: four steps of one order pushed the others out
        tx`
          select * from (
            select distinct on (e.order_id) e.at, e.to_state as "to", e.from_state as "from", e.actor,
                   o.id as "orderId", o.number, o.customer ->> 'name' as name, o.total_cents as "totalCents"
            from order_events e join orders o on o.id = e.order_id
            where e.tenant_id = ${t.id} and e.at > now() - interval '24 hours'
            order by e.order_id, e.at desc, e.id desc
          ) last order by at desc limit 8
        `,
        tx<{ visitors: number; carts: number }[]>`
          select count(distinct session_id) filter (where name in ('page_view', 'product_view'))::int as visitors,
                 count(distinct session_id) filter (where name = 'add_to_cart')::int as carts
          from analytics_events where tenant_id = ${t.id} and at > now() - interval '30 minutes'
        `,
        tx`
          select i.product_id as "productId", (array_agg(i.name))[1] as name, sum(i.qty)::int as qty,
                 (select url from product_media m where m.product_id = i.product_id order by sort limit 1) as "imageUrl"
          from order_items i join orders o on o.id = i.order_id
          where o.tenant_id = ${t.id} and o.state not in ('cancelled', 'refunded')
            and coalesce(o.sale_at, o.placed_at) >= (date_trunc('day', now() at time zone ${tz}) at time zone ${tz})
          group by i.product_id order by qty desc limit 3
        `,
        tx<{ hour: number; orders: number }[]>`
          select extract(hour from coalesce(sale_at, placed_at) at time zone ${tz})::int as hour, count(*)::int as orders
          from orders where tenant_id = ${t.id} and state not in ('cancelled', 'refunded')
            and coalesce(sale_at, placed_at) >= (date_trunc('day', now() at time zone ${tz}) at time zone ${tz})
          group by 1 order by 2 desc limit 1
        `,
        printTroubleTx(tx, t.id),
      ]);
      const today = todayRow ?? {
        salesCents: 0,
        orders: 0,
        lastWeekSalesCents: 0,
        lastWeekOrders: 0,
      };
      const busiest = busiestRow ?? null;
      const waiting = waitingRows[0]!;
      const inProgress = inProgressRows[0]!.n;
      const live = liveRows[0]!;

      const attention: {
        kind: string;
        count: number;
        title: string;
        detail?: string;
        href: string;
        productId?: string;
      }[] = [];
      if (waiting.n > 0)
        attention.push({
          kind: 'orders_waiting',
          count: waiting.n,
          title:
            waiting.n === 1 ? '1 pedido esperando você' : `${waiting.n} pedidos esperando você`,
          ...(waiting.late ? { detail: `${waiting.late} passou do tempo de aceite` } : {}),
          href: '/pedidos',
        });
      if (st.status !== 'open' && inProgress > 0)
        attention.push({
          kind: 'closed_with_orders',
          count: inProgress,
          title: `A loja está ${st.status === 'paused' ? 'pausada' : 'fechada'} com pedidos em andamento`,
          href: '/pedidos',
        });
      attention.push(...platform);
      if (prints.length) {
        const p = prints[0]!;
        const orders = new Set(prints.map((x) => x.orderId)).size;
        attention.push({
          kind: 'print_failed',
          count: orders,
          title:
            orders === 1
              ? `A comanda do pedido #${p.number} não imprimiu`
              : `As comandas de ${orders} pedidos não imprimiram`,
          detail: p.waiting
            ? `${p.printer} não respondeu. Confira se o aparelho está ligado.`
            : `${p.printer}: ${p.error ?? 'falha ao imprimir'}`,
          href: orders === 1 ? `/pedidos/${p.orderId}` : '/impressoras',
        });
      }
      if (manager) {
        const pendingPix = pix[0]!.n;
        if (pendingPix)
          attention.push({
            kind: 'pix_to_confirm',
            count: pendingPix,
            title: pendingPix === 1 ? '1 Pix para conferir' : `${pendingPix} Pix para conferir`,
            detail: 'Confira no seu banco e marque como pago',
            href: '/pagamentos',
          });
        for (const p of low)
          attention.push({
            kind: 'low_stock',
            count: p.stock,
            title: p.stock === 0 ? `${p.name} acabou` : `${p.name}: só ${p.stock} no estoque`,
            href: `/cardapio/estoque?p=${p.id}`,
            productId: p.id,
          });
        const li = lowInsumos[0];
        if (li?.n)
          attention.push({
            kind: 'low_stock',
            count: li.n,
            title:
              li.n === 1
                ? li.name
                  ? `${li.name} acabou`
                  : '1 insumo para repor'
                : `${li.n} insumos para repor`,
            detail: 'Veja a lista de compras',
            href: '/cardapio/insumos',
          });
        for (const w of wl)
          attention.push({
            kind: 'waitlist',
            count: w.n,
            title: `${w.n} ${w.n === 1 ? 'pessoa quer' : 'pessoas querem'} ${w.name}`,
            detail: 'Avise quando voltar',
            href: '/marketing/lembretes',
            productId: w.id,
          });
        // with WhatsApp linked they hear it on opening; without it only the store can tell them
        const openWaiters = (
          await tx<{ n: number }[]>`
            select count(*)::int as n from notify_requests
            where tenant_id = ${t.id} and subject = 'store' and notified_at is null`
        )[0]!.n;
        if (openWaiters && !(await waLinkedTx(tx, t.id)))
          attention.push({
            kind: 'waitlist_open',
            count: openWaiters,
            title: `${openWaiters} ${openWaiters === 1 ? 'pessoa quer' : 'pessoas querem'} saber quando abrir`,
            detail: 'Conecte o WhatsApp para avisar sozinho',
            href: '/whatsapp',
          });
      }

      const ob = onboardingOf(s);

      return {
        greetingName: m.name.split(' ')[0],
        timezone: tz,
        status: {
          status: st.status,
          resumesAt: st.resumesAt ?? null,
          changesAt: st.resumesAt ?? st.closesAt ?? null,
          override: s.status_override,
        },
        demand: demandOf(s),
        hours: s.hours,
        specialDays: s.special_days ?? [],
        today: {
          ...today,
          avgTicketCents: today.orders ? Math.round(today.salesCents / today.orders) : 0,
        },
        spark,
        waiting,
        inProgress,
        attention: attention.slice(0, 6),
        checklist,
        onboarding: {
          finished: !!ob.finishedAt,
          dismissed: !!ob.dismissedAt,
          from: ob.from,
          step: ob.step,
          resetAt: ob.resetAt,
        },
        totalOrders,
        feed,
        live,
        best,
        busiest,
      };
    }),
  );

  // "Quanto o site já poupou": own-site sales against the commission the owner says their
  // delivery app charges. PDV sales never went through an app, so they don't count.
  admin.get(
    '/home/savings',
    read('manager', (tx, t) => savingsOf(tx, t.id)),
  );
  admin.put(
    '/home/savings',
    write('owner', async (tx, t, m, c) => {
      const body = await bodyJson(c, 1024);
      const p = body.feePercent;
      if (
        p !== null &&
        p !== 0 &&
        (typeof p !== 'number' || !Number.isFinite(p) || p < 1 || p > 50)
      )
        throw new HttpError(422, 'BAD_REQUEST', 'feePercent must be 1–50, 0 (no app) or null', {
          field: 'feePercent',
        });
      const bp = p === null ? null : Math.round(p * 100);
      await tx`update store_settings set marketplace_fee_bp = ${bp} where tenant_id = ${t.id}`;
      await audit(tx, t.id, m, {
        action: 'store.marketplace_fee',
        entity: 'store',
        summary:
          bp === null || bp === 0
            ? 'disse que não usa app de delivery'
            : `comissão do app de delivery: ${(bp / 100).toLocaleString('pt-BR')}%`,
      });
      return { status: 200, body: await savingsOf(tx, t.id) };
    }),
  );
}

async function savingsOf(tx: Sql, tenantId: string) {
  const [r] = await tx<
    {
      bp: number | null;
      monthOrders: number;
      monthSalesCents: number;
      monthFeeCents: number;
      allOrders: number;
      allFeeCents: number;
      since: string | null;
    }[]
  >`
    with s as (
      select marketplace_fee_bp as bp, coalesce(hours ->> 'timezone', 'America/Sao_Paulo') as tz
      from store_settings where tenant_id = ${tenantId}
    ), o as (
      select o.total_cents, o.placed_at,
             o.placed_at >= (date_trunc('month', now() at time zone s.tz) at time zone s.tz) as this_month
      from orders o, s
      where o.tenant_id = ${tenantId} and o.source <> 'pdv'
        and o.state not in ('cancelled', 'refunded')
    )
    select s.bp,
           (select count(*) from o where this_month)::int as "monthOrders",
           (select coalesce(sum(total_cents), 0) from o where this_month)::bigint::int as "monthSalesCents",
           -- per order, rounded half up: what the app would have kept of each one
           (select coalesce(sum((total_cents::bigint * s.bp + 5000) / 10000), 0) from o where this_month)::bigint::int
             as "monthFeeCents",
           (select count(*) from o)::int as "allOrders",
           (select coalesce(sum((total_cents::bigint * s.bp + 5000) / 10000), 0) from o)::bigint::int as "allFeeCents",
           (select min(placed_at)::date::text from o) as since
    from s`;
  return {
    feePercent: r?.bp == null ? null : r.bp / 100,
    month: {
      orders: r?.monthOrders ?? 0,
      salesCents: r?.monthSalesCents ?? 0,
      feeCents: r?.bp == null ? 0 : r.monthFeeCents,
    },
    all: { orders: r?.allOrders ?? 0, feeCents: r?.bp == null ? 0 : r.allFeeCents },
    since: r?.since ?? null,
  };
}

type Attention = {
  kind: string;
  count: number;
  title: string;
  detail?: string;
  href: string;
};

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** The plan, Mercado Pago, missed alerts and platform incidents — above stock and waitlists. */
async function platformAttention(
  tx: Sql,
  tenantId: string,
  role: Role,
  billingHold: boolean,
): Promise<Attention[]> {
  const out: Attention[] = [];
  const owner = roleAtLeast(role, 'owner');
  const manager = roleAtLeast(role, 'manager');
  // independent reads: one batch
  const [subs, invs, mps, missedRows, incidents] = await Promise.all([
    owner
      ? tx<
          {
            status: string;
            trial_ends_at: Date | null;
            cancel_at_period_end: boolean;
            ever_paid: boolean;
          }[]
        >`
          select status, trial_ends_at, cancel_at_period_end,
                 exists (select 1 from invoices where tenant_id = ${tenantId} and status = 'paid') as ever_paid
          from subscriptions where tenant_id = ${tenantId}
        `
      : [],
    owner
      ? tx<{ n: number; due: Date | null; cents: number | null }[]>`
          select count(*)::int as n, min(due_at) as due,
                 (array_agg(amount_cents order by due_at))[1] as cents
          from invoices
          where tenant_id = ${tenantId} and status = 'open' and kind = 'period'
            and due_at < now() + interval '5 days'
        `
      : [],
    manager
      ? tx<
          { status: string }[]
        >`select status from payment_connections where tenant_id = ${tenantId}`
      : [],
    tx<{ n: number }[]>`
      select count(*)::int as n from orders o
      where o.tenant_id = ${tenantId} and o.placed_at > now() - interval '24 hours'
        and exists (
          select 1 from push_attempts a where a.tenant_id = o.tenant_id and a.channel = 'push'
            and a.event in ('order.placed', 'order.reminder') and a.ref = o.id::text
        )
        and not exists (
          select 1 from push_attempts a where a.tenant_id = o.tenant_id and a.channel = 'push'
            and a.event in ('order.placed', 'order.reminder') and a.ref = o.id::text and a.result = 'ok'
        )
    `,
    tx<{ title: string; body: string | null }[]>`
      select title, body from platform_incidents where resolved_at is null order by started_at desc
    `,
  ]);
  if (owner) {
    const sub = subs[0];
    if (billingHold && sub?.status === 'pending')
      out.push(
        // a trial that never converted, not a store that paid once and came back later
        sub.trial_ends_at && !sub.ever_paid
          ? {
              kind: 'billing_pending',
              count: 1,
              title: 'O teste grátis acabou e a loja parou de receber pedidos',
              detail: 'Pague o plano em Conta para ela voltar na hora',
              href: '/conta',
            }
          : {
              kind: 'billing_pending',
              count: 1,
              title: 'Sua loja abre quando o primeiro pagamento do plano for confirmado',
              detail: 'Pague a primeira fatura em Conta',
              href: '/conta',
            },
      );
    // the last days of a free trial (ADR 0025): how it goes on is the owner's choice in Conta
    if (sub?.status === 'trialing' && sub.trial_ends_at && !sub.cancel_at_period_end) {
      const left = Math.ceil((sub.trial_ends_at.getTime() - Date.now()) / 86_400_000);
      if (left <= 3)
        out.push({
          kind: 'trial_ending',
          count: Math.max(left, 0),
          title:
            left <= 0
              ? 'Seu teste grátis acaba hoje'
              : left === 1
                ? 'Seu teste grátis acaba amanhã'
                : `Seu teste grátis acaba em ${left} dias`,
          detail: 'Escolha Pix ou cartão em Conta para a loja seguir aberta',
          href: '/conta',
        });
    }
    if (sub?.status === 'past_due')
      out.push({
        kind: 'billing_past_due',
        count: 1,
        title: 'O pagamento do plano está atrasado',
        detail: 'Regularize em Conta para a loja continuar no ar',
        href: '/conta',
      });
    const inv = invs[0]!;
    if (inv.n > 0 && !out.some((a) => a.kind === 'billing_pending' || a.kind === 'trial_ending')) {
      const days = Math.ceil((new Date(inv.due!).getTime() - Date.now()) / 86_400_000);
      out.push({
        kind: 'invoice_open',
        count: inv.n,
        title:
          days < 0
            ? 'A fatura do plano venceu'
            : days === 0
              ? 'A fatura do plano vence hoje'
              : days === 1
                ? 'A fatura do plano vence amanhã'
                : `A fatura do plano vence em ${days} dias`,
        ...(inv.cents != null ? { detail: `${brl(inv.cents)} · pague em Conta` } : {}),
        href: '/conta',
      });
    }
  }
  if (manager) {
    const mp = mps[0]?.status;
    if (mp === 'expiring')
      out.push({
        kind: 'mp_expiring',
        count: 1,
        title: 'A conexão com o Mercado Pago vai expirar',
        detail: 'Reconecte para continuar recebendo Pix e cartão online',
        href: '/loja/pagamentos',
      });
    else if (mp === 'disconnected')
      out.push({
        kind: 'mp_disconnected',
        count: 1,
        title: 'O Mercado Pago foi desconectado',
        detail: 'Pix automático e cartão online ficam desligados até você reconectar',
        href: '/loja/pagamentos',
      });
    else if (mp === 'restricted')
      out.push({
        kind: 'mp_restricted',
        count: 1,
        title: 'O Mercado Pago restringiu sua conta',
        detail: 'Veja no app do Mercado Pago o que falta resolver',
        href: '/loja/pagamentos',
      });
  }
  const missed = missedRows[0]!.n;
  if (missed)
    out.push({
      kind: 'alerts_failing',
      count: missed,
      title:
        missed === 1
          ? 'O aviso de 1 pedido não chegou em nenhum aparelho'
          : `Os avisos de ${missed} pedidos não chegaram em nenhum aparelho`,
      detail: 'Confira as notificações no seu perfil',
      href: '/perfil',
    });
  if (incidents.length)
    out.push({
      kind: 'incident',
      count: incidents.length,
      title: incidents[0]!.title,
      detail: incidents[0]!.body ?? 'A equipe da Venduá já está resolvendo',
      href: '/ajuda',
    });
  return out;
}
