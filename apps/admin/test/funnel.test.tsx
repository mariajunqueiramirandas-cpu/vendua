/// <reference types="bun" />
import { afterEach, describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FunnelCard, funnelSummary } from '../src/features/reports/FunnelCard.tsx';
import type { Reports } from '../src/lib/api.ts';
import { Funnel, shareLabel } from '../src/ui/charts.tsx';

let root: Root | undefined;
let box: HTMLDivElement;
async function render(child: ReactNode) {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(child));
}
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
});

const steps = (...values: number[]) => values.map((value, i) => ({ label: `etapa ${i}`, value }));
const items = () => [...box.querySelectorAll('li')];
const widths = () =>
  [...box.querySelectorAll<HTMLElement>('[data-bar]')].map((b) => parseFloat(b.style.width));
const button = (text: string) =>
  [...box.querySelectorAll('button')].find((b) => b.textContent?.includes(text));

describe('Funnel', () => {
  test('the table counts sessions unless told otherwise', async () => {
    await render(<Funnel title="t" summary="s" steps={steps(2813, 84)} />);
    act(() => button('ver tabela')!.click());
    expect([...box.querySelectorAll('th')].map((h) => h.textContent)).toEqual(['etapa', 'sessões']);
    expect([...box.querySelectorAll('td')].map((c) => c.textContent)).toContain('2.813');
  });

  test('the table takes another unit', async () => {
    await render(<Funnel title="t" summary="s" unit="conversas" steps={steps(3, 2)} />);
    act(() => button('ver tabela')!.click());
    expect(box.querySelectorAll('th')[1]!.textContent).toBe('conversas');
  });

  test('each step says its share of the one before, and only the worst drop is called out', async () => {
    await render(<Funnel title="t" summary="s" steps={steps(277, 84, 64, 58, 40)} />);
    const text = items().map((li) => li.textContent);
    expect(text[0]).not.toContain('%');
    expect(text[1]).toContain('30% da etapa anterior');
    expect(text[1]).toContain('maior queda: −193');
    expect(text[4]).toContain('69% da etapa anterior');
    expect(box.querySelectorAll('[data-worst]')).toHaveLength(1);
  });

  test('too few sessions call out no drop', async () => {
    await render(<Funnel title="t" summary="s" steps={steps(5, 1)} />);
    expect(box.textContent).not.toContain('maior queda');
  });

  test('an empty step and a count that outgrows the one before stay in range', async () => {
    await render(<Funnel title="t" summary="s" steps={steps(10, 0, 4, 25)} />);
    expect(widths()).toEqual([100, 0, 40, 100]);
    const text = items().map((li) => li.textContent);
    expect(text[1]).toContain('0% da etapa anterior');
    expect(text[2]).not.toContain('%');
    expect(text[3]).not.toContain('%');
  });

  test('no data draws nothing and divides by nothing', async () => {
    await render(<Funnel title="t" summary="s" steps={steps(0, 0, 0)} />);
    expect(widths()).toEqual([0, 0, 0]);
    expect(box.textContent).not.toMatch(/NaN|Infinity|%/);
  });

  test('shares never round to a 0% or 100% that is not one', () => {
    expect(shareLabel(1, 854)).toBe('<1%');
    expect(shareLabel(853, 854)).toBe('99%');
    expect(shareLabel(854, 854)).toBe('100%');
  });
});

const funnel = (over: Partial<Reports['funnel']> = {}): Reports['funnel'] => ({
  visits: 277,
  pageviews: 903,
  uniqueVisitors: 210,
  returningVisitors: 34,
  unlinkedViews: 0,
  productViews: 84,
  carts: 64,
  checkouts: 58,
  orders: 40,
  ...over,
});
const stat = (label: string) =>
  [...box.querySelectorAll('dt')].find((d) => d.textContent === label)!.nextElementSibling!
    .textContent;

describe('FunnelCard', () => {
  test('a period visitors barely cover shows a dash, not a misleading 2 and 0', async () => {
    await render(
      <FunnelCard
        funnel={funnel({
          visits: 854,
          pageviews: 2813,
          unlinkedViews: 2811,
          uniqueVisitors: 2,
          returningVisitors: 0,
        })}
      />,
    );
    expect(stat('Visualizações')).toBe('2.813');
    expect(stat('Sessões')).toBe('854');
    expect(stat('Visitantes')).toStartWith('—');
    expect(stat('Voltaram')).toStartWith('—');
    expect(box.textContent).toContain('A contagem de visitantes é recente');
    expect(box.textContent).not.toMatch(/navegador|por aba/i);
  });

  test('sessions with no visitor at all show a dash too', async () => {
    await render(<FunnelCard funnel={funnel({ uniqueVisitors: 0, returningVisitors: 0 })} />);
    expect(stat('Visitantes')).toStartWith('—');
  });

  test('partial coverage, from 20% on, shows the numbers and what is missing', async () => {
    await render(<FunnelCard funnel={funnel({ pageviews: 1000, unlinkedViews: 800 })} />);
    expect(stat('Visitantes')).toBe('210');
    expect(stat('Voltaram')).toBe('34');
    expect(box.textContent).toContain(
      'Medição parcial: 800 visualizações ficaram sem identificação.',
    );
  });

  test('full coverage needs no note', async () => {
    await render(<FunnelCard funnel={funnel()} />);
    expect(stat('Visitantes')).toBe('210');
    expect(box.textContent).not.toMatch(/Medição parcial|contagem de visitantes/);
  });

  test('the checkout breakdown says where people stopped', async () => {
    await render(
      <FunnelCard
        funnel={funnel({ checkoutSteps: { dados: 58, entrega: 55, pagamento: 43, submitted: 40 } })}
      />,
    );
    const toggle = button('Dentro do pagamento')!;
    expect(toggle.textContent).toContain('Onde mais param: Entrega (12 de 55)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    act(() => toggle.click());
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(panel.hidden).toBe(false);
    const rows = [...panel.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual([
      'Dados583 pararam aqui (5%)',
      'Entrega5512 pararam aqui (22%)',
      'Pagamento433 pararam aqui (7%)',
      'Confirmaram4069% de quem começou',
    ]);
  });

  test('no checkout breakdown without steps, or when nobody started', async () => {
    await render(<FunnelCard funnel={funnel()} />);
    expect(button('Dentro do pagamento')).toBeUndefined();
    act(() => root!.unmount());
    box.remove();
    await render(
      <FunnelCard
        funnel={funnel({ checkoutSteps: { dados: 0, entrega: 0, pagamento: 0, submitted: 0 } })}
      />,
    );
    expect(button('Dentro do pagamento')).toBeUndefined();
  });

  test('the summary reads naturally at the edges', () => {
    expect(funnelSummary({ visits: 277, orders: 40 })).toBe('14,4% das sessões viraram pedido.');
    expect(funnelSummary({ visits: 0, orders: 0 })).toStartWith('Ainda sem sessões');
    expect(funnelSummary({ visits: 30, orders: 0 })).toStartWith('Nenhuma sessão');
    expect(funnelSummary({ visits: 5000, orders: 1 })).toStartWith('Menos de 0,1%');
    expect(funnelSummary({ visits: 10, orders: 12 })).not.toContain('%');
  });
});

test('no screen uses a colour class the theme does not define', async () => {
  const src = join(import.meta.dir, '../src');
  for await (const f of new Glob('**/*.{ts,tsx,css}').scan(src))
    expect(await Bun.file(join(src, f)).text(), f).not.toContain('text-muted-foreground');
});
