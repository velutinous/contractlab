# Progress

## Current objective

Ship ContractLab 0.1.0-beta.1 as a public beta. This covers:

- the OpenAPI and JSON-over-HTTP compatibility workflow, complete and tested;
- GraphQL SDL as a second protocol;
- the CLI, HTML report viewer, GitHub Action, CI, docs and a demo;
- release artifacts with checksums;
- a static GitHub Pages demo.

## Completed

- **Research**: alternatives, developer complaints, specification sources and a name check. See [docs/RESEARCH.md](docs/RESEARCH.md).
- **Contract ingestion** for OpenAPI 3.0, 3.1 and 3.2:
  - multi-file `$ref` loading;
  - a map from every JSON pointer to its line;
  - validation;
  - limits that protect against hostile input.
- **Direction-aware comparison** with 64 OpenAPI rules and documented semantics. See [docs/RULES.md](docs/RULES.md), which is generated from the code and checked by a test.
- **Consumer files**:
  - linting with line numbers;
  - operation matching;
  - impact mapping;
  - CL100, CL101 and CL102;
  - CL042 escalated when a consumer asserts a fixed enum.
- **Runtime comparison** against two configured test services:
  - seeded boundary generation;
  - greedy minimisation;
  - grouped findings linked to the schema findings they confirm;
  - safety controls: a production guard, unsafe methods skipped, `${env:}` secrets with redaction, no redirects, body caps, timeouts, a deadline, a request budget and cancellation.
- **Reports**:
  - text, Markdown, JSON and SARIF;
  - a self-contained HTML viewer with a strict hash-based CSP.
- **Versioned store** for contracts, consumers and runs.
- **GraphQL SDL** comparison:
  - 25 rules;
  - per-operation consumer impact;
  - CL340 for operations that stop validating.
- **GitHub Action** (composite): job summary, SARIF, HTML report and outputs.
- **Demo** (`npm run demo`): an Orders API v1, v2 and v2-fixed, and a billing dashboard that really crashes on v2.
- **Static Pages demo** in `docs/`: a landing page and the three real reports.
- **Release build**: an npm tarball, a standalone bundle, the demo report and SHA256SUMS.
- **Community files**: CI workflow, issue templates, PR template, Dependabot, CONTRIBUTING, SECURITY, CHANGELOG, LICENSE (Apache-2.0), NOTICE and third-party notices.

## Important decisions

- Plain ESM JavaScript with JSDoc types, checked by `tsc --checkJs`, and two runtime dependencies (yaml, graphql). Reason: a small, auditable install.
- An own OpenAPI comparison engine rather than wrapping a spec-diff tool, because direction, consumer impact and keyword-level locations must be part of the comparison itself.
- CL042 (new response enum value) is a **warning** by default and **breaking** with consumer evidence. This avoids crying wolf on every enum addition.
- Generated cases take values from the **old** contract, so every case was valid before the change.
- Production targets are refused by default. With `--allow-production`, only safe-method consumer requests are sent.
- GraphQL classification is delegated to graphql-js `findSchemaChanges`, the reference implementation.
- The viewer (`src/report/viewer.js`) is excluded from the type check (`// @ts-nocheck`) because it is browser code serialised into the report. `scripts/screenshots.mjs` checks it in Chromium for page errors and CSP violations.
- Licence: Apache-2.0.
- Pages hosts only static demo reports, labelled as such. It is not a backend. The Pages site and the README screenshots are built by `.github/workflows/pages.yml` from a real demo run, so they are not committed (this also keeps the browser upload small).
- Release files are built and attached by `.github/workflows/release.yml` when a release is published. It runs the full tests, the type check and the demo, then smoke-tests the tarball and the bundle before uploading. The release itself is created in Chrome.

## Test results (2026-12-07, Linux, Node 22.23)

- `npm test`: 117 tests, 117 pass. Covers unit tests for comparison, validation, consumers, generation, runtime safety, store, reports and GraphQL, plus end-to-end CLI and demo tests on ephemeral ports.
- `npm run typecheck`: 0 errors.
- `npm run demo`: v2 gives exit 1 (incompatible, 2 observed regressions); v2-fixed gives exit 0 (compatible, 0 regressions in 12 cases).
- `scripts/screenshots.mjs`: 7 screenshots, with no page errors or CSP violations.
- Action script run locally with simulated GitHub env files: compatible gives exit 0, GraphQL breaking gives exit 1, and outputs are set.

## Remaining blockers / not done

- Windows and macOS are untested (CI runs Linux on Node 22 and 24).
- Not on the npm registry. Install from the GitHub release.
- See the README for limitations.

## Next concrete action

Publish through Chrome:

1. Create velutinous/contractlab.
2. Upload the source tree.
3. Confirm CI is green.
4. Set the Pages source to GitHub Actions.
5. Create the v0.1.0-beta.1 pre-release; the release workflow attaches the files and SHA256SUMS.
