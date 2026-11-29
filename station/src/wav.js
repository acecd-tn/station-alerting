// Small WAV toolkit: decode PCM/float WAV to mono float samples, resample,
// build the alert sequence with a volume ramp, and encode 16-bit PCM WAV.

export const RATE = 22050;

export function decodeWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let fmt = null;
  let data = null;
  for (let off = 12; off + 8 <= buf.length; ) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size));
    if (id === 'fmt ') {
      fmt = { format: body.readUInt16LE(0), channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
      if (fmt.format === 0xfffe && body.length >= 26) fmt.format = body.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE
    } else if (id === 'data') {
      data = body;
    }
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV file missing fmt or data');
  const { format, channels, bits } = fmt;
  const bytes = bits / 8;
  const frames = Math.floor(data.length / (bytes * channels));
  const read = {
    '1:8': (o) => (data.readUInt8(o) - 128) / 128,
    '1:16': (o) => data.readInt16LE(o) / 32768,
    '1:24': (o) => data.readIntLE(o, 3) / 8388608,
    '1:32': (o) => data.readInt32LE(o) / 2147483648,
    '3:32': (o) => data.readFloatLE(o),
  }[`${format}:${bits}`];
  if (!read) throw new Error(`unsupported WAV encoding (format ${format}, ${bits}-bit); save it as 16-bit PCM`);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += read((i * channels + c) * bytes);
    out[i] = s / channels;
  }
  return { rate: fmt.rate, samples: out };
}

export function resample(samples, from, to = RATE) {
  if (from === to) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  const ratio = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const f = x - i0;
    out[i] = (samples[i0] ?? 0) * (1 - f) + (samples[i0 + 1] ?? samples[i0] ?? 0) * f;
  }
  return out;
}

export function encodeWav(samples, rate = RATE) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// [tone, voice] gap [tone, voice] ... with one continuous volume ramp from
// startVolume to maxVolume over rampSeconds (smooth S-curve), then held.
export function buildSequence({ tone, speech, repeat = 2, gapSeconds = 3, toneEveryRepeat = true, rampSeconds = 4, startVolume = 0.3, maxVolume = 1, rate = RATE }) {
  const parts = [];
  const pause = (s) => new Float32Array(Math.round(s * rate));
  for (let r = 0; r < repeat; r++) {
    if (r > 0) parts.push(pause(gapSeconds));
    if (tone && (r === 0 || toneEveryRepeat)) parts.push(tone, pause(0.4));
    if (speech) parts.push(speech);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  const rampN = Math.max(1, Math.round(rampSeconds * rate));
  for (let i = 0; i < total; i++) {
    const x = Math.min(1, i / rampN);
    const curve = x * x * (3 - 2 * x); // smoothstep
    out[i] *= startVolume + (maxVolume - startVolume) * curve;
  }
  return out;
}
