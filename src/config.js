// contractlab.yaml loading and validation. Paths inside the file are relative
// to the file's directory.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseText } from './openapi/load.js';
import { RULE_BY_ID, SEVERITIES } from './diff/rules.js';

export class ConfigError extends Error {}

const TOP = new Set(['contracts', 'consumers', 'targets', 'generate', 'limits', 'rules', 'failOn', 'report', 'store']);

/**
 * @param {string} file
 */
export async function loadConfig(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new ConfigError(`Cannot read config ${file}: ${/** @type {any} */ (e).code === 'ENOENT' ? 'file not found' : /** @type {Error} */ (e).message}`);
  }
  const { data, issues } = parseText(text, file);
  if (issues.length) throw new ConfigError(`${file}:${issues[0].line ?? '?'} ${issues[0].message}`);
  return normalizeConfig(data ?? {}, path.dirname(path.resolve(file)), file);
}

/**
 * @param {any} d
 * @param {string} baseDir
 * @param {string} label
 */
export function normalizeConfig(d, baseDir, label = 'config') {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new ConfigError(`${label}: must be a mapping`);
  for (const k of Object.keys(d)) if (!TOP.has(k)) throw new ConfigError(`${label}: unknown key "${k}" (expected one of ${[...TOP].join(', ')})`);
  const rel = (/** @type {any} */ p) => (typeof p === 'string' && !p.startsWith('store:') ? path.resolve(baseDir, p) : p);
  const c = d.contracts ?? {};
  const consumers = d.consumers === undefined ? [] : Array.isArray(d.consumers) ? d.consumers : [d.consumers];
  for (const x of consumers) if (typeof x !== 'string') throw new ConfigError(`${label}: consumers must be paths`);
  const rules = d.rules ?? {};
  const severity = rules.severity ?? {};
  for (const [id, sev] of Object.entries(severity)) {
    if (!RULE_BY_ID.has(id)) throw new ConfigError(`${label}: rules.severity: unknown rule ${id}`);
    if (!SEVERITIES.includes(/** @type {any} */ (sev))) throw new ConfigError(`${label}: rules.severity.${id} must be one of ${SEVERITIES.join(', ')}`);
  }
  const ignore = rules.ignore ?? [];
  if (!Array.isArray(ignore)) throw new ConfigError(`${label}: rules.ignore must be a list`);
  for (const id of ignore) if (!RULE_BY_ID.has(id)) throw new ConfigError(`${label}: rules.ignore: unknown rule ${id}`);
  const failOn = d.failOn ?? 'breaking';
  if (![...SEVERITIES, 'none'].includes(failOn)) throw new ConfigError(`${label}: failOn must be one of ${SEVERITIES.join(', ')}, none`);
  const gen = d.generate ?? {};
  if (typeof gen !== 'object') throw new ConfigError(`${label}: generate must be a mapping`);
  if (gen.seed !== undefined && !Number.isInteger(gen.seed)) throw new ConfigError(`${label}: generate.seed must be an integer`);
  for (const k of ['maxCasesPerInteraction', 'maxCases']) if (gen[k] !== undefined && !(Number.isInteger(gen[k]) && gen[k] >= 0 && gen[k] <= 10000)) throw new ConfigError(`${label}: generate.${k} must be an integer 0-10000`);
  const limits = d.limits ?? {};
  const bounds = { timeoutMs: [100, 600000], totalTimeoutMs: [1000, 3600000], maxRequests: [1, 100000], concurrency: [1, 16], maxBodyBytes: [1024, 100 * 1024 * 1024], maxShrinkRequests: [0, 1000], delayMs: [0, 60000] };
  for (const [k, v] of Object.entries(limits)) {
    const b = /** @type {any} */ (bounds)[k];
    if (!b) throw new ConfigError(`${label}: unknown limit "${k}"`);
    if (!Number.isInteger(v) || v < b[0] || v > b[1]) throw new ConfigError(`${label}: limits.${k} must be an integer from ${b[0]} to ${b[1]}`);
  }
  return {
    baseDir,
    contracts: { old: rel(c.old), new: rel(c.new) },
    consumers: consumers.map(rel),
    targets: d.targets ?? null,
    generate: { enabled: gen.enabled !== false, seed: gen.seed, maxCasesPerInteraction: gen.maxCasesPerInteraction, maxCases: gen.maxCases, unsafe: gen.unsafe === true },
    limits,
    rules: { severity, ignore },
    failOn,
    report: d.report ?? {},
    store: d.store ? path.resolve(baseDir, d.store) : null,
  };
}
