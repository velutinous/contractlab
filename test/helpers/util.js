// Shared test helpers.
import { loadContractFromFiles } from '../../src/openapi/load.js';
import { compareContracts } from '../../src/diff/compare.js';
import { parse as parseYaml, stringify } from 'yaml';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Minimal OpenAPI document with one GET operation returning `schema`. */
export function api({ version = '3.1.0', schema = { type: 'object' }, params = [], extra = {}, security, requestBody, method = 'get', responses } = {}) {
  const op = {
    parameters: params,
    responses: responses ?? { 200: { description: 'ok', content: { 'application/json': { schema } } } },
  };
  if (security !== undefined) op.security = security;
  if (requestBody) op.requestBody = requestBody;
  return { openapi: version, info: { title: 'T', version: '1' }, paths: { '/things/{id}': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], [method]: op } }, ...extra };
}

/** @param {any} a @param {any} b @param {any} [opts] */
export async function diff(a, b, opts) {
  const oldSet = await loadContractFromFiles({ 'api.yaml': typeof a === 'string' ? a : stringify(a) }, 'api.yaml');
  const newSet = await loadContractFromFiles({ 'api.yaml': typeof b === 'string' ? b : stringify(b) }, 'api.yaml');
  return compareContracts(oldSet, newSet, opts).findings;
}

export const rules = (/** @type {any[]} */ fs) => fs.map((f) => `${f.rule}:${f.severity}`).sort();
export const has = (/** @type {any[]} */ fs, /** @type {string} */ rule, /** @type {string} */ severity) => fs.some((f) => f.rule === rule && (!severity || f.severity === severity));
export const breaking = (/** @type {any[]} */ fs) => fs.filter((f) => f.severity === 'breaking');

/**
 * Start a throwaway HTTP server on an ephemeral port.
 * @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} handler
 */
export async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = /** @type {any} */ (server.address());
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** Start the demo orders service on an ephemeral port. */
export async function startDemo(flavour) {
  const child = spawn(process.execPath, [path.join(ROOT, 'examples/orders/service/server.mjs'), '--flavour', flavour, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = /listening on (http:\/\/\S+)/.exec(buf);
      if (m) resolve(m[1]);
    });
    child.on('exit', (c) => reject(new Error(`demo server exited ${c}`)));
  });
  return { url, close: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
}

export { parseYaml };
