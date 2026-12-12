import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { config: loadDotenv } = require('dotenv');

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(appDir, '..');

const dotenvQuiet = { quiet: true };
loadDotenv({ path: path.join(root, '.env'), ...dotenvQuiet });
loadDotenv({ path: path.join(root, 'frontend', '.env.development'), ...dotenvQuiet });
loadDotenv({ path: path.join(appDir, '.env.development'), ...dotenvQuiet });

// Node rejects DDEV's certificate unless the mkcert CA is trusted. start.ps1
// sets NODE_EXTRA_CA_CERTS the same way; this script does it for `npm run dev`.
if (!process.env.NODE_EXTRA_CA_CERTS) {
  const fromEnv = (process.env.MKCERT_CA ?? '').trim();
  let ca = fromEnv && fs.existsSync(fromEnv) ? fromEnv : '';
  if (!ca) {
    try {
      const caRoot = execFileSync('mkcert', ['-CAROOT'], { encoding: 'utf8' })
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(Boolean);
      const pem = caRoot ? path.join(caRoot, 'rootCA.pem') : '';
      if (pem && fs.existsSync(pem)) {
        ca = pem;
      }
    } catch {
      ca = '';
    }
  }
  if (ca) {
    process.env.NODE_EXTRA_CA_CERTS = ca;
  }
}

const port = (process.env.NEXT_PORT ?? '').trim();
if (!port) {
  process.stderr.write(
    'NEXT_PORT is required in the root .env, and it must differ from GATSBY_PORT.\n',
  );
  process.exit(1);
}

const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
const child = spawn(process.execPath, [nextBin, 'dev', '--port', port], {
  cwd: appDir,
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code) => {
  process.exit(code ?? 1);
});
