import { Crosshair, MapPin, Motorcycle, Path, Signpost, Storefront } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, ApiError, withRetryScope, type StoreView } from '../../lib/api.ts';
import { maskCep, money } from '../../lib/format.ts';
import { qk, useMutation } from '../../lib/query.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Chips, Field, MoneyField, TextInput } from '../../ui/fields.tsx';
import { useStreetSuggest } from '../../ui/StreetSuggest.tsx';
import { toast } from '../../ui/Toast.tsx';
import { Frame, Section, Settled, THUMB, Tile, useBusy, type ScreenProps } from './kit.tsx';

// 3 · Retirada e entrega: how the order reaches the customer, from where, for how much and when.

// the map is heavy and only a store that charges by distance sees it
const ZoneMap = lazy(() => import('../../ui/ZoneMap.tsx').then((m) => ({ default: m.ZoneMap })));

const PREP = [15, 20, 30, 45, 60] as const;
const FEE_MAX = 100_000;
const feeRule = (c: number) => (c > FEE_MAX ? `Até ${money(FEE_MAX)}.` : null);

/** Delivery already has somewhere to go and a price. */
export const deliveryReady = (s: StoreView) =>
  s.zones.some((z) => z.active) || s.distancePricing.enabled;

export function EntregaScreen({ s, draft, patch, save, next, back, glow }: ScreenProps) {
  const qc = useQueryClient();
  const [busy, run] = useBusy();
  const address = useAddress(s);
  const delivery = useDelivery(s, address.line, address.cep);
  const [prep, setPrep] = useState(s.operations.prepTimeMinutes || 30);
  const [minOrder, setMinOrder] = useState<number | null>(s.operations.minOrderCents || null);
  const [minBad, setMinBad] = useState(false);
  // a fresh store answers with pickup on: it's the one that needs nothing else
  useEffect(() => {
    patch({
      prep,
      ...(!s.operations.pickupEnabled && !s.operations.deliveryEnabled && !draft.delivery
        ? { pickup: true }
        : {}),
    });
    // on arrival only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const missing =
    !draft.pickup && !draft.delivery
      ? 'Marque retirada, entrega ou as duas.'
      : !address.cepOk
        ? 'Confira o CEP: são 8 números.'
        : draft.pickup && address.street.trim().length < 5
          ? 'Escreva o endereço onde o cliente busca.'
          : draft.delivery && !delivery.ok
            ? delivery.why
            : draft.delivery && minBad
              ? 'Confira o pedido mínimo.'
              : null;
  const submit = async () => {
    if (Object.keys(address.changed).length && !(await save({ profile: address.changed }))) return;
    // priced first, so delivery never goes on without a price
    if (draft.delivery && !(await delivery.commit(save))) return;
    const ops: Record<string, unknown> = {
      pickupEnabled: draft.pickup,
      deliveryEnabled: draft.delivery,
      prepTimeMinutes: prep,
    };
    if (draft.delivery) ops.minOrderCents = minOrder ?? 0;
    if (draft.pickup) {
      const where = address.pickupLine();
      if (where !== s.operations.pickupAddress) ops.pickupAddress = where;
    }
    if (!(await save({ operations: ops }))) return;
    void qc.invalidateQueries({ queryKey: qk.store });
    next(
      draft.delivery && draft.pickup
        ? 'Retirada e entrega, que capricho!'
        : draft.delivery
          ? 'Entrega pronta para sair!'
          : 'Retirada combinada!',
    );
  };
  return (
    <Frame
      title="Retirada e entrega"
      hint="Como o pedido chega no cliente. Pode marcar as duas."
      back={back}
      busy={busy}
      disabled={!!missing}
      why={missing}
      onSubmit={() => void run(submit())}
    >
      <div className="space-y-7">
        <Section title="Como o cliente recebe" spot="how">
          <div className="grid grid-cols-2 gap-3">
            <Tile
              on={draft.pickup}
              onClick={() => {
                patch({ pickup: !draft.pickup });
                glow();
              }}
              icon={<Storefront />}
              title="Retirada"
              body="Busca com você"
            />
            <Tile
              on={draft.delivery}
              onClick={() => {
                patch({ delivery: !draft.delivery });
                setMinBad(false); // its field goes, or comes back clean
                glow();
              }}
              icon={<Motorcycle />}
              title="Entrega"
              body="Você leva"
            />
          </div>
        </Section>

        <Section
          title={draft.pickup ? 'Onde o cliente busca' : 'Endereço da loja'}
          optional={!draft.pickup}
          hint="Comece pelo CEP: a rua e a cidade vêm sozinhas."
        >
          {address.ui}
        </Section>

        {draft.delivery ? (
          <Section title="Quanto custa a entrega" spot="how">
            {delivery.ui}
            <Field
              label="Pedido mínimo"
              optional
              htmlFor="ob-min"
              helper="Deixe vazio para aceitar qualquer valor."
            >
              <MoneyField
                id="ob-min"
                cents={minOrder}
                allowEmpty
                live
                validate={feeRule}
                onInvalid={setMinBad}
                onCommit={setMinOrder}
              />
            </Field>
          </Section>
        ) : null}

        <Section
          title="Tempo de preparo"
          hint="O cliente vê a previsão. Em dia cheio, dá para aumentar em Pedidos."
          spot="how"
        >
          <Chips
            label="tempo de preparo"
            value={String(prep)}
            onChange={(v) => {
              setPrep(Number(v));
              patch({ prep: Number(v) });
            }}
            options={[...new Set([...PREP, prep])]
              .sort((a, b) => a - b)
              .map((m) => ({ value: String(m), label: `${m} min` }))}
          />
        </Section>
      </div>
    </Frame>
  );
}

/** The store's address: a CEP fills the city and the street, and pickup shows it to the customer. */
function useAddress(s: StoreView) {
  const p = s.profile;
  const [cep, setCep] = useState(maskCep(p.cep ?? ''));
  const [city, setCity] = useState(p.city ?? '');
  const [street, setStreet] = useState(p.address ?? s.operations.pickupAddress ?? '');
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const looked = useRef<string | null>(null);
  const digits = cep.replace(/\D/g, '');

  const lookUp = async (d: string) => {
    looked.current = d;
    setNote({ text: 'Buscando o CEP…' });
    try {
      const a = (await api.cep(d)).address;
      if (looked.current !== d) return;
      if (a.city) setCity((c) => c.trim() || a.city!);
      if (a.street)
        setStreet((x) => x.trim() || [a.street, a.neighborhood].filter(Boolean).join(' · '));
      setNote({
        text: a.street
          ? 'Achei a rua. Coloque o número.'
          : a.city && a.state
            ? `${a.city} – ${a.state}`
            : '',
      });
    } catch (e) {
      if (looked.current !== d) return;
      setNote(
        e instanceof ApiError && e.code === 'CEP_NOT_FOUND'
          ? { text: 'Esse CEP não existe. Confira os números.', bad: true }
          : { text: 'A busca de CEP não respondeu agora. Preencha a rua e a cidade.' },
      );
    }
  };
  const suggest = useStreetSuggest((x) => {
    setStreet(
      [x.number ? `${x.street}, ${x.number}` : x.street, x.neighborhood]
        .filter(Boolean)
        .join(' · '),
    );
    if (x.city) setCity((c) => c.trim() || x.city!);
  });

  const changed: Record<string, string | null> = {};
  if ((digits || null) !== (p.cep ?? null)) changed.cep = digits || null;
  if ((city.trim() || null) !== (p.city ?? null)) changed.city = city.trim() || null;
  if ((street.trim() || null) !== (p.address ?? null)) changed.address = street.trim() || null;
  const line = [street.trim(), city.trim()].filter(Boolean).join(', ');
  return {
    changed,
    street,
    line,
    /** as typed, saved or not */
    cep: digits || null,
    cepOk: digits.length === 0 || (digits.length === 8 && !note?.bad),
    /** what a pickup order shows: the street and the city */
    pickupLine: () => line.slice(0, 200),
    ui: (
      <div className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-3">
        <Field label="CEP" htmlFor="ob-cep">
          <TextInput
            id="ob-cep"
            inputMode="numeric"
            autoComplete="postal-code"
            placeholder="00000-000"
            className="tnum"
            value={cep}
            aria-invalid={note?.bad || undefined}
            aria-describedby="ob-cep-note"
            onChange={(e) => {
              const v = maskCep(e.target.value);
              setCep(v);
              const d = v.replace(/\D/g, '');
              if (d.length === 8) void lookUp(d);
              else {
                looked.current = null;
                setNote(null);
              }
            }}
          />
        </Field>
        <Field label="Cidade" htmlFor="ob-city">
          <TextInput
            id="ob-city"
            maxLength={80}
            autoComplete="address-level2"
            value={city}
            onChange={(e) => setCity(e.target.value)}
          />
        </Field>
        <p
          id="ob-cep-note"
          role="status"
          className={cn(
            't-caption col-span-2 -mt-1 empty:hidden',
            note?.bad ? 'text-danger' : 'text-muted',
          )}
        >
          {note?.text ?? ''}
        </p>
        <div className="col-span-2">
          <Field label="Rua, número e bairro" htmlFor="ob-addr">
            <TextInput
              id="ob-addr"
              maxLength={300}
              autoComplete="off"
              placeholder="Rua das Flores, 120 · Centro"
              value={street}
              {...suggest.input}
              onChange={(e) => {
                setStreet(e.target.value);
                suggest.typing(e.target.value);
              }}
            />
            {suggest.list}
          </Field>
        </div>
      </div>
    ),
  };
}

/** How delivery is priced: a fee for a list of bairros, or by road distance from the store's pin
 *  (ADR 0024). Nothing is stored until the screen's "Continuar" (`commit`). */
function useDelivery(s: StoreView, addressLine: string, cep: string | null) {
  const qc = useQueryClient();
  const zoneMade = useRef(false);
  // one scope for the screen: tapping again after a dropped connection resends the same key, so
  // Core answers with the zone it already made
  const zoneTry = useRef({});
  const zone = useMutation({
    mutationFn: (z: Parameters<typeof api.createZone>[0]) =>
      withRetryScope(zoneTry.current, () => api.createZone(z)),
  });
  const ready = deliveryReady(s);
  const [mode, setMode] = useState<'bairro' | 'km'>(s.distancePricing.enabled ? 'km' : 'bairro');
  const [places, setPlaces] = useState('');
  const [fee, setFee] = useState<number | null>(null);
  const list = places
    .split(/[,\n;]/)
    .map((x) => x.trim())
    .filter(Boolean);
  const [pin, setPin] = useState(s.location);
  const [finding, setFinding] = useState(false);
  const [moving, setMoving] = useState(false);
  const [base, setBase] = useState<number | null>(
    s.distancePricing.enabled ? s.distancePricing.baseFeeCents : null,
  );
  const [perKm, setPerKm] = useState<number | null>(
    s.distancePricing.enabled ? s.distancePricing.feePerKmCents : null,
  );
  const [maxKm, setMaxKm] = useState(String(s.distancePricing.maxKm || 8));
  const km = Number(maxKm.replace(',', '.'));
  const kmOk = Number.isFinite(km) && km >= 1 && km <= 50;

  const find = async () => {
    setFinding(true);
    try {
      const { point } = await api.geocode(addressLine, cep);
      if (!point) return void toast.error('Não achei no mapa. Toque no mapa para marcar à mão.');
      setPin({ latitude: point.lat, longitude: point.lng });
      toast(
        point.precision === 'address'
          ? 'Achei! Confira o pino no mapa.'
          : 'Marquei perto. Toque em “ajustar” e depois no lugar certo.',
      );
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setFinding(false);
    }
  };

  const ok = ready
    ? true
    : mode === 'bairro'
      ? list.length > 0 && fee !== null
      : !!pin && base !== null && perKm !== null && kmOk;
  const why =
    mode === 'bairro'
      ? !list.length
        ? 'Escreva em quais bairros você entrega.'
        : 'Coloque quanto cobra pela entrega. Se for de graça, digite 0.'
      : !pin
        ? 'Marque no mapa de onde a entrega sai.'
        : !kmOk
          ? 'A distância vai de 1 a 50 km.'
          : 'Preencha a taxa de saída e o valor por km.';

  const commit = async (save: ScreenProps['save']): Promise<boolean> => {
    if (ready) return true;
    if (mode === 'bairro') {
      // a second tap after a failed save doesn't make the zone twice
      if (zoneMade.current) return true;
      try {
        const r = await zone.mutateAsync({
          name: 'Entrega',
          kind: 'neighborhood',
          neighborhoods: list,
          feeCents: fee ?? 0,
        });
        zoneMade.current = true;
        qc.setQueryData<StoreView>(qk.store, (x) => x && { ...x, zones: r.zones });
        return true;
      } catch (e) {
        toast.error(messageOf(e));
        return false;
      }
    }
    // the pin before the rule: Core refuses distance pricing without one
    if (!(await save({ location: pin }))) return false;
    return save({
      distancePricing: {
        enabled: true,
        baseFeeCents: base ?? 0,
        feePerKmCents: perKm ?? 0,
        maxKm: km,
      },
    });
  };

  const ui = ready ? (
    <Settled>Sua entrega já tem preço. Dá para ajustar em Loja › Entrega.</Settled>
  ) : (
    <Card className="animate-fade-up space-y-4 p-4">
      <Chips
        label="como cobrar a entrega"
        value={mode}
        onChange={(m) => setMode(m)}
        options={[
          {
            value: 'bairro',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Signpost className="size-4" aria-hidden /> por bairro
              </span>
            ),
          },
          {
            value: 'km',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Path className="size-4" aria-hidden /> por distância
              </span>
            ),
          },
        ]}
      />
      {mode === 'bairro' ? (
        <>
          <Field
            label="Em quais bairros você entrega?"
            htmlFor="ob-places"
            helper="Separe com vírgula. Depois dá para ter taxas diferentes por área."
          >
            <TextInput
              id="ob-places"
              maxLength={400}
              value={places}
              onChange={(e) => setPlaces(e.target.value)}
              placeholder="Ex.: Centro, Itaúna, Vilatur"
            />
          </Field>
          <Field label="Taxa de entrega" htmlFor="ob-fee" helper="Se for de graça, digite 0.">
            <MoneyField id="ob-fee" cents={fee} live validate={feeRule} onCommit={setFee} />
          </Field>
        </>
      ) : (
        <>
          {/* isolate: Leaflet's panes (z-index 400) stay under the sticky buttons */}
          <div className="isolate overflow-hidden rounded-md ring-1 ring-line">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-sunken px-3 py-2">
              <p className="t-caption min-w-0 flex-1 text-muted">
                {moving
                  ? 'Toque no mapa onde fica a loja.'
                  : pin
                    ? 'O pino é de onde a entrega sai.'
                    : 'Ache pelo endereço da loja ou marque no mapa.'}
              </p>
              {pin ? null : (
                <Button
                  variant="secondary"
                  size="sm"
                  className={THUMB}
                  icon={<MapPin />}
                  loading={finding}
                  disabled={addressLine.length < 5}
                  onClick={() => void find()}
                >
                  achar
                </Button>
              )}
              <Button
                variant={moving ? 'primary' : 'ghost'}
                size="sm"
                className={THUMB}
                icon={<Crosshair />}
                onClick={() => setMoving((v) => !v)}
              >
                {moving ? 'toque no mapa' : pin ? 'ajustar' : 'marcar'}
              </Button>
            </div>
            <Suspense fallback={<div className="skeleton h-48" />}>
              <ZoneMap
                center={pin}
                zones={[]}
                className="h-48 w-full"
                label="local da loja"
                onPick={
                  moving
                    ? (p) => {
                        setMoving(false);
                        setPin(p);
                      }
                    : undefined
                }
              />
            </Suspense>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Taxa de saída" htmlFor="ob-base">
              <MoneyField id="ob-base" cents={base} live validate={feeRule} onCommit={setBase} />
            </Field>
            <Field label="Por km" htmlFor="ob-km">
              <MoneyField id="ob-km" cents={perKm} live validate={feeRule} onCommit={setPerKm} />
            </Field>
            <Field
              label="Até que distância"
              className="col-span-2"
              htmlFor="ob-max"
              error={kmOk ? null : 'De 1 a 50 km.'}
            >
              <TextInput
                id="ob-max"
                inputMode="decimal"
                maxLength={4}
                value={maxKm}
                trail="km"
                onChange={(e) => setMaxKm(e.target.value.replace(/[^\d,.]/g, ''))}
              />
            </Field>
          </div>
          {base !== null && perKm !== null && kmOk ? (
            <p className="t-body rounded-md bg-sunken px-3 py-2" role="status">
              O cliente paga <strong className="font-semibold">{money(base)}</strong> de saída, mais{' '}
              <strong className="font-semibold">{money(perKm)}</strong> por km, até{' '}
              {km.toLocaleString('pt-BR')} km.
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
  return { ok, why, commit, ui };
}
