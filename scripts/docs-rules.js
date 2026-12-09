import { writeFileSync } from 'node:fs';
import { renderRulesMarkdown } from '../src/report/rules-doc.js';
writeFileSync(new URL('../docs/RULES.md', import.meta.url), renderRulesMarkdown());
console.log('docs/RULES.md updated');
