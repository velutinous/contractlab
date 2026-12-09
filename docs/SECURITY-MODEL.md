# Security model

ContractLab reads files you point it at and, during `contractlab run`, sends HTTP requests to two services you configure. This document covers what it trusts, what it does not trust, and the controls in place. Each control has a test under `test/`.

## Assets and threats

| Asset | Threat | Control |
|---|---|---|
| Production services | Generated or destructive requests sent to production by mistake | Targets must declare `environment`. `production` is refused without `--allow-production`; with it, only safe-method consumer requests are sent and generated cases are skipped (`test/unit/runtime.test.js`). |
| Data in test services | POST/PUT/PATCH/DELETE causing side effects | Non-safe methods are skipped unless **both** targets set `allowUnsafeMethods: true`, and never for production targets. `contractlab generate` shows every case without sending anything. |
| Credentials | Secrets in consumer files, reports, logs or URLs | Literal values in `Authorization`, `Cookie`, `X-API-Key` and similar headers are rejected when a consumer file is parsed; use `${env:NAME}`. Values are resolved only when a request is sent, and every resolved value is redacted from evidence, reports and errors. URLs with user:password are refused. Credential headers are never varied by generation. |
| The machine running ContractLab | Hostile contract files (path traversal, billion laughs, huge files, ReDoS) | `$ref`s may not leave the contract's folder; remote `$ref`s are never fetched; YAML alias expansion is capped (`maxAliasCount` 1000); files are capped at 20 MB and 200 per contract; schema `pattern`s are only run on bounded input lengths. |
| The machine running ContractLab | Misbehaving or hostile target services | Redirects are not followed (a redirect is reported, not chased); response bodies are capped (default 1 MiB, streamed); per-request timeout, total deadline, request budget and bounded concurrency; cancellation with Ctrl-C or AbortSignal. |
| People viewing reports | Script injection through contract text, response bodies or consumer names in the HTML report | All untrusted text is inserted with `textContent`, never as HTML; the embedded JSON escapes `<`, U+2028 and U+2029; a Content-Security-Policy allows only the report's own script and style by SHA-256 hash, no network, no forms, no base URL (`test/unit/store-report.test.js`). |
| CI | Script injection through action inputs | `action.yml` passes inputs through environment variables and quoted arrays, never by interpolating them into the script. |
| The store | Corruption from concurrent writes or tampering | Atomic writes, a lock file, content hashes verified on every read, immutable versions. |

## What is trusted

- The `environment` label on each target. ContractLab cannot tell whether `https://api.example.test` is really a test system. **Only configure services you control.**
- Your environment variables, which provide secrets.
- The Node.js runtime and the two dependencies (`yaml`, `graphql`), pinned to exact versions.

## What is not done

- No telemetry, no update checks, no network access other than the configured targets.
- No execution of code from contracts or consumer files. Assertions are data, and `matches` patterns are compiled with length limits.
- No credential storage. Secrets live only in the environment of the process.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md).
