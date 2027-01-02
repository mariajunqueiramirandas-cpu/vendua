/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { barOf, moreOf, navFor } from '../src/app/nav.ts';
import type { Role } from '../src/lib/api.ts';
import { can } from '../src/lib/session.ts';

const nav = (role: Role, vendedorOn: boolean) => {
  const items = navFor(vendedorOn).filter((n) => can(role, n.min));
  return { bar: barOf(items).map((n) => n.label), more: moreOf(items) };
};

describe('the phone bar', () => {
  const cases: [Role, boolean, string[]][] = [
    ['owner', false, ['Início', 'Pedidos', 'PDV', 'Cardápio']],
    ['manager', false, ['Início', 'Pedidos', 'PDV', 'Cardápio']],
    ['attendant', false, ['Início', 'Pedidos', 'PDV']],
    ['owner', true, ['Início', 'Pedidos', 'PDV', 'Duá']],
    ['manager', true, ['Início', 'Pedidos', 'PDV', 'Duá']],
    ['attendant', true, ['Início', 'Pedidos', 'PDV', 'Duá']],
  ];
  for (const [role, on, bar] of cases)
    test(`${role}, Duá ${on ? 'on' : 'off'}: the PDV is in it, and "Mais" makes five at most`, () => {
      const got = nav(role, on);
      expect(got.bar).toEqual(bar);
      expect(got.more.length).toBeGreaterThan(0);
      // nothing is lost or listed twice
      const more = got.more.flatMap((g) => g.items.map((n) => n.label));
      const all = navFor(on).filter((n) => can(role, n.min));
      expect([...bar, ...more].sort()).toEqual(all.map((n) => n.label).sort());
    });

  test('"Mais" opens with Sua loja for who runs the store', () => {
    const first = (role: Role, on: boolean) => {
      const g = nav(role, on).more[0]!;
      return [g.label, ...g.items.map((n) => n.label)];
    };
    expect(first('owner', false)).toEqual(['Sua loja', 'Loja']);
    expect(first('manager', true)).toEqual(['Sua loja', 'Cardápio', 'Loja']);
    expect(first('attendant', false)).toEqual(['Dia a dia', 'Cozinha']);
  });
});
