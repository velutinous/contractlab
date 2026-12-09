#!/usr/bin/env node
// End-to-end demonstration, entirely local:
//   1. start the Orders API as v1 (baseline) and v2 (candidate) on free ports
//   2. show the billing dashboard working on v1 and crashing on v2
//   3. run ContractLab: static diff + consumer assertions + live requests
//   4. repeat with the compatible fix (v2-fixed)
// Writes HTML reports to examples/orders/out/. Usage: npm run demo

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');
const bold = (/** @type {string} */ s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);

/** @param {string} flavour */
function start(flavour) {
  const child = spawn(process.execPath, [path.join(here, 'service/server.mjs'), '--flavour', flavour, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = /listening on (http:\/\/\S+)/.exec(buf);
      if (m) resolve({ url: m[1], stop: () => child.kill('SIGTERM') });
    });
    child.on('exit', (c) => reject(new Error(`${flavour} service exited with ${c}`)));
  });
}

/** @param {string} url */
function dashboard(url) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, 'client/billing-dashboard.mjs'), url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('exit', (code) => resolve({ code, text }));
  });
}

/**
 * @param {string} title
 * @param {string} newContract
 * @param {string} flavour
 */
async function scenario(title, newContract, flavour) {
  console.log(`\n${bold(`== ${title}`)}`);
  const v1 = /** @type {any} */ (await start('v1'));
  const v2 = /** @type {any} */ (await start(flavour));
  try {
    const d = /** @type {any} */ (await dashboard(v2.url));
    const crash = /Error: .*/.exec(d.text)?.[0];
    console.log(`billing dashboard against ${flavour}: ${d.code === 0 ? 'works' : `CRASHES (${crash})`}`);
    const html = path.join(out, `${flavour}.html`);
    const code = await main(
      ['run', '--config', path.join(here, 'contractlab.yaml'), '--new', newContract, '--baseline', v1.url, '--candidate', v2.url, '--environment', 'local', '--report', `html:${html}`, '--report', `json:${html.replace(/html$/, 'json')}`],
      { isTTY: process.stdout.isTTY },
    );
    console.log(`\ncontractlab exit code ${code}; report: ${path.relative(process.cwd(), html)}`);
    return code;
  } finally {
    v1.stop();
    v2.stop();
  }
}

await mkdir(out, { recursive: true });
await writeFile(path.join(out, '.gitignore'), '*\n');
const broken = await scenario('v1 -> v2: add "partially_refunded" to the order status enum', 'contracts/orders-v2.yaml', 'v2');
const fixed = await scenario('v1 -> v2-fixed: keep the enum, add an optional "refund" object', 'contracts/orders-v2-fixed.yaml', 'v2-fixed');
console.log(`\n${bold('Summary')}: breaking change detected (exit ${broken}); compatible fix passes (exit ${fixed}).`);
process.exitCode = broken === 1 && fixed === 0 ? 0 : 1;
