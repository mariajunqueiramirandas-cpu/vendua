// The two sounds (design spec §5.2), synthesized so there's nothing to download:
// "pedido novo" is a rising two-note marimba chime, "pago" a single soft note.
// Marimba = a sine fundamental plus a fast-decaying 4× partial; no system beeps.

let ctx: AudioContext | null = null;
let volume = 0.8;

export const ORDER_SOUND_STYLES = {
  marimba: 'Marimba',
  bell: 'Sino',
  beep: 'Bipe',
} as const;
export type OrderSoundStyle = keyof typeof ORDER_SOUND_STYLES;
export const DEFAULT_ORDER_SOUND_PLAYS = 4;
export const MAX_ORDER_SOUND_BEEPS = 5;
export const MAX_ORDER_SOUND_PLAYS = 6;

export function setVolume(v: number) {
  if (!Number.isFinite(v)) return;
  volume = Math.max(0, Math.min(1, v));
}

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const C =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  ctx ??= new C();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  return ctx;
}

/** [multiple of the fundamental, gain]: the marimba's partials */
export const PARTIALS: readonly (readonly [number, number])[] = [
  [1, 1],
  [4, 0.28],
  [10, 0.06],
];

/** "pedido novo" as [Hz, start s, gain, length s]: also rendered into the app's notification
 *  sound (scripts/render-chime.ts), so the lock screen rings like the open app */
export const NEW_ORDER: readonly (readonly [number, number, number, number])[] = [
  [659.25, 0, 0.55, 1.1],
  [880, 0.16, 0.6, 1.4],
  [1760, 0.32, 0.12, 0.9],
];

function note(
  ac: AudioContext,
  freq: number,
  at: number,
  gain: number,
  length = 1.1,
  destination: AudioNode = ac.destination,
  partials = PARTIALS,
) {
  const out = ac.createGain();
  out.gain.setValueAtTime(0.0001, at);
  out.gain.exponentialRampToValueAtTime(gain, at + 0.008);
  out.gain.exponentialRampToValueAtTime(0.0001, at + length);
  out.connect(destination);
  for (const [mult, g] of partials) {
    const osc = ac.createOscillator();
    const pg = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq * mult;
    pg.gain.setValueAtTime(g, at);
    // upper partials die first — that's the wooden "tok"
    pg.gain.exponentialRampToValueAtTime(0.0001, at + length / mult ** 0.6);
    osc.connect(pg).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  }
}

const ORDER_TONES = {
  marimba: { notes: NEW_ORDER, interval: 0.68, partials: PARTIALS },
  bell: {
    notes: [[1046.5, 0, 0.5, 0.95]],
    interval: 0.5,
    partials: [
      [1, 1],
      [2.76, 0.23],
    ],
  },
  beep: { notes: [[784, 0, 0.5, 0.24]], interval: 0.3, partials: [[1, 1]] },
} as const;

export function chimeNewOrder(style: OrderSoundStyle = 'marimba', beeps = 1, level = volume) {
  const ac = audio();
  if (!ac || level === 0) return;
  const tone = ORDER_TONES[style] ?? ORDER_TONES.marimba;
  const out = ac.createGain();
  out.connect(ac.destination);
  const t = ac.currentTime + 0.02;
  for (let i = 0; i < beeps; i++)
    for (const [freq, at, gain, length] of tone.notes)
      note(ac, freq, t + i * tone.interval + at, gain * level, length, out, tone.partials);
  const end = t + (beeps - 1) * tone.interval + Math.max(...tone.notes.map((n) => n[1] + n[3]));
  const cleanup = setTimeout(() => out.disconnect(), (end - ac.currentTime + 0.1) * 1000);
  return () => {
    clearTimeout(cleanup);
    out.disconnect();
  };
}

export function chimePaid() {
  const ac = audio();
  if (!ac || volume === 0) return;
  note(ac, 1046.5, ac.currentTime + 0.02, 0.35 * volume, 1.2);
}

// The kitchen's own cues (Cozinha): short and distinct, so a cook tells them apart unseen.

/** A ticket landed in the kitchen: two quick knocks on one note, like a bell on the pass. */
export function chimeTicket() {
  const ac = audio();
  if (!ac || volume === 0) return;
  const t = ac.currentTime + 0.02;
  note(ac, 784, t, 0.45 * volume, 0.6);
  note(ac, 784, t + 0.13, 0.4 * volume, 0.8);
}

/** A ticket went past its time: falling A5 → E5, low enough to cut through the hood fan. */
export function chimeLate() {
  const ac = audio();
  if (!ac || volume === 0) return;
  const t = ac.currentTime + 0.02;
  note(ac, 880, t, 0.5 * volume, 0.7);
  note(ac, 659.25, t + 0.18, 0.55 * volume, 1.1);
}

/** The pickup display calls a number: the classic ding-dong (C6 → A5). */
export function chimeCall() {
  const ac = audio();
  if (!ac || volume === 0) return;
  const t = ac.currentTime + 0.02;
  note(ac, 1046.5, t, 0.55 * volume, 1.2);
  note(ac, 880, t + 0.42, 0.55 * volume, 1.6);
}

/** Browsers only allow audio after a gesture — call from any tap to arm it. */
export function unlockAudio() {
  audio();
}
