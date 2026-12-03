import { useId, useState } from 'react';
import type { ProductCustomization } from '@vendua/kernel';
import { api, type ProductDetail } from '../../lib/api.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Button } from '../../ui/Button.tsx';
import { Field, MoneyField, Select, TextInput, Toggle } from '../../ui/fields.tsx';

export function ProductCustomizationEditor({
  product,
  onSaved,
}: {
  product: ProductDetail;
  onSaved: (product: ProductDetail) => void;
}) {
  const id = useId();
  const [config, setConfig] = useState<ProductCustomization>(() => product.customization ?? {});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = config.textFields ?? [];
  const conditions = config.conditions ?? [];
  const prices = config.prices ?? [];
  const options = product.groups.flatMap((g, index) =>
    g.options.flatMap((o) =>
      o.id ? [{ id: o.id, group: index, label: `${g.name} · ${o.name}` }] : [],
    ),
  );
  const groups = new Map(options.map((o) => [o.id, o.group]));
  const optionList = (filter = (_option: (typeof options)[number]) => true) => [
    { value: '', label: 'Escolher opção' },
    ...options.filter(filter).map((o) => ({ value: o.id, label: o.label })),
  ];
  const complete =
    fields.every((f) => f.label.trim() && f.maxLength >= 1 && f.maxLength <= 70) &&
    conditions.every((r) => r.optionId && r.requiresId) &&
    prices.every((r) => r.a && r.b);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await api.updateProduct(product.id, { customization: config });
      setConfig(result.product.customization ?? {});
      onSaved(result.product);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-5">
      <fieldset className="space-y-3" disabled={saving}>
        <legend className="t-label">Campos de texto</legend>
        {fields.map((field, i) => {
          const update = (values: Partial<typeof field>) =>
            setConfig((previous) => ({
              ...previous,
              textFields: fields.map((f, at) => (i === at ? { ...f, ...values } : f)),
            }));
          return (
            <div className="space-y-2 rounded-md border border-line p-3" key={field.id}>
              <Field label="Rótulo" htmlFor={`${id}-text-${i}`}>
                <TextInput
                  id={`${id}-text-${i}`}
                  value={field.label}
                  maxLength={60}
                  placeholder="Nome para colocar na peça"
                  onChange={(e) => update({ label: e.target.value })}
                />
              </Field>
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Limite de caracteres" htmlFor={`${id}-limit-${i}`}>
                  <TextInput
                    id={`${id}-limit-${i}`}
                    type="number"
                    min={1}
                    max={70}
                    value={field.maxLength || ''}
                    onChange={(e) => update({ maxLength: Number(e.target.value) })}
                  />
                </Field>
                <Field label="Preço por letra">
                  <MoneyField
                    cents={field.centsPerLetter}
                    onCommit={(v) => update({ centsPerLetter: v ?? 0 })}
                  />
                </Field>
              </div>
              <Toggle
                label="Obrigatório"
                checked={field.required}
                onChange={(required) => update({ required })}
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setConfig({
                    ...config,
                    textFields: fields.filter((_, at) => i !== at),
                  })
                }
              >
                Remover campo
              </Button>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="secondary"
          disabled={fields.length >= 4}
          onClick={() =>
            setConfig({
              ...config,
              textFields: [
                ...fields,
                {
                  id: crypto.randomUUID(),
                  label: '',
                  required: false,
                  maxLength: 40,
                  centsPerLetter: 0,
                },
              ],
            })
          }
        >
          Adicionar campo
        </Button>
      </fieldset>
      <fieldset className="space-y-3" disabled={saving}>
        <legend className="t-label">Disponibilidade por escolha</legend>
        {conditions.map((rule, i) => (
          <div className="space-y-2 rounded-md border border-line p-3" key={i}>
            <Field label="Mostrar esta opção">
              <Select
                label="Mostrar esta opção"
                value={rule.optionId}
                options={optionList((o) => o.group > 0)}
                onChange={(optionId) =>
                  setConfig({
                    ...config,
                    conditions: conditions.map((r, at) =>
                      at === i ? { optionId, requiresId: '' } : r,
                    ),
                  })
                }
              />
            </Field>
            <Field label="Quando escolher">
              <Select
                label="Quando escolher"
                value={rule.requiresId}
                options={optionList((o) => o.group < (groups.get(rule.optionId) ?? 0))}
                onChange={(requiresId) =>
                  setConfig({
                    ...config,
                    conditions: conditions.map((r, at) => (at === i ? { ...r, requiresId } : r)),
                  })
                }
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setConfig({
                  ...config,
                  conditions: conditions.filter((_, at) => i !== at),
                })
              }
            >
              Remover condição
            </Button>
          </div>
        ))}
        <Button
          size="sm"
          variant="secondary"
          disabled={groups.size < 2 || product.groups.length < 2 || conditions.length >= 80}
          onClick={() =>
            setConfig({ ...config, conditions: [...conditions, { optionId: '', requiresId: '' }] })
          }
        >
          Adicionar condição
        </Button>
      </fieldset>
      <fieldset className="space-y-3" disabled={saving}>
        <legend className="t-label">Preço por combinação</legend>
        {prices.map((price, i) => {
          const update = (values: Partial<typeof price>) =>
            setConfig({
              ...config,
              prices: prices.map((r, at) => (at === i ? { ...r, ...values } : r)),
            });
          return (
            <div className="space-y-2 rounded-md border border-line p-3" key={i}>
              <Field label="Primeira opção">
                <Select
                  label="Primeira opção"
                  value={price.a}
                  options={optionList()}
                  onChange={(a) => update({ a, b: '' })}
                />
              </Field>
              <Field label="Segunda opção">
                <Select
                  label="Segunda opção"
                  value={price.b}
                  options={optionList((o) => !!price.a && o.group !== groups.get(price.a))}
                  onChange={(b) => update({ b })}
                />
              </Field>
              <Field label="Acréscimo no preço">
                <MoneyField
                  cents={price.deltaCents}
                  onCommit={(v) => update({ deltaCents: v ?? 0 })}
                />
              </Field>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setConfig({ ...config, prices: prices.filter((_, at) => i !== at) })}
              >
                Remover preço
              </Button>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="secondary"
          disabled={product.groups.length < 2 || prices.length >= 40}
          onClick={() =>
            setConfig({ ...config, prices: [...prices, { a: '', b: '', deltaCents: 0 }] })
          }
        >
          Adicionar preço por combinação
        </Button>
      </fieldset>
      {error && (
        <p className="t-caption text-danger" role="alert">
          {error}
        </p>
      )}
      <Button
        disabled={
          !complete ||
          saving ||
          JSON.stringify(config) === JSON.stringify(product.customization ?? {})
        }
        onClick={() => void save()}
      >
        {saving ? 'Salvando…' : 'Salvar personalização'}
      </Button>
    </div>
  );
}
