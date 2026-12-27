// Synthesized merchant alerts, mastered for noisy kitchens and small phone speakers:
// sustained envelopes, bright 1.5–4 kHz harmonics, presence EQ, and a soft-clipping
// waveshaper that packs RMS near 0 dBFS consistently across browsers.

let ctx: AudioContext | null = null;

export const DEFAULT_SOUND_VOLUME = 1;
export const ORDER_SOUND_STYLES = {
  marimba: 'Marimba',
  bell: 'Sino',
  beep: 'Bipe',
  siren: 'Sirene',
} as const;
export type OrderSoundStyle = keyof typeof ORDER_SOUND_STYLES;
export const DEFAULT_ORDER_SOUND_BEEPS = 2;
export const DEFAULT_ORDER_SOUND_PLAYS = 4;
export const MAX_ORDER_SOUND_BEEPS = 5;
export const MAX_ORDER_SOUND_PLAYS = 6;

let volume = DEFAULT_SOUND_VOLUME;

export function setVolume(v: number) {
  if (!Number.isFinite(v)) return;
  volume = Math.max(0, Math.min(1, v));
}

function contextClass(): typeof AudioContext | undefined {
  if (typeof window === 'undefined') return undefined;
  return (
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

function audio(): AudioContext | null {
  const C = contextClass();
  if (!C) return null;
  if (ctx && (ctx.state === 'closed' || !(ctx instanceof C))) ctx = null;
  ctx ??= new C();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  return ctx;
}

const SHAPER_SAMPLES = 1024;
const SHAPER_DRIVE = 3.8;
const PRESENCE_HZ = 2800;
const PRESENCE_Q = 0.85;
const PRESENCE_DB = 7;

let shaperCurve: Float32Array<ArrayBuffer> | null = null;
function limiterCurve(): Float32Array<ArrayBuffer> {
  if (shaperCurve) return shaperCurve;
  const curve = new Float32Array(new ArrayBuffer(SHAPER_SAMPLES * 4));
  const norm = Math.tanh(SHAPER_DRIVE);
  for (let i = 0; i < SHAPER_SAMPLES; i++) {
    const x = (i * 2) / (SHAPER_SAMPLES - 1) - 1;
    curve[i] = (Math.tanh(x * SHAPER_DRIVE) / norm) * 0.99;
  }
  shaperCurve = curve;
  return curve;
}

/** Presence EQ + tanh soft-clipping maximizer so every alert hits near-0 dBFS without harsh wrap. */
function createLoudBus(ac: AudioContext, level: number, drive: number) {
  const input = ac.createGain();
  input.gain.value = drive;
  let tail: AudioNode = input;

  if (typeof ac.createBiquadFilter === 'function') {
    const eq = ac.createBiquadFilter();
    eq.type = 'peaking';
    eq.frequency.value = PRESENCE_HZ;
    eq.Q.value = PRESENCE_Q;
    eq.gain.value = PRESENCE_DB;
    tail.connect(eq);
    tail = eq;
  }

  if (typeof ac.createWaveShaper === 'function') {
    const shaper = ac.createWaveShaper();
    shaper.curve = limiterCurve();
    shaper.oversample = '2x';
    tail.connect(shaper);
    tail = shaper;
  }

  const out = ac.createGain();
  out.gain.value = Math.max(0, Math.min(1, level));
  tail.connect(out);
  out.connect(ac.destination);

  let stopped = false;
  return {
    input,
    stop() {
      if (stopped) return;
      stopped = true;
      input.disconnect();
      out.disconnect();
    },
  };
}

type NoteSpec = readonly [freq: number, at: number, gain: number, length: number];
type PartialSpec = readonly [mult: number, gain: number];

/** [multiple of the fundamental, gain]: bright harmonics targeting the 1.5–4 kHz ear peak */
export const PARTIALS: readonly PartialSpec[] = [
  [1, 1],
  [2, 0.72],
  [3, 0.48],
  [4, 0.55],
  [6, 0.25],
];

const BELL_PARTIALS: readonly PartialSpec[] = [
  [1, 1],
  [2, 0.78],
  [2.756, 0.68],
  [3.01, 0.45],
  [4.07, 0.42],
];

const HORN_PARTIALS: readonly PartialSpec[] = [
  [1, 0.55],
  [1.005, 0.45],
];

/** "pedido novo" as [Hz, start s, gain, length s]: also rendered into the app's notification
 *  sound (scripts/render-chime.ts), so the lock screen rings like the open app */
export const NEW_ORDER: readonly NoteSpec[] = [
  [659.25, 0, 1.0, 0.34],
  [1318.5, 0, 0.85, 0.34],
  [880, 0.14, 1.0, 0.38],
  [1760, 0.14, 0.9, 0.38],
  [1318.5, 0.28, 1.0, 0.52],
  [1760, 0.28, 0.95, 0.52],
];

export const NEW_ORDER_INTERVAL = 0.72;

interface NoteOptions {
  partials?: readonly PartialSpec[];
  wave?: OscillatorType;
  hold?: number;
  scale?: number;
}

function note(
  ac: AudioContext,
  freq: number,
  at: number,
  gain: number,
  length: number,
  destination: AudioNode,
  opts: NoteOptions = {},
) {
  const { partials = PARTIALS, wave = 'triangle', hold = 0.6, scale = 0.22 } = opts;
  const peak = Math.max(0.0002, gain * scale);
  const atk = Math.min(0.004, length * 0.15);
  const holdEnd = Math.max(at + atk + 0.005, at + length * hold);
  const sustain = Math.max(0.0002, peak * 0.86);

  const out = ac.createGain();
  out.gain.setValueAtTime(0.0001, at);
  out.gain.exponentialRampToValueAtTime(peak, at + atk);
  out.gain.linearRampToValueAtTime(sustain, holdEnd);
  out.gain.exponentialRampToValueAtTime(0.0001, at + length);
  out.connect(destination);

  for (const [mult, g] of partials) {
    const osc = ac.createOscillator();
    const pg = ac.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq * mult, at);
    pg.gain.setValueAtTime(g, at);
    // keep the fundamental full-strength and hold upper partials bright until release
    if (mult > 1.02) {
      pg.gain.setValueAtTime(g, holdEnd);
      pg.gain.linearRampToValueAtTime(g * 0.35, at + length);
    }
    osc.connect(pg).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.03);
  }
}

function sirenSweep(ac: AudioContext, at: number, destination: AudioNode) {
  for (const offset of [0, 0.32]) {
    const start = at + offset;
    const len = 0.3;
    const out = ac.createGain();
    out.gain.setValueAtTime(0.0001, start);
    out.gain.exponentialRampToValueAtTime(0.95, start + 0.004);
    out.gain.linearRampToValueAtTime(0.9, start + len * 0.9);
    out.gain.exponentialRampToValueAtTime(0.0001, start + len);
    out.connect(destination);

    for (const [type, ratio, g] of [
      ['sawtooth', 1, 0.58],
      ['square', 1.006, 0.48],
    ] as const) {
      const osc = ac.createOscillator();
      const pg = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(1200 * ratio, start);
      osc.frequency.linearRampToValueAtTime(2900 * ratio, start + 0.15);
      osc.frequency.linearRampToValueAtTime(1400 * ratio, start + len);
      pg.gain.setValueAtTime(g, start);
      osc.connect(pg).connect(out);
      osc.start(start);
      osc.stop(start + len + 0.03);
    }
  }
}

const ORDER_TONES = {
  marimba: {
    notes: NEW_ORDER,
    interval: NEW_ORDER_INTERVAL,
    drive: 2.2,
    opts: { partials: PARTIALS, wave: 'triangle', hold: 0.6, scale: 0.22 } as NoteOptions,
  },
  bell: {
    notes: [
      [1046.5, 0, 1.0, 0.32],
      [1053, 0, 0.8, 0.32],
      [2093, 0, 0.75, 0.28],
      [1046.5, 0.2, 1.0, 0.48],
      [1053, 0.2, 0.85, 0.48],
      [2093, 0.2, 0.8, 0.44],
    ] as readonly NoteSpec[],
    interval: 0.62,
    drive: 2.2,
    opts: { partials: BELL_PARTIALS, wave: 'triangle', hold: 0.58, scale: 0.22 } as NoteOptions,
  },
  beep: {
    notes: [
      [1244.5, 0, 0.8, 0.15],
      [2489, 0, 1.0, 0.15],
      [3136, 0, 0.9, 0.15],
      [1244.5, 0.19, 0.8, 0.17],
      [2489, 0.19, 1.0, 0.17],
      [3136, 0.19, 0.9, 0.17],
    ] as readonly NoteSpec[],
    interval: 0.44,
    drive: 2.6,
    opts: { partials: [[1, 1]], wave: 'square', hold: 0.88, scale: 0.42 } as NoteOptions,
  },
} as const;

const SIREN_INTERVAL = 0.66;
const SIREN_DURATION = 0.62;

function playNotes(notes: readonly NoteSpec[], drive: number, opts: NoteOptions, level = volume) {
  const ac = audio();
  if (!ac || level <= 0) return;
  const bus = createLoudBus(ac, level, drive);
  const t = ac.currentTime + 0.02;
  for (const [freq, at, gain, length] of notes)
    note(ac, freq, t + at, gain, length, bus.input, opts);
  const end = t + Math.max(...notes.map((n) => n[1] + n[3]));
  setTimeout(bus.stop, Math.max(0, (end - ac.currentTime + 0.1) * 1000));
}

export function chimeNewOrder(style: OrderSoundStyle = 'marimba', beeps = 1, level = volume) {
  const ac = audio();
  if (!ac || level <= 0 || beeps < 1) return;
  const count = Math.max(1, Math.round(beeps));
  const t = ac.currentTime + 0.02;
  let end: number;
  let bus: ReturnType<typeof createLoudBus>;

  if (style === 'siren') {
    bus = createLoudBus(ac, level, 2.6);
    for (let i = 0; i < count; i++) sirenSweep(ac, t + i * SIREN_INTERVAL, bus.input);
    end = t + (count - 1) * SIREN_INTERVAL + SIREN_DURATION;
  } else {
    const tone = ORDER_TONES[style] ?? ORDER_TONES.marimba;
    bus = createLoudBus(ac, level, tone.drive);
    for (let i = 0; i < count; i++)
      for (const [freq, at, gain, length] of tone.notes)
        note(ac, freq, t + i * tone.interval + at, gain, length, bus.input, tone.opts);
    end = t + (count - 1) * tone.interval + Math.max(...tone.notes.map((n) => n[1] + n[3]));
  }

  const cleanup = setTimeout(bus.stop, Math.max(0, (end - ac.currentTime + 0.1) * 1000));
  return () => {
    clearTimeout(cleanup);
    bus.stop();
  };
}

export function chimePaid() {
  playNotes(
    [
      [1046.5, 0, 0.9, 0.24],
      [2093, 0, 0.8, 0.24],
      [1568, 0.12, 1.0, 0.55],
      [3136, 0.12, 0.9, 0.55],
    ],
    2.2,
    { partials: BELL_PARTIALS, wave: 'triangle', hold: 0.58, scale: 0.24 },
  );
}

// The kitchen's own cues (Cozinha): punchy and distinct, built to cut through hood fans and fryers.

/** A ticket landed in the kitchen: two sharp pass-bell knocks. */
export function chimeTicket() {
  playNotes(
    [
      [784, 0, 1.0, 0.22],
      [1568, 0, 0.9, 0.22],
      [2349.3, 0, 0.7, 0.22],
      [784, 0.15, 1.0, 0.36],
      [1568, 0.15, 0.9, 0.36],
      [2349.3, 0.15, 0.75, 0.36],
    ],
    2.4,
    { partials: BELL_PARTIALS, wave: 'triangle', hold: 0.62, scale: 0.22 },
  );
}

/** A ticket went past its time or was cancelled: double falling brass warning horn. */
export function chimeLate() {
  playNotes(
    [
      [880, 0, 1.0, 0.18],
      [1760, 0, 0.9, 0.18],
      [659.25, 0.18, 1.0, 0.22],
      [1318.5, 0.18, 0.9, 0.22],
      [880, 0.44, 1.0, 0.18],
      [1760, 0.44, 0.9, 0.18],
      [659.25, 0.62, 1.0, 0.24],
      [1318.5, 0.62, 0.9, 0.24],
    ],
    2.5,
    { partials: HORN_PARTIALS, wave: 'sawtooth', hold: 0.8, scale: 0.5 },
  );
}

/** The pickup display calls a number: bright PA ding-dong (C6 → A5). */
export function chimeCall() {
  playNotes(
    [
      [1046.5, 0, 1.0, 0.42],
      [2093, 0, 0.85, 0.42],
      [880, 0.36, 1.0, 0.72],
      [1760, 0.36, 0.85, 0.72],
    ],
    2.2,
    { partials: BELL_PARTIALS, wave: 'triangle', hold: 0.55, scale: 0.25 },
  );
}

const RENEW_EVERY_MS = 60_000;
const RENEW_SETTLE_MS = 1_000;
// longer than any alert, so one still playing on the old context finishes
const RETIRE_MS = 10_000;

const close = (ac: AudioContext) => void ac.close?.().catch(() => undefined);

let renewing = false;

/**
 * A context opened while the computer was still starting up can report "running" and play
 * nothing until a reload, so swap in a new one, only once it proves it runs.
 */
export async function renewAudio() {
  const C = contextClass();
  const old = ctx;
  if (!C || !old || renewing) return;
  renewing = true;
  try {
    const fresh = new C();
    // never settles while autoplay is blocked, so the state is checked after a wait instead
    void fresh.resume().catch(() => undefined);
    await new Promise((done) => setTimeout(done, RENEW_SETTLE_MS));
    if (ctx !== old || fresh.state !== 'running') return close(fresh);
    ctx = fresh;
    setTimeout(() => close(old), RETIRE_MS);
  } catch {
    // no new context to be had: the current one stays
  } finally {
    renewing = false;
  }
}

/** Renews the audio while the panel is open, and when speakers come or go. */
export function keepAudioFresh() {
  const renew = () => void renewAudio();
  const timer = setInterval(renew, RENEW_EVERY_MS);
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  devices?.addEventListener?.('devicechange', renew);
  return () => {
    clearInterval(timer);
    devices?.removeEventListener?.('devicechange', renew);
  };
}

/** Browsers only allow audio after a gesture — call from any tap to arm it. */
export function unlockAudio() {
  audio();
}
