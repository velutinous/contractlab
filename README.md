# ContractLab

**Find out which API changes break which consumers before you ship them.**

ContractLab compares an existing API contract with a proposed one, judges every change in the direction it travels (what clients *send* versus what they *read*), maps each finding to the consumers that depend on it, and can replay those consumers' requests against two running test services to show the break actually happening.

OpenAPI 3.0, 3.1 and 3.2 with JSON over HTTP are the main target. GraphQL SDL is supported as a second protocol.

**Live demo (static, no backend): https://velutinous.github.io/contractlab/**: the real HTML reports from the demo run, ready to click through.

> **Status: beta (0.1.0-beta.1).** The OpenAPI workflow is complete and tested end to end; see [Limitations](#limitations) for what it does not do yet.

![ContractLab HTML report: an enum change in Orders API 1.5.0 is breaking for the billing dashboard, confirmed by a runtime regression](https://velutinous.github.io/contractlab/images/report-findings.png)

## Why another tool

| | Static spec diff (oasdiff and similar) | Pact / PactFlow | **ContractLab** |
|---|---|---|---|
| Compares two OpenAPI files | yes | bi-directional mode only | yes, direction-aware, with exact line links |
| Knows which consumers are affected | no | yes, via Pact files and a broker | yes, from plain YAML files in your repo |
| Runs real requests | no | consumer tests against mocks; provider verification | old service vs new service, same requests, diffed |
| Needs a broker or SDK in each consumer | no | yes | no |

The specific gap ContractLab fills: a **"may break" warning from a spec diff becomes "breaks the billing dashboard, here is the failing request"**, without asking consumer teams to adopt a contract-testing framework. A consumer file is a few lines of YAML describing the requests a client makes and what it relies on in the response. See [docs/RESEARCH.md](docs/RESEARCH.md) for the comparison and sources.

## The demo in one minute

The sample Orders API adds one value, `partially_refunded`, to an order-status enum. It looks additive. The billing dashboard that consumes it uses an exhaustive `switch` over the statuses it was promised, and crashes.

```bash
git clone https://github.com/velutinous/contractlab && cd contractlab
npm ci
npm run demo
```

![Terminal output of npm run demo](https://velutinous.github.io/contractlab/images/terminal-demo.png)

What the demo does, all on 127.0.0.1 with free ports:

1. Starts the Orders API twice: v1 (baseline) and v2 (candidate).
2. Runs the real dashboard client against v2: `Error: Unknown order status "partially_refunded"`.
3. Runs `contractlab run`, which reports three independent kinds of evidence:
   - **Schema** (`CL042`): response field `status` may now be `partially_refunded`. A warning by default, escalated to breaking because a consumer asserts the field is one of a fixed list.
   - **Consumer** (`CL101`): the dashboard's assertion was guaranteed by the old contract and is not by the new one.
   - **Observed** (`CL200`): the same request passes against v1 and fails against v2, including generated variants (`limit=100`, `status` omitted), all from seed `20261207`.
4. Repeats with the compatible fix in `orders-v2-fixed.yaml`: keep the enum, add an optional `refund: { state, amount }` object. Verdict **compatible**, exit code 0, and the dashboard works.

The same enum change shows up as `CL039` (info) for the `status` *query parameter*, because a request accepting more values is compatible. Direction matters.

| Contract diff with finding markers | Runtime evidence |
|---|---|
| ![Side-by-side contract diff with the changed enum line highlighted](https://velutinous.github.io/contractlab/images/report-diff.png) | ![Runtime evidence: request, both responses, failing assertion](https://velutinous.github.io/contractlab/images/report-runtime.png) |

Screenshots and the live demo are regenerated from a real demo run by the [Pages workflow](.github/workflows/pages.yml) on every push to `main`. The HTML report from the demo is also attached to each release as `contractlab-demo-report-<version>.html`. It is one self-contained file with no network requests.

## Install

Requires Node.js 22 or newer.

```bash
# from a release (no registry needed)
npm install -g https://github.com/velutinous/contractlab/releases/download/v0.1.0-beta.1/contractlab-0.1.0-beta.1.tgz

# or the standalone single file (dependencies bundled)
curl -LO https://github.com/velutinous/contractlab/releases/download/v0.1.0-beta.1/contractlab-0.1.0-beta.1.mjs
node contractlab-0.1.0-beta.1.mjs --version
```

Verify downloads against `SHA256SUMS` on the release page (`sha256sum -c SHA256SUMS --ignore-missing`). ContractLab is not published to the npm registry yet.

## Usage

### Compare two contracts

```bash
contractlab diff api-v1.yaml api-v2.yaml
contractlab diff api-v1.yaml api-v2.yaml --consumers consumers/ --report html:report.html
```

Contracts can be split across files: relative `$ref`s inside the contract's folder are followed; remote references are never fetched.

### Describe a consumer

```yaml
# consumers/billing-dashboard.yaml
consumer: billing-dashboard
owner: finance-tools
interactions:
  - id: list-orders
    request:
      method: GET
      path: /orders
      query: { limit: 50 }
      headers: { Authorization: 'Bearer ${env:ORDERS_TOKEN}' }   # never a literal secret
    expect:
      status: 200
      body:
        - { path: '$.items[*].status', oneOf: [pending, paid, refunded, cancelled] }
        - { path: '$.items[*].total.amount', type: integer }
    generate:
      vary: [query.limit, query.status]   # boundary values from the contract
      max: 8
```

Assertions: `exists`, `type`, `equals`, `oneOf`, `notNull`, `matches`, `minItems`, `maxItems`, `gte`, `lte`. Full format: [docs/CONSUMERS.md](docs/CONSUMERS.md). Check files with `contractlab consumers lint consumers/`.

### Run against two test services

```yaml
# contractlab.yaml
contracts: { old: api-v1.yaml, new: api-v2.yaml }
consumers: [consumers/]
targets:
  baseline:  { url: 'http://localhost:8080', environment: local }
  candidate: { url: 'http://localhost:8081', environment: local }
generate: { enabled: true, seed: 42, maxCasesPerInteraction: 8 }
limits: { timeoutMs: 5000, totalTimeoutMs: 60000, maxRequests: 200, concurrency: 4 }
failOn: breaking
```

```bash
contractlab run --report html:report.html
contractlab generate --contract api-v2.yaml --consumers consumers/   # see what would be sent, send nothing
```

Safety defaults: every target must declare its environment; targets marked `production` are refused unless you pass `--allow-production`, and even then only safe-method consumer requests are sent (no generated cases). Non-safe methods (POST, PUT, PATCH, DELETE) are skipped unless both targets set `allowUnsafeMethods: true`. Redirects are not followed, bodies are capped, every request has a timeout, and the run has a total deadline and a request budget. Ctrl-C stops sending and writes a partial report. Details: [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

### GraphQL

```bash
contractlab graphql schema-v1.graphql schema-v2.graphql --operations operations/
```

Schema changes are classified by graphql-js; ContractLab adds SDL line links, per-operation impact and `CL340` for operations that stop validating.

![GraphQL report](https://velutinous.github.io/contractlab/images/report-graphql.png)

### Keep versions

```bash
contractlab store add api.yaml --name orders --contract-version 1.4.0
contractlab diff store:orders@previous store:orders@latest
```

The store (`.contractlab/`) is content-addressed, append-only and safe against concurrent writers.

### Output formats and exit codes

`--format text|json|markdown|html|sarif`, plus any number of `--report format:file`. SARIF 2.1.0 works with GitHub code scanning.

| Exit | Meaning |
|---|---|
| 0 | No finding at or above `--fail-on` (default `breaking`) |
| 1 | At least one finding at or above `--fail-on` |
| 2 | Invalid contract or usage error |
| 3 | Configuration or safety refusal (for example a production target) |
| 130 | Cancelled |

## GitHub Actions

```yaml
- uses: actions/checkout@v5
  with: { fetch-depth: 0 }
- run: git show origin/main:openapi.yaml > /tmp/openapi-main.yaml
- uses: velutinous/contractlab@v0.1.0-beta.1
  id: contractlab
  with:
    old: /tmp/openapi-main.yaml
    new: openapi.yaml
    consumers: consumers/
- uses: github/codeql-action/upload-sarif@v4
  if: always()
  with: { sarif_file: contractlab.sarif }
```

The action writes a Markdown summary to the job summary, a SARIF file and a self-contained HTML report, and sets `verdict` and `exit-code` outputs. Inputs: `command` (`diff`, `run`, `graphql`), `old`, `new`, `consumers`, `config`, `fail-on`, `sarif`, `html`, `args`. See [action.yml](action.yml).

## Rules

89 rules with documented semantics: [docs/RULES.md](docs/RULES.md) (generated from the code; CI fails if it drifts). Override per project with `rules.severity` / `rules.ignore` in the config or `--severity CL042=breaking`.

How direction is decided, in short:

- **Requests** (consumer writes): the new contract must accept everything the old one accepted.
- **Responses** (consumer reads): everything the new contract can return must have been allowed before.
- `readOnly` is ignored in requests and `writeOnly` in responses. OpenAPI 3.0 `nullable` and 3.1 `type: [.., "null"]` are treated as the same thing.
- What ContractLab cannot decide (changed `oneOf` variant counts, `not`, unresolved references, unsupported keywords) is reported as **needs review** with the assumption spelled out, never silently passed.

## Limitations

Honest list for this beta:

- **Environment labels are declared, not detected.** ContractLab trusts `environment: test`; it cannot tell that a URL is really production. Point it only at services you control.
- OpenAPI: remote `$ref`s are not fetched; external `$ref`s must stay inside the contract's folder. `oneOf`/`anyOf` with a changed number of variants, `not`, `if/then/else`, `patternProperties` and `dependentSchemas` are reported for review rather than compared. XML, form and multipart bodies are compared at the schema level only; runtime checks parse JSON bodies.
- Consumer files describe requests and assertions; they do not record full traffic. Coverage is as good as the interactions you write.
- Minimisation is greedy (one input at a time) and bounded by `limits.maxShrinkRequests`.
- GraphQL: SDL files and operation documents only. No introspection from a live endpoint, no runtime execution, no federation directives.
- No Windows CI yet (Linux on Node 22 and 24 is tested in CI; macOS and Windows are untested).
- Not on the npm registry yet; install from the release.

## Roadmap

Focused on making the existing workflow more useful, not on new protocols:

1. Pull consumer files from other repositories in CI (with pinning and checksums).
2. Record-mode: turn a captured HAR into a consumer file draft.
3. Per-variant comparison for `oneOf` with discriminators.
4. Windows and macOS in CI; npm registry publication.
5. Runtime execution for GraphQL operations against two test endpoints.

## Documentation

- [docs/RULES.md](docs/RULES.md): every rule, its direction, default severity and migration options
- [docs/CONSUMERS.md](docs/CONSUMERS.md): consumer file format, generation, seeds and minimisation
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit together
- [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md): threat model and safety controls
- [docs/RESEARCH.md](docs/RESEARCH.md): alternatives, developer complaints and sources
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md), [PROGRESS.md](PROGRESS.md)

## Licence

Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
