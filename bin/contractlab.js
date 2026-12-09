#!/usr/bin/env node
import { main } from '../src/cli.js';

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  process.stderr.write(`contractlab needs Node.js 22 or newer (found ${process.versions.node}).\n`);
  process.exit(2);
}
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`contractlab: internal error: ${e?.stack ?? e}\nPlease report it: https://github.com/velutinous/contractlab/issues\n`);
    process.exitCode = 70;
  },
);
