/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chimeCall,
  chimeLate,
  chimeNewOrder,
  chimePaid,
  chimeTicket,
  DEFAULT_ORDER_SOUND_BEEPS,
  DEFAULT_SOUND_VOLUME,
  ORDER_SOUND_STYLES,
  renewAudio,
  setVolume,
  unlockAudio,
  type OrderSoundStyle,
} from '../src/lib/sound.ts';

type ParamEvent = { kind: 'set' | 'exp' | 'lin'; value: number; time: number };

class FakeParam {
  value = 1;
  events: ParamEvent[] = [];
  setValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    if (value <= 0) throw new RangeError('exponential ramp value must be positive');
    this.events.push({ kind: 'exp', value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push({ kind: 'lin', value, time });
    return this;
  }
}

class FakeNode {
  connected: FakeNode[] = [];
  disconnected = 0;
  connect(target: FakeNode) {
    this.connected.push(target);
    return target;
  }
  disconnect() {
    this.disconnected++;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeBiquad extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new FakeParam();
  Q = new FakeParam();
  gain = new FakeParam();
}

class FakeWaveShaper extends FakeNode {
  curve: Float32Array | null = null;
  oversample: OverSampleType = 'none';
}

class FakeOscillator extends FakeNode {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  start(at = 0) {
    this.startedAt = at;
  }
  stop(at = 0) {
    this.stoppedAt = at;
  }
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  state: AudioContextState = 'running';
  currentTime = 1;
  destination = new FakeNode();
  gains: FakeGain[] = [];
  filters: FakeBiquad[] = [];
  shapers: FakeWaveShaper[] = [];
  oscillators: FakeOscillator[] = [];
  resumes = 0;
  constructor() {
    FakeAudioContext.last = this;
  }
  closed = 0;
  close() {
    this.closed++;
    this.state = 'closed';
    return Promise.resolve();
  }
  resume() {
    this.resumes++;
    this.state = 'running';
    return Promise.resolve();
  }
  createGain() {
    const node = new FakeGain();
    this.gains.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeBiquad();
    this.filters.push(node);
    return node;
  }
  createWaveShaper() {
    const node = new FakeWaveShaper();
    this.shapers.push(node);
    return node;
  }
  createOscillator() {
    const node = new FakeOscillator();
    this.oscillators.push(node);
    return node;
  }
}

let origAudioContext: typeof window.AudioContext | undefined;

beforeEach(() => {
  origAudioContext = window.AudioContext;
  (window as unknown as { AudioContext: unknown }).AudioContext = class extends FakeAudioContext {};
  FakeAudioContext.last = null;
  setVolume(DEFAULT_SOUND_VOLUME);
});

afterEach(() => {
  setVolume(DEFAULT_SOUND_VOLUME);
  (window as unknown as { AudioContext: unknown }).AudioContext = origAudioContext;
});

describe('loud notification sounds', () => {
  test('defaults to full volume, double beeps, and includes the siren style', () => {
    expect(DEFAULT_SOUND_VOLUME).toBe(1);
    expect(DEFAULT_ORDER_SOUND_BEEPS).toBe(2);
    expect(Object.keys(ORDER_SOUND_STYLES)).toEqual(['marimba', 'bell', 'beep', 'siren']);
  });

  test('routes every order style through presence EQ and a soft-clipping limiter at full output', () => {
    for (const style of Object.keys(ORDER_SOUND_STYLES) as OrderSoundStyle[]) {
      FakeAudioContext.last = null;
      (window as unknown as { AudioContext: unknown }).AudioContext = class extends (
        FakeAudioContext
      ) {};
      const stop = chimeNewOrder(style, 2);
      const ac = FakeAudioContext.last!;
      expect(ac).toBeDefined();
      expect(ac.filters).toHaveLength(1);
      expect(ac.filters[0]!.type).toBe('peaking');
      expect(ac.filters[0]!.frequency.value).toBeGreaterThanOrEqual(2000);
      expect(ac.filters[0]!.gain.value).toBeGreaterThan(0);

      expect(ac.shapers).toHaveLength(1);
      const curve = ac.shapers[0]!.curve!;
      expect(curve.length).toBeGreaterThan(256);
      expect(curve[0]!).toBeCloseTo(-0.99, 2);
      expect(curve[curve.length - 1]!).toBeCloseTo(0.99, 2);
      // Strong saturation: 25% input already drives past 70% full-scale output.
      expect(curve[Math.floor(curve.length * 0.625)]!).toBeGreaterThan(0.7);
      for (let i = 1; i < curve.length; i++)
        expect(curve[i]!).toBeGreaterThanOrEqual(curve[i - 1]!);

      // Drive stage boosts signal into the limiter, output stage hits full volume (1.0).
      const driveGain = ac.gains[0]!;
      const outGain = ac.gains[1]!;
      expect(driveGain.gain.value).toBeGreaterThan(2);
      expect(outGain.gain.value).toBe(1);
      expect(outGain.connected).toContain(ac.destination);
      expect(ac.oscillators.length).toBeGreaterThan(0);

      stop?.();
      expect(driveGain.disconnected).toBe(1);
      expect(outGain.disconnected).toBe(1);
      // Stopping twice is safe and idempotent.
      stop?.();
      expect(outGain.disconnected).toBe(1);
    }
  });

  test('holds note envelopes instead of decaying away immediately and sweeps siren frequency', () => {
    const stopMarimba = chimeNewOrder('marimba', 1);
    const ac = FakeAudioContext.last!;
    // First note envelope gain is index 2 (after drive and master out).
    const noteEnv = ac.gains[2]!;
    expect(noteEnv.gain.events.map((e) => e.kind)).toEqual(['set', 'exp', 'lin', 'exp']);
    const [, peak, sustain] = noteEnv.gain.events;
    expect(sustain!.value).toBeGreaterThan(peak!.value * 0.8);
    expect(sustain!.time - peak!.time).toBeGreaterThan(0.15);
    stopMarimba?.();

    const stopSiren = chimeNewOrder('siren', 1);
    const sirenOscs = ac.oscillators.filter((o) =>
      o.frequency.events.some((e) => e.kind === 'lin' && e.value >= 2800),
    );
    expect(sirenOscs.length).toBeGreaterThanOrEqual(4);
    stopSiren?.();
  });

  test('masters payment, kitchen, and pickup alerts through the same loud bus', () => {
    for (const play of [chimePaid, chimeTicket, chimeLate, chimeCall]) {
      (window as unknown as { AudioContext: unknown }).AudioContext = class extends (
        FakeAudioContext
      ) {};
      play();
      const ac = FakeAudioContext.last!;
      expect(ac.filters).toHaveLength(1);
      expect(ac.shapers).toHaveLength(1);
      expect(ac.gains[0]!.gain.value).toBeGreaterThan(2);
      expect(ac.gains[1]!.gain.value).toBe(1);
      expect(ac.oscillators.length).toBeGreaterThan(0);
    }
  });

  test('respects volume clamping, zero mute, and resumes suspended audio contexts', () => {
    setVolume(0);
    expect(chimeNewOrder('marimba', 2)).toBeUndefined();
    chimePaid();
    const ac = FakeAudioContext.last!;
    expect(ac.oscillators).toHaveLength(0);

    setVolume(5);
    const stop = chimeNewOrder('beep', 1);
    expect(ac.gains[1]!.gain.value).toBe(1);
    stop?.();

    ac.state = 'suspended';
    unlockAudio();
    expect(ac.resumes).toBe(1);
    expect<AudioContextState>(ac.state).toBe('running');
  });

  test('renews the context only when the replacement really runs', async () => {
    let blocked = false;
    const made: FakeAudioContext[] = [];
    (window as unknown as { AudioContext: unknown }).AudioContext = class extends FakeAudioContext {
      constructor() {
        super();
        if (blocked) this.state = 'suspended';
        made.push(this);
      }
      override resume() {
        return blocked ? Promise.resolve() : super.resume();
      }
    };
    unlockAudio();

    blocked = true;
    await renewAudio();
    expect(made[1]!.closed).toBe(1);
    chimeTicket();
    expect(made[0]!.oscillators.length).toBeGreaterThan(0);

    blocked = false;
    await renewAudio();
    chimeTicket();
    expect(made).toHaveLength(3);
    expect(made[2]!.oscillators.length).toBeGreaterThan(0);
  });
});
