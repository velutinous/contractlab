// Release build: produces dist/ with
//   contractlab-<version>.tgz          npm package (npm install -g ./contractlab-*.tgz)
//   contractlab-<version>.mjs          standalone single file (node contractlab-*.mjs ...), dependencies inlined
//   contractlab-demo-report-<version>.html  the demo report (static, self-contained)
//   SHA256SUMS
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const v = pkg.version;
await rm(dist, { recursive: true, force: true });
await mkdir(dist);

// 1. Standalone bundle. Keep function bodies intact: the HTML viewer is
// serialised with Function.prototype.toString and hashed for the CSP.
await build({
  entryPoints: [path.join(root, 'bin/contractlab.js')],
  outfile: path.join(dist, `contractlab-${v}.mjs`),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: false,
  legalComments: 'eof',
  banner: { js: `// ContractLab ${v} standalone build. Apache-2.0. Bundles yaml (ISC) and graphql (MIT); see THIRD_PARTY_NOTICES.md.\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);` },
  logLevel: 'warning',
});

// 2. npm package
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const packed = execFileSync(npm, ['pack', '--pack-destination', dist, '--json'], { cwd: root, encoding: 'utf8' });
const tgz = JSON.parse(packed)[0].filename;

// 3. Demo report, if the demo has been run
try {
  await copyFile(path.join(root, 'examples/orders/out/v2.html'), path.join(dist, `contractlab-demo-report-${v}.html`));
} catch {
  console.warn('examples/orders/out/v2.html not found: run "npm run demo" first to include the demo report');
}

// 4. Checksums
const lines = [];
for (const f of (await readdir(dist)).sort()) {
  const h = createHash('sha256').update(await readFile(path.join(dist, f))).digest('hex');
  lines.push(`${h}  ${f}`);
}
await writeFile(path.join(dist, 'SHA256SUMS'), lines.join('\n') + '\n');
console.log(`dist/ ready (${tgz}):\n${lines.join('\n')}`);
