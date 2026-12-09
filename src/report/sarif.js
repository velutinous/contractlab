// SARIF 2.1.0 so findings show up as code-scanning annotations on the exact
// contract lines in a pull request.

import { RULES } from '../diff/rules.js';

const LEVEL = { breaking: 'error', review: 'warning', warning: 'warning', info: 'note' };

/** @param {any} report */
export function renderSarif(report) {
  const results = [];
  for (const f of report.findings) {
    const loc = f.new ?? f.old;
    /** @type {any} */
    const result = {
      ruleId: f.rule,
      level: /** @type {any} */ (LEVEL)[f.severity],
      message: { text: `${f.operation ? f.operation + ': ' : ''}${f.message}` },
      partialFingerprints: { 'contractlab/v1': f.id },
      properties: { severity: f.severity, kind: f.kind, consumers: [...new Set((f.affectedConsumers ?? []).map((/** @type {any} */ a) => a.consumer))] },
    };
    if (loc?.uri) {
      result.locations = [{ physicalLocation: { artifactLocation: { uri: loc.uri.split('\\').join('/') }, region: loc.line ? { startLine: loc.line, startColumn: loc.col ?? 1 } : undefined } }];
    } else if (f.consumerAt?.file) {
      result.locations = [{ physicalLocation: { artifactLocation: { uri: f.consumerAt.file.split('\\').join('/') }, region: f.consumerAt.line ? { startLine: f.consumerAt.line } : undefined } }];
    }
    results.push(result);
  }
  return JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'ContractLab',
              version: report.tool.version,
              informationUri: 'https://github.com/velutinous/contractlab',
              rules: RULES.map((r) => ({
                id: r.id,
                name: r.name,
                shortDescription: { text: r.title },
                fullDescription: { text: r.why },
                help: { text: [r.why, ...r.migrations.map((m) => `- ${m}`)].join('\n') },
                helpUri: `https://github.com/velutinous/contractlab/blob/main/docs/RULES.md#${r.id.toLowerCase()}`,
                defaultConfiguration: { level: /** @type {any} */ (LEVEL)[r.severity] },
              })),
            },
          },
          results,
        },
      ],
    },
    null,
    2,
  );
}
