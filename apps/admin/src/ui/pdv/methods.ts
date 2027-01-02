import {
  Cardholder,
  CreditCard,
  Money,
  PixLogo,
  Ticket,
  Wallet,
  type Icon,
} from '@phosphor-icons/react';
import type { BuiltInPdvMethod, PdvMethod } from '../../lib/api.ts';

/** A store's own method as the PDV lists it. */
export interface OwnMethod {
  id: string;
  label: string;
}

/** The counter's built-in methods in the order a cashier reaches for them. */
export const PDV_METHODS: BuiltInPdvMethod[] = ['cash', 'pix', 'credit', 'debit', 'voucher'];

export const PDV_METHOD_ICON: Record<BuiltInPdvMethod, Icon> = {
  cash: Money,
  pix: PixLogo,
  credit: CreditCard,
  debit: Cardholder,
  voucher: Ticket,
};

/** A store's own method shares one icon: its name tells it apart. */
export const pdvMethodIcon = (method: string): Icon =>
  PDV_METHOD_ICON[method as BuiltInPdvMethod] ?? Wallet;

/**
 * Every method to list, once each: the built-in five, the store's own in its order, then whatever
 * else the numbers name (a method deleted after the caixa took it).
 */
export const pdvMethodOrder = (
  extraKeys: Iterable<string>,
  customMethods: readonly OwnMethod[] = [],
): PdvMethod[] =>
  [...new Set([...PDV_METHODS, ...customMethods.map((m) => m.id), ...extraKeys])] as PdvMethod[];
