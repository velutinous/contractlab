# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-beta.1] - 2026-12-07

First public beta.

### Added

- OpenAPI 3.0, 3.1 and 3.2 loading:
  - multi-file contracts with relative `$ref`s, a line map for every JSON pointer, and validation;
  - safety limits for hostile files.
- Direction-aware comparison with 64 OpenAPI rules covering:
  - operations, parameters, request and response bodies, field types, enums, nullability, constraints, status codes, response headers, content types and authentication;
  - cases that need human review.
- Consumer files (YAML):
  - impact mapping on every finding;
  - `CL100` for requests that are invalid against the new contract;
  - `CL101` for assertions the new contract no longer guarantees;
  - `CL102` for interactions that match no operation;
  - `CL042` escalated to breaking when a consumer asserts a fixed enum.
- `contractlab run`, which sends requests to a baseline and a candidate test service:
  - seeded boundary-case generation;
  - greedy minimisation of failing cases;
  - regression, status, shape and conformance findings, grouped across variants and linked to the schema findings they confirm;
  - safety controls: a production guard, unsafe methods skipped by default, `${env:}` secrets with redaction, no redirects, body caps, timeouts, a deadline, a request budget, and cancellation.
- Reports:
  - text, Markdown, JSON (report format v1) and SARIF 2.1.0;
  - a self-contained HTML viewer with findings, a side-by-side contract diff linked to findings, consumers, runtime evidence, and assumptions.
- A versioned, content-addressed contract store with `store:name@latest|previous|<version>` references.
- GraphQL SDL comparison through graphql-js:
  - 25 rules, CL300 to CL340;
  - per-operation consumer impact;
  - operations that stop validating.
- A GitHub Action that produces a job summary, SARIF, an HTML report, and `verdict` and `exit-code` outputs.
- A demo: an Orders API and a billing dashboard, where an enum addition breaks the dashboard, plus the compatible fix.
