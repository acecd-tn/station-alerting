#!/usr/bin/env node
// Self-hosted relay server.   node src/index.js [config.json]
// Environment overrides: PORT, HOST, IAR_KEY, ADMIN_KEY, DATA_DIR, PUBLIC_URL

import fs from 'node:fs';
import path from 'node:path';
import { createNodeRelay } from './node.js';

const configPath = path.resolve(process.argv[2] || process.env.CONFIG || 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT' || !(process.env.IAR_KEY && process.env.ADMIN_KEY)) {
    console.error(`Cannot read ${configPath}: ${err.message}\nCopy config.example.json to config.json and edit it.`);
    process.exit(1);
  }
}

const port = Number(process.env.PORT || config.port || 8080);
const host = process.env.HOST || config.host || '0.0.0.0';
const iarKey = process.env.IAR_KEY || config.iarKey;
const adminKey = process.env.ADMIN_KEY || config.adminKey;
const dataDir = path.resolve(path.dirname(configPath), process.env.DATA_DIR || config.dataDir || 'data');

const weak = (k) => !k || k.length < 24 || /change-me/i.test(k);
if (weak(iarKey) || weak(adminKey)) {
  console.error('iarKey and adminKey must be random values of at least 24 characters. Generate them with: npm run gen-key');
  process.exit(1);
}

const { server } = createNodeRelay({
  iarKey, adminKey, dataDir,
  replayWindowMinutes: config.replayWindowMinutes,
  publicUrl: process.env.PUBLIC_URL || config.publicUrl,
  stations: config.stations || [],
});
server.listen(port, host, () => console.log(`[relay] listening on ${host}:${port}; admin page at /admin; data in ${dataDir}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
