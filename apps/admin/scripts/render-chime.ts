// Renders "pedido novo" (src/lib/sound.ts NEW_ORDER, the same loud synthesis offline) into the app's
// notification sounds (ADR 0044 §5): ios/App/App/pedido-novo.caf (APNs `sound`) and
// android/app/src/main/res/raw/pedido_novo.ogg (the "Pedidos novos" channel). Needs ffmpeg.
// Rerun after changing the chime: `bun scripts/render-chime.ts`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ORDER_SOUND_BEEPS,
  NEW_ORDER,
  NEW_ORDER_INTERVAL,
  PARTIALS,
} from '../src/lib/sound.ts';

const RATE = 44_100;
const DRIVE = 2.2;
const SHAPER_DRIVE = 3.8;
const HOLD = 0.6;
const SCALE = 0.22;
const root = fileURLToPath(new URL('..', import.meta.url));
const oneEnd = Math.max(...NEW_ORDER.map(([, at, , len]) => at + len));
const end = (DEFAULT_ORDER_SOUND_BEEPS - 1) * NEW_ORDER_INTERVAL + oneEnd + 0.08;
const pcm = new Float64Array(Math.ceil(end * RATE));

const triangle = (phase: number) => {
  const p = ((phase % 1) + 1) % 1;
  return 1 - 4 * Math.abs(p - 0.5);
};
const ramp = (a: number, b: number, t0: number, t1: number, t: number) =>
  a * (b / a) ** ((t - t0) / (t1 - t0));

for (let rep = 0; rep < DEFAULT_ORDER_SOUND_BEEPS; rep++) {
  const base = rep * NEW_ORDER_INTERVAL;
  for (const [freq, relAt, gain, length] of NEW_ORDER) {
    const at = base + relAt;
    const peak = gain * SCALE;
    const atk = Math.min(0.004, length * 0.15);
    const holdEnd = Math.max(at + atk + 0.005, at + length * HOLD);
    const sustain = peak * 0.86;
    for (let i = Math.floor(at * RATE); i < pcm.length; i++) {
      const t = i / RATE;
      if (t > at + length) break;
      const env =
        t < at + atk
          ? ramp(0.0001, peak, at, at + atk, t)
          : t < holdEnd
            ? peak + (sustain - peak) * ((t - (at + atk)) / (holdEnd - (at + atk)))
            : ramp(sustain, 0.0001, holdEnd, at + length, t);
      let v = 0;
      for (const [mult, g] of PARTIALS) {
        const pg =
          mult > 1.02 && t > holdEnd
            ? g + (g * 0.35 - g) * ((t - holdEnd) / (at + length - holdEnd))
            : g;
        v += triangle(freq * mult * (t - at)) * pg;
      }
      pcm[i]! += v * env;
    }
  }
}

const norm = Math.tanh(SHAPER_DRIVE);
const data = Buffer.alloc(pcm.length * 2);
pcm.forEach((v, i) => {
  const driven = Math.max(-1, Math.min(1, v * DRIVE));
  const shaped = (Math.tanh(driven * SHAPER_DRIVE) / norm) * 0.99;
  data.writeInt16LE(Math.round(shaped * 32767), i * 2);
});
const head = Buffer.alloc(44);
head.write('RIFF', 0);
head.writeUInt32LE(36 + data.length, 4);
head.write('WAVEfmt ', 8);
head.writeUInt32LE(16, 16);
head.writeUInt16LE(1, 20);
head.writeUInt16LE(1, 22);
head.writeUInt32LE(RATE, 24);
head.writeUInt32LE(RATE * 2, 28);
head.writeUInt16LE(2, 32);
head.writeUInt16LE(16, 34);
head.write('data', 36);
head.writeUInt32LE(data.length, 40);

const tmp = join(tmpdir(), `vendua-chime-${process.pid}`);
mkdirSync(tmp, { recursive: true });
const wav = join(tmp, 'chime.wav');
writeFileSync(wav, Buffer.concat([head, data]));
const ff = (...args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, ...args]);
const caf = join(root, 'ios/App/App/pedido-novo.caf');
const ogg = join(root, 'android/app/src/main/res/raw/pedido_novo.ogg');
mkdirSync(join(root, 'android/app/src/main/res/raw'), { recursive: true });
// linear PCM in a CAF: what iOS plays for a notification, under its 30 s limit
ff('-c:a', 'pcm_s16le', '-f', 'caf', caf);
ff('-c:a', 'libvorbis', '-q:a', '6', '-map_metadata', '-1', '-fflags', '+bitexact', ogg);
rmSync(tmp, { recursive: true, force: true });
console.log(`chime: ${end.toFixed(2)} s → ${caf}, ${ogg}`);
