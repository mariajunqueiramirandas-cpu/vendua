import { Info } from '@phosphor-icons/react';
import type { Reports } from '../../lib/api.ts';
import { num } from '../../lib/format.ts';
import { barWidth, Funnel, shareLabel } from '../../ui/charts.tsx';
import { cn } from '../../ui/cn.ts';
import { MoreOptions } from '../../ui/Disclosure.tsx';

type FunnelData = Reports['funnel'];

/** What the funnel section holds: who came, how far they got, and where the checkout loses them. */
export function FunnelCard({ funnel: f }: { funnel: FunnelData }) {
  return (
    <>
      <Audience f={f} />
      <Funnel
        title="Do olhar ao pedido"
        summary={funnelSummary(f)}
        steps={[
          { label: 'Sessões na loja', value: f.visits },
          { label: 'Viram um produto', value: f.productViews },
          { label: 'Montaram sacola', value: f.carts },
          { label: 'Foram pagar', value: f.checkouts },
          { label: 'Pediram', value: f.orders },
        ]}
      />
      {f.checkoutSteps && f.checkoutSteps.dados > 0 ? (
        <CheckoutSteps steps={f.checkoutSteps} />
      ) : null}
    </>
  );
}

/**
 * Visitors are only known from the day stores began telling them apart, so a period that starts
 * earlier has views with no visitor behind them. Mostly those: "2 visitantes" next to 2.813 views
 * would be wrong, so the two numbers wait. Some of those: they show, with what's missing.
 */
function visitorCoverage(f: FunnelData): 'none' | 'partial' | 'full' {
  if (f.uniqueVisitors === 0 && f.visits > 0) return 'none';
  if (f.unlinkedViews <= 0 || f.pageviews <= 0) return 'full';
  const coverage = Math.max(0, f.pageviews - f.unlinkedViews) / f.pageviews;
  return coverage < 0.2 ? 'none' : coverage < 0.99 ? 'partial' : 'full';
}

function Audience({ f }: { f: FunnelData }) {
  const coverage = visitorCoverage(f);
  const known = coverage !== 'none';
  const note =
    coverage === 'none'
      ? 'A contagem de visitantes é recente e ainda não cobre este período.'
      : coverage === 'partial'
        ? `Medição parcial: ${num(f.unlinkedViews)} ${f.unlinkedViews === 1 ? 'visualização ficou' : 'visualizações ficaram'} sem identificação.`
        : null;
  const stats: [string, number | null][] = [
    ['Visualizações', f.pageviews],
    ['Sessões', f.visits],
    ['Visitantes', known ? f.uniqueVisitors : null],
    ['Voltaram', known ? f.returningVisitors : null],
  ];
  return (
    <div className="@container mb-6">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md bg-line ring-1 ring-line @md:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label} className="flex flex-col justify-between gap-0.5 bg-surface px-3.5 py-3">
            <dt className="t-caption whitespace-nowrap text-muted">{label}</dt>
            <dd className={cn('t-title-2', value === null && 'text-muted')}>
              {value === null ? (
                <>
                  <span aria-hidden>—</span>
                  <span className="sr-only">sem medição</span>
                </>
              ) : (
                num(value)
              )}
            </dd>
          </div>
        ))}
      </dl>
      {note ? (
        <p className="t-caption mt-2.5 flex items-start gap-1.5 text-muted">
          <Info className="mt-px size-4 shrink-0" aria-hidden /> {note}
        </p>
      ) : null}
    </div>
  );
}

/** The checkout, step by step: each count reached the step, and who isn't in the next stopped there. */
function CheckoutSteps({ steps: s }: { steps: NonNullable<FunnelData['checkoutSteps']> }) {
  const rows = [
    { label: 'Dados', value: s.dados, next: s.entrega },
    { label: 'Entrega', value: s.entrega, next: s.pagamento },
    { label: 'Pagamento', value: s.pagamento, next: s.submitted },
    { label: 'Confirmaram', value: s.submitted, next: s.submitted },
  ].map((r) => ({ ...r, stopped: Math.max(0, r.value - r.next) }));
  const most = Math.max(...rows.map((r) => r.stopped));
  const worst = rows.find((r) => most > 0 && r.stopped === most);
  const finished = shareLabel(s.submitted, s.dados);
  return (
    <div className="mt-5">
      <MoreOptions
        label="Dentro do pagamento"
        summary={
          worst
            ? `Onde mais param: ${worst.label} (${num(most)} de ${num(worst.value)})`
            : 'Quem começou foi até o fim.'
        }
      >
        <ol className="space-y-3">
          {rows.map((r, i) => {
            const last = i === rows.length - 1;
            const share = shareLabel(r.stopped, r.value);
            return (
              <li
                key={r.label}
                className="grid grid-cols-[5.75rem_minmax(0,1fr)_auto] items-center gap-x-3"
              >
                <span className="t-body">{r.label}</span>
                <span aria-hidden className="h-2 overflow-hidden rounded-full bg-sunken">
                  <span
                    className={cn(
                      'block h-2 rounded-full',
                      last ? 'bg-(--chart-now)' : 'bg-(--chart)',
                    )}
                    style={{ width: `${barWidth(r.value, s.dados)}%` }}
                  />
                </span>
                <span className="t-body tnum text-right font-semibold">{num(r.value)}</span>
                {last ? (
                  finished ? (
                    <span className="t-caption tnum col-span-2 col-start-2 text-muted">
                      {finished} de quem começou
                    </span>
                  ) : null
                ) : r.stopped > 0 ? (
                  <span
                    className={cn(
                      't-caption tnum col-span-2 col-start-2',
                      r === worst ? 'font-semibold text-warning' : 'text-muted',
                    )}
                  >
                    {num(r.stopped)} {r.stopped === 1 ? 'parou' : 'pararam'} aqui ({share})
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </MoreOptions>
    </div>
  );
}

export function funnelSummary({ visits, orders }: Pick<FunnelData, 'visits' | 'orders'>) {
  if (!visits) return 'Ainda sem sessões medidas nesse período.';
  if (!orders) return 'Nenhuma sessão virou pedido nesse período.';
  // an order can close a session from the day before the period
  if (orders > visits) return 'Mais pedidos que sessões medidas nesse período.';
  const rate = (orders / visits) * 100;
  if (rate < 0.1) return 'Menos de 0,1% das sessões viraram pedido.';
  return `${rate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% das sessões viraram pedido.`;
}
