// Generates docs/RULES.md from the rule catalog.

import { RULES } from '../diff/rules.js';

export function renderRulesMarkdown() {
  const out = [];
  out.push('# Compatibility rules');
  out.push('');
  out.push('<!-- Generated from src/diff/rules.js by `npm run docs:rules`. Do not edit by hand; a test checks this file is current. -->');
  out.push('');
  out.push('Every finding ContractLab reports carries one of these rule ids. Severities are defaults; change them per project with `rules.severity` in `contractlab.yaml` or `--severity CL042=breaking`.');
  out.push('');
  out.push('## How direction is decided');
  out.push('');
  out.push('- **Request** (the consumer writes, the provider reads): the new contract must accept everything the old one accepted. Narrowing is breaking; widening is compatible.');
  out.push('- **Response** (the provider writes, the consumer reads): everything the new contract allows must already have been allowed by the old one. Widening is breaking or a warning; narrowing is compatible.');
  out.push('- The same schema change can therefore be compatible in one place and breaking in another. Adding an enum value to a schema used for a query parameter and for a response field produces `CL039` (info) for the parameter and `CL042` for the response.');
  out.push('- `readOnly` properties are ignored in requests and `writeOnly` properties are ignored in responses.');
  out.push('- OpenAPI 3.0 `nullable: true` and 3.1/3.2 `type: [..., "null"]` are treated as the same thing. In 3.0, `nullable` only counts when `type` is set in the same schema (OpenAPI 3.0.4, Schema Object).');
  out.push('- `allOf` is merged before comparison. `oneOf`/`anyOf` are compared variant by variant when the number of variants is unchanged, and flagged for review (`CL080`) otherwise.');
  out.push('');
  out.push('## Severity');
  out.push('');
  out.push('| Severity | Meaning |');
  out.push('|---|---|');
  out.push('| breaking | Existing, correctly written consumers can fail. |');
  out.push('| review | ContractLab cannot decide; a person must look. |');
  out.push('| warning | Some consumers can fail, depending on how they were written. |');
  out.push('| info | Compatible change, recorded for the changelog. |');
  out.push('');
  out.push('Consumer-aware escalation: `CL042` (new response enum value) becomes **breaking** when a consumer file asserts that field is `oneOf` a fixed list. `CL101` reports any consumer assertion that the old contract guaranteed and the new one does not.');
  out.push('');
  let group = '';
  for (const r of RULES) {
    if (r.group !== group) {
      group = r.group;
      out.push(`## ${group}`);
      out.push('');
    }
    out.push(`### ${r.id}`);
    out.push('');
    out.push(`**${r.title}** · \`${r.name}\` · default severity **${r.severity}** · direction: ${r.direction}`);
    out.push('');
    out.push(r.why);
    out.push('');
    if (r.migrations.length) {
      out.push('Migration options:');
      out.push('');
      for (const m of r.migrations) out.push(`- ${m}`);
      out.push('');
    }
    if (r.assumptions?.length) {
      out.push('Assumptions:');
      out.push('');
      for (const a of r.assumptions) out.push(`- ${a}`);
      out.push('');
    }
  }
  return out.join('\n');
}
