#!/usr/bin/env node
// Stand-in for piper.exe in tests. Behaviour is chosen by the model file
// name: "*ok*" writes a WAV, "*fail*" exits 1, "*hang*" never finishes,
// "*empty*" exits 0 without writing a file. It records its arguments and
// the text it received on standard input next to the output file.
import fs from 'node:fs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const model = opt('--model') || '';
const out = opt('--output_file');

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (text += d));
process.stdin.on('end', () => {
  fs.writeFileSync(`${out}.call.json`, JSON.stringify({ args, stdin: text, cwd: process.cwd() }));
  if (model.includes('fail')) {
    process.stderr.write('Failed to load voice model\n');
    process.exit(1);
  }
  if (model.includes('hang')) {
    setInterval(() => {}, 1000);
    return;
  }
  if (model.includes('empty')) process.exit(0);
  // 0.5 s of a 300 Hz tone at 22050 Hz, 16-bit mono
  const rate = 22050;
  const n = rate / 2;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 300 * i) / rate) * 16000), i * 2);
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
  fs.writeFileSync(out, Buffer.concat([h, data]));
});
