// Refreshes the static GitHub Pages demo in docs/demo/ from a real demo run.
//   npm run demo && node scripts/build-pages.mjs
// The reports are the unmodified HTML output of `contractlab run` and
// `contractlab graphql`; nothing on the Pages site talks to a backend.
import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/demo');
await mkdir(out, { recursive: true });
process.chdir(root);
for (const [from, to] of [['v2.html', 'breaking-change.html'], ['v2-fixed.html', 'compatible-fix.html']]) {
  await copyFile(path.join(root, 'examples/orders/out', from), path.join(out, to));
  console.log(`docs/demo/${to}`);
}
await main(['graphql', 'examples/graphql/orders-v1.graphql', 'examples/graphql/orders-v2.graphql', '--operations', 'examples/graphql/operations', '--format', 'html', '-o', 'docs/demo/graphql.html', '--fail-on', 'none'], { isTTY: false });
console.log('docs/demo/graphql.html');
