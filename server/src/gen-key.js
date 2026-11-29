// Print random keys for IAR_KEY and ADMIN_KEY.
import crypto from 'node:crypto';
const n = Number(process.argv[2] || 2);
for (let i = 0; i < n; i++) console.log(crypto.randomBytes(24).toString('base64url'));
