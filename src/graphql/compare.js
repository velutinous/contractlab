// GraphQL SDL support (second protocol, added after the OpenAPI workflow).
// Schema-level classification comes from graphql-js (findSchemaChanges), which
// already implements the GraphQL direction rules. ContractLab adds what it
// does not: exact SDL locations, consumer operations (which ones a change
// actually affects, and which no longer validate), and the shared report
// format, viewer, SARIF and exit codes.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  parse, buildASTSchema, findSchemaChanges, BreakingChangeType, DangerousChangeType, validate, visit, TypeInfo, visitWithTypeInfo,
  getNamedType, isEnumType, Kind, GraphQLError, validateSchema,
} from 'graphql';
import { rule, SEVERITY_RANK } from '../diff/rules.js';
import { summarize, REPORT_VERSION } from '../analyze.js';
import { VERSION } from '../version.js';

/** graphql-js change type -> ContractLab rule id */
export const GQL_RULES = {
  TYPE_REMOVED: 'CL300', TYPE_CHANGED_KIND: 'CL301', TYPE_REMOVED_FROM_UNION: 'CL302', VALUE_REMOVED_FROM_ENUM: 'CL303',
  REQUIRED_INPUT_FIELD_ADDED: 'CL304', IMPLEMENTED_INTERFACE_REMOVED: 'CL305', FIELD_REMOVED: 'CL306', FIELD_CHANGED_KIND: 'CL307',
  REQUIRED_ARG_ADDED: 'CL308', ARG_REMOVED: 'CL309', ARG_CHANGED_KIND: 'CL310', DIRECTIVE_REMOVED: 'CL311', DIRECTIVE_ARG_REMOVED: 'CL312',
  REQUIRED_DIRECTIVE_ARG_ADDED: 'CL313', DIRECTIVE_REPEATABLE_REMOVED: 'CL314', DIRECTIVE_LOCATION_REMOVED: 'CL315',
  VALUE_ADDED_TO_ENUM: 'CL320', TYPE_ADDED_TO_UNION: 'CL321', OPTIONAL_INPUT_FIELD_ADDED: 'CL322', OPTIONAL_ARG_ADDED: 'CL323',
  IMPLEMENTED_INTERFACE_ADDED: 'CL324', ARG_DEFAULT_VALUE_CHANGE: 'CL325', INPUT_FIELD_DEFAULT_VALUE_CHANGE: 'CL326',
};
const SAFE_RULE = 'CL330';

/**
 * @param {string} file
 */
export async function loadSdl(file) {
  const rel = path.relative(process.cwd(), file) || file;
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    return { rel, text: '', schema: null, doc: null, issues: [{ severity: 'error', code: 'read-error', message: /** @type {any} */ (e).code === 'ENOENT' ? 'File not found' : String(e), file: rel, pointer: '' }] };
  }
  return parseSdl(text, rel);
}

/**
 * @param {string} text
 * @param {string} rel
 */
export function parseSdl(text, rel) {
  /** @type {any[]} */
  const issues = [];
  /** @type {import('graphql').DocumentNode | null} */
  let doc = null;
  /** @type {import('graphql').GraphQLSchema | null} */
  let schema = null;
  try {
    doc = parse(text, { maxTokens: 200_000 });
    schema = buildASTSchema(doc);
    // buildASTSchema checks the SDL; validateSchema checks the type system
    // (interfaces implemented correctly, root types are objects, and so on).
    for (const e of validateSchema(schema)) issues.push({ severity: 'error', code: 'graphql-schema', message: e.message, file: rel, pointer: '', line: e.locations?.[0]?.line, col: e.locations?.[0]?.column });
    if (issues.length) return { rel, text, schema: null, doc, issues };
  } catch (e) {
    const err = /** @type {GraphQLError} */ (e);
    issues.push({ severity: 'error', code: 'graphql-error', message: err.message, file: rel, pointer: '', line: err.locations?.[0]?.line, col: err.locations?.[0]?.column });
    return { rel, text, schema: null, doc, issues };
  }
  return { rel, text, schema, doc, issues };
}

/**
 * Index SDL definitions by schema coordinate: Type, Type.field, Type.field(arg:), Enum.VALUE, @directive.
 * @param {import('graphql').DocumentNode} doc
 */
function coordinateIndex(doc) {
  /** @type {Map<string, number>} */
  const idx = new Map();
  for (const def of doc.definitions) {
    const d = /** @type {any} */ (def);
    if (!d.name) continue;
    const name = d.name.value;
    const line = d.loc?.startToken.line;
    if (d.kind === Kind.DIRECTIVE_DEFINITION) {
      idx.set(`@${name}`, line);
      for (const a of d.arguments ?? []) idx.set(`@${name}(${a.name.value}:)`, a.loc?.startToken.line);
      continue;
    }
    if (!idx.has(name)) idx.set(name, line);
    for (const f of d.fields ?? []) {
      idx.set(`${name}.${f.name.value}`, f.loc?.startToken.line);
      for (const a of f.arguments ?? []) idx.set(`${name}.${f.name.value}(${a.name.value}:)`, a.loc?.startToken.line);
    }
    for (const v of d.values ?? []) idx.set(`${name}.${v.name.value}`, v.loc?.startToken.line);
  }
  return idx;
}

/** Pull the schema coordinate out of a graphql-js change description. */
export function coordinateOf(/** @type {string} */ description) {
  const arg = /([A-Za-z_]\w*\.[A-Za-z_]\w*\([A-Za-z_]\w*:\))/.exec(description);
  if (arg) return arg[1];
  const dir = /(@[A-Za-z_]\w*)/.exec(description);
  if (dir) return dir[1];
  const field = /([A-Za-z_]\w*\.[A-Za-z_]\w*)/.exec(description);
  if (field) return field[1];
  const type = /^(?:\w+ )*?([A-Z_][\w]*) (?:was|changed|is|no longer)/.exec(description);
  return type ? type[1] : null;
}

/**
 * Schema coordinates an operation uses: Type.field and Type.field(arg:), plus
 * the named output/input types it touches.
 * @param {import('graphql').GraphQLSchema} schema
 * @param {import('graphql').DocumentNode} doc
 */
export function usedCoordinates(schema, doc) {
  const typeInfo = new TypeInfo(schema);
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {Set<string>} */
  const enumsRead = new Set();
  visit(
    doc,
    visitWithTypeInfo(typeInfo, {
      Field(node) {
        const parent = typeInfo.getParentType();
        if (!parent) return;
        used.add(`${parent.name}.${node.name.value}`);
        used.add(parent.name);
        const out = typeInfo.getType();
        if (out) {
          const named = getNamedType(out);
          used.add(named.name);
          if (isEnumType(named)) enumsRead.add(named.name);
        }
        for (const a of node.arguments ?? []) used.add(`${parent.name}.${node.name.value}(${a.name.value}:)`);
      },
      Argument() {
        const t = typeInfo.getInputType();
        if (t) used.add(getNamedType(t).name);
      },
      ObjectField() {
        const t = typeInfo.getInputType();
        if (t) used.add(getNamedType(t).name);
      },
      VariableDefinition() {
        const t = typeInfo.getInputType();
        if (t) used.add(getNamedType(t).name);
      },
    }),
  );
  return { used, enumsRead };
}

/**
 * @param {{ old: string, new: string, operations?: string[] }} o
 */
export async function analyzeGraphql(o) {
  const a = await loadSdl(o.old);
  const b = await loadSdl(o.new);
  const info = (/** @type {any} */ x) => ({ label: x.rel, path: x.rel, title: path.basename(x.rel), version: null, openapi: 'graphql', sha256: createHash('sha256').update(x.text).digest('hex'), files: [x.rel], valid: !x.issues.length, issues: x.issues });
  /** @type {any} */
  const report = {
    reportVersion: REPORT_VERSION,
    tool: { name: 'contractlab', version: VERSION },
    generatedAt: new Date().toISOString(),
    protocol: 'graphql',
    contracts: { old: info(a), new: info(b) },
    summary: {},
    findings: [],
    consumers: [],
    consumerIssues: [],
    interactions: [],
    runtime: null,
    sources: { old: [{ path: a.rel, sha256: '', text: a.text }], new: [{ path: b.rel, sha256: '', text: b.text }] },
  };
  if (!a.schema || !b.schema) {
    report.summary = summarize(report);
    report.summary.verdict = 'invalid';
    return report;
  }
  const oldIdx = coordinateIndex(/** @type {any} */ (a.doc));
  const newIdx = coordinateIndex(/** @type {any} */ (b.doc));
  const breakingTypes = new Set(Object.values(BreakingChangeType));
  const dangerousTypes = new Set(Object.values(DangerousChangeType));
  /** @type {any[]} */
  const findings = [];
  for (const ch of findSchemaChanges(a.schema, b.schema)) {
    if (ch.type === 'DESCRIPTION_CHANGED') continue;
    const ruleId = /** @type {any} */ (GQL_RULES)[ch.type] ?? SAFE_RULE;
    const r = rule(ruleId);
    const coord = coordinateOf(ch.description);
    const typeName = coord?.split(/[.(]/)[0];
    const oldLine = coord ? oldIdx.get(coord) ?? (typeName ? oldIdx.get(typeName) : undefined) : undefined;
    const newLine = coord ? newIdx.get(coord) ?? (typeName ? newIdx.get(typeName) : undefined) : undefined;
    findings.push({
      id: createHash('sha256').update(`${ch.type}|${ch.description}`).digest('hex').slice(0, 12),
      rule: ruleId,
      name: r.name,
      title: r.title,
      severity: breakingTypes.has(/** @type {any} */ (ch.type)) ? 'breaking' : dangerousTypes.has(/** @type {any} */ (ch.type)) ? r.severity : 'info',
      kind: 'schema',
      operation: typeName ?? undefined,
      field: coord ?? undefined,
      coordinate: coord,
      changeType: ch.type,
      message: ch.description,
      old: oldLine ? { file: a.rel, uri: a.rel.split(path.sep).join('/'), pointer: coord ?? '', line: oldLine } : null,
      new: newLine ? { file: b.rel, uri: b.rel.split(path.sep).join('/'), pointer: coord ?? '', line: newLine } : null,
      assumptions: [...(r.assumptions ?? [])],
      migrations: [...r.migrations],
      affectedConsumers: [],
    });
  }

  // Consumer operations
  const opFiles = [];
  for (const p of o.operations ?? []) opFiles.push(...(await expandOps(p)));
  for (const file of opFiles) {
    const rel = path.relative(process.cwd(), file) || file;
    const text = await readFile(file, 'utf8');
    const consumerName = /^#\s*consumer:\s*(\S+)/m.exec(text)?.[1] ?? path.basename(file).replace(/\.(graphql|gql)$/, '');
    let doc;
    try {
      doc = parse(text, { maxTokens: 100_000 });
    } catch (e) {
      report.consumerIssues.push({ file: rel, line: /** @type {any} */ (e).locations?.[0]?.line, message: /** @type {Error} */ (e).message });
      continue;
    }
    const ops = doc.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
    const oldErrors = validate(a.schema, doc);
    const newErrors = validate(b.schema, doc);
    const fragments = doc.definitions.filter((d) => d.kind === Kind.FRAGMENT_DEFINITION);
    const interactions = ops.map((d) => ({ id: /** @type {any} */ (d).name?.value ?? '(anonymous)', method: /** @type {any} */ (d).operation.toUpperCase(), path: rel, assertions: 0, line: d.loc?.startToken.line }));
    const who = (/** @type {string} */ interaction, /** @type {string} */ reason) => ({ consumer: consumerName, interaction, reason, file: rel });
    ops.forEach((op, i) => {
      const { used, enumsRead } = usedCoordinates(/** @type {any} */ (a.schema), { kind: Kind.DOCUMENT, definitions: [op, ...fragments] });
      for (const f of findings) {
        const c = f.coordinate;
        if (!c || f.severity === 'info') continue;
        if (affects(f.changeType, c, used, enumsRead)) f.affectedConsumers.push(who(interactions[i].id, `uses ${c}`));
      }
    });
    const oldMsgs = new Set(oldErrors.map((e) => e.message));
    for (const e of newErrors) {
      const r = rule('CL340');
      const wasValid = !oldMsgs.has(e.message);
      findings.push({
        id: createHash('sha256').update(`CL340|${rel}|${e.message}`).digest('hex').slice(0, 12),
        rule: 'CL340',
        name: r.name,
        title: r.title,
        severity: wasValid ? 'breaking' : 'review',
        kind: 'consumer',
        operation: opAt(ops, interactions, e.locations?.[0]?.line),
        message: `${consumerName}: ${e.message}${wasValid ? '' : ' (also invalid against the old schema)'}`,
        consumerAt: { file: rel, line: e.locations?.[0]?.line },
        old: null,
        new: null,
        assumptions: [],
        migrations: [...r.migrations],
        affectedConsumers: [who(opAt(ops, interactions, e.locations?.[0]?.line), e.message)],
      });
    }
    report.consumers.push({ name: consumerName, version: null, owner: null, file: rel, interactions, findings: [], worst: 'none' });
  }
  findings.sort((x, y) => SEVERITY_RANK[/** @type {'info'} */ (y.severity)] - SEVERITY_RANK[/** @type {'info'} */ (x.severity)] || x.rule.localeCompare(y.rule));
  report.findings = findings;
  for (const c of report.consumers) {
    const hits = findings.filter((f) => f.affectedConsumers.some((/** @type {any} */ x) => x.consumer === c.name) && f.severity !== 'info');
    c.findings = hits.map((f) => f.id);
    const worst = hits.reduce((m, f) => Math.max(m, SEVERITY_RANK[/** @type {'info'} */ (f.severity)]), 0);
    c.worst = Object.entries(SEVERITY_RANK).find(([, v]) => v === worst)?.[0] ?? 'none';
  }
  report.summary = summarize(report);
  return report;
}

/** @param {string} p */
async function expandOps(p) {
  const { stat, readdir } = await import('node:fs/promises');
  const abs = path.resolve(p);
  const s = await stat(abs);
  if (!s.isDirectory()) return [abs];
  return (await readdir(abs)).filter((n) => /\.(graphql|gql)$/.test(n)).sort().map((n) => path.join(abs, n));
}

/**
 * Does a schema change reach an operation that uses these coordinates?
 * Additions inside an input type or argument list matter to every operation
 * that sends that type or calls that field, not only to ones that mention the
 * new member by name.
 * @param {string} changeType
 * @param {string} c
 * @param {Set<string>} used
 * @param {Set<string>} enumsRead
 */
export function affects(changeType, c, used, enumsRead) {
  const typeName = c.split(/[.(@]/)[0];
  const field = c.replace(/\(.*$/, '');
  switch (changeType) {
    case 'VALUE_ADDED_TO_ENUM':
      return enumsRead.has(typeName);
    case 'TYPE_ADDED_TO_UNION':
    case 'REQUIRED_INPUT_FIELD_ADDED':
    case 'INPUT_FIELD_DEFAULT_VALUE_CHANGE':
      return used.has(typeName);
    case 'REQUIRED_ARG_ADDED':
    case 'ARG_DEFAULT_VALUE_CHANGE':
      return used.has(field);
    default:
      return used.has(c);
  }
}

/** Name of the operation that contains a line. */
function opAt(/** @type {any[]} */ ops, /** @type {any[]} */ interactions, /** @type {number|undefined} */ line) {
  if (!line) return interactions[0]?.id;
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i].loc && ops[i].loc.startToken.line <= line) return interactions[i].id;
  return interactions[0]?.id;
}
