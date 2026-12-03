import { HttpError, UUID_RE } from '../platform/http.ts';
import type { ModifierGroup } from './catalog.ts';
import type { ModifierSnapshot } from './cart.ts';

export interface CustomTextField {
  id: string;
  label: string;
  required: boolean;
  maxLength: number;
  centsPerLetter: number;
}
export interface Customization {
  textFields?: CustomTextField[];
  conditions?: { optionId: string; requiresId: string }[];
  prices?: { a: string; b: string; deltaCents: number }[];
}

export type CustomText = Record<string, string>;

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

function invalid(message: string): never {
  throw new HttpError(422, 'INVALID_CUSTOMIZATION', message);
}
const UUID = (v: unknown) =>
  typeof v === 'string' && UUID_RE.test(v)
    ? v.toLowerCase()
    : invalid('ID de personalização inválido.');
const list = (v: unknown, max: number) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max || !v.every(object))
    invalid(`Informe até ${max} regras de personalização.`);
  return v as Record<string, unknown>[];
};
const bounded = (v: unknown, min: number, max: number) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    invalid('Limite ou preço de personalização inválido.');
  return v;
};

export function parseCustomization(
  v: unknown,
  groups: { id: string; sort: number; groupId: string }[],
): Customization {
  if (v === null) return {};
  if (!object(v)) return invalid('Configuração de personalização inválida.');
  const byOption = new Map(groups.map((option) => [option.id, option]));
  const groupOf = (value: unknown) => {
    const option = byOption.get(UUID(value));
    if (!option) return invalid('Escolha uma opção deste produto.');
    return option;
  };
  const textFields = list(v.textFields, 4).map((field) => {
    const label = typeof field.label === 'string' ? field.label.trim() : '';
    if (!label || label.length > 60) invalid('Informe um rótulo de até 60 caracteres.');
    return {
      id: UUID(field.id),
      label,
      required: field.required === true,
      maxLength: bounded(field.maxLength, 1, 70),
      centsPerLetter: bounded(field.centsPerLetter, 0, 100_000),
    };
  });
  if (new Set(textFields.map((f) => f.id)).size !== textFields.length)
    invalid('Há campos repetidos.');
  const conditions = list(v.conditions, 80).map((rule) => {
    const target = groupOf(rule.optionId);
    const previous = groupOf(rule.requiresId);
    if (previous.sort >= target.sort)
      invalid('A condição precisa usar uma escolha de um grupo anterior.');
    return { optionId: target.id, requiresId: previous.id };
  });
  const prices = list(v.prices, 40).map((rule) => {
    const a = groupOf(rule.a);
    const b = groupOf(rule.b);
    if (a.groupId === b.groupId) invalid('A combinação precisa de opções de grupos diferentes.');
    return { a: a.id, b: b.id, deltaCents: bounded(rule.deltaCents, -10_000_000, 10_000_000) };
  });
  if (new Set(prices.map(({ a, b }) => [a, b].sort().join(':'))).size !== prices.length)
    invalid('Já existe um preço para essa combinação.');
  return {
    ...(textFields.length ? { textFields } : {}),
    ...(conditions.length ? { conditions } : {}),
    ...(prices.length ? { prices } : {}),
  };
}

export function parseCustomText(v: unknown): CustomText {
  if (v === undefined || v === null) return {};
  if (!object(v) || Object.keys(v).length > 4)
    return invalid('Textos de personalização inválidos.');
  const entries: [string, string][] = [];
  for (const [id, raw] of Object.entries(v)) {
    if (typeof raw !== 'string' || raw.length > 200 || raw.includes('\u0000'))
      return invalid('Texto de personalização inválido.');
    const value = raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if (value.length > 70) return invalid('O texto de personalização pode ter até 70 caracteres.');
    if (value) entries.push([UUID(id), value]);
  }
  return Object.fromEntries(entries);
}

export function optionAllowed(
  config: Customization | undefined,
  id: string,
  selected: Set<string>,
) {
  const rules = config?.conditions?.filter((rule) => rule.optionId === id) ?? [];
  return rules.length === 0 || rules.some((rule) => selected.has(rule.requiresId));
}

export function customizationPrice(
  config: Customization | undefined,
  input: CustomText,
  picked: string[],
): { cents: number; snapshot: ModifierSnapshot[] } {
  const selected = new Set(picked);
  let cents = 0;
  const snapshot: ModifierSnapshot[] = [];
  const fields = config?.textFields ?? [];
  if (Object.keys(input).some((id) => !fields.some((field) => field.id === id)))
    return invalid('O produto não aceita esse campo de personalização.');
  for (const field of fields) {
    const value = input[field.id];
    if (!value) {
      if (field.required) return invalid(`Preencha “${field.label}”.`);
      continue;
    }
    if ([...value].length > field.maxLength)
      return invalid(`“${field.label}” aceita até ${field.maxLength} caracteres.`);
    const delta = (value.match(/\p{L}/gu)?.length ?? 0) * field.centsPerLetter;
    cents += delta;
    snapshot.push({
      id: field.id,
      name: value,
      groupName: field.label,
      priceDeltaCents: delta,
      qty: 1,
      textField: true,
    });
  }
  for (const rule of config?.prices ?? [])
    if (selected.has(rule.a) && selected.has(rule.b)) cents += rule.deltaCents;
  return { cents, snapshot };
}

export function configureOptions(
  groups: ModifierGroup[],
  config: Customization | undefined,
  selected: Set<string>,
) {
  if (!config?.conditions?.length) return groups;
  return groups.flatMap((g) => {
    const modifiers = g.modifiers.filter((m) => optionAllowed(config, m.id, selected));
    return modifiers.length ? [{ ...g, modifiers }] : [];
  });
}

/** The public quote sends counts, so a customer's engraving never enters a URL. */
export function quoteCustomText(raw: string | undefined): CustomText {
  if (!raw) return {};
  const entries = raw.split(',');
  if (entries.length > 4 || raw.length > 200) invalid('Cotação de personalização inválida.');
  return Object.fromEntries(
    entries.map((item) => {
      const m = /^([0-9a-f-]{36}):(\d{1,2}):(\d{1,2})$/i.exec(item);
      if (!m) return invalid('Cotação de personalização inválida.');
      const length = bounded(Number(m[2]), 1, 70);
      const letters = bounded(Number(m[3]), 0, length);
      return [UUID(m[1]), 'x'.repeat(letters) + '0'.repeat(length - letters)];
    }),
  );
}
