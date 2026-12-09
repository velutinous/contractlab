// Public programmatic API. Everything else under src/ is internal.
export { analyze, exitCodeFor, summarize, REPORT_VERSION } from './analyze.js';
export { loadContract, loadContractFromFiles } from './openapi/load.js';
export { validateContract } from './openapi/validate.js';
export { compareContracts } from './diff/compare.js';
export { RULES, SEVERITIES } from './diff/rules.js';
export { parseConsumer, loadConsumerFile } from './consumers/consumer.js';
export { generateCases } from './runtime/generate.js';
export { executeRun, checkTargets } from './runtime/execute.js';
export { Store } from './store/store.js';
export { renderText } from './report/text.js';
export { renderMarkdown } from './report/markdown.js';
export { renderSarif } from './report/sarif.js';
export { renderHtml } from './report/html.js';
export { VERSION } from './version.js';
