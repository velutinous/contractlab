# Research: alternatives, complaints and where ContractLab fits

Done on 2026-12-07 before building. Pages were read on that date unless a retrieval date is given. Vendor-written sources are marked as such.

## Existing tools

### Optic (opticdev/optic)
- What it did: "OpenAPI linting, diffing and testing". It caught breaking changes, generated OpenAPI from captured traffic, and checked that specs matched behaviour.
- Status: **archived on 12 January 2026** and now read-only. Its README says "Optic Labs is now part of Atlassian". The repository gives no formal sunset notice.
- Source: https://github.com/opticdev/optic (stored copy retrieved 2026-12-05).
- A migration guide confirms the archive date and says traffic capture has "no direct open-source replacement". Its author is a co-founder of a competing product (SpecShield): https://dev.to/deepaksatyam/optic-is-dead-a-2026-migration-guide-for-openapi-breaking-changes-4go2

### oasdiff (oasdiff/oasdiff, formerly Tufin/oasdiff)
- What it does: a "Command-line tool to compare and detect breaking changes in OpenAPI specs".
  - Commands include breaking, changelog and diff.
  - Supports OpenAPI 3.1 and 3.2. Licence Apache-2.0.
  - Also offers a GitHub Action and a hosted PR review service.
- Scope: it compares two spec documents, from files, URLs or git revisions. It does not send requests to services and has no notion of consumers.
- Sources:
  - https://github.com/oasdiff/oasdiff (stored copy retrieved 2026-11-08)
  - Discussions on how breaking and info levels are presented: https://github.com/Tufin/oasdiff/discussions/45 and https://github.com/Tufin/oasdiff/discussions/541

### Pact and PactFlow bi-directional contract testing (BDCT)
- Pact is consumer-driven: consumer tests written in Pact's DSL produce pact files, and the provider verifies them by replaying them against itself.
- BDCT is different. It "statically compares the contracts down to the field level": a consumer contract (Pact or WireMock) against the provider's OpenAPI.
  - "The consumer contract is never replayed against the provider code base."
  - It is "a feature exclusive to PactFlow", not available in Pact OSS.
  - PactFlow's own comparison table rates BDCT's guarantees as weaker than consumer-driven testing.
- Source: https://docs.pactflow.io/docs/bi-directional-contract-testing (stored copy, date unknown)
- Background from a vendor comparison: https://www.speakeasy.com/blog/pact-vs-openapi

### GraphQL
- graphql-js includes `findSchemaChanges`. It classifies schema changes as breaking, dangerous or safe, so ContractLab reuses it instead of re-implementing GraphQL's rules.

## Developer complaints that shaped the design

From "Pact is great, it's also why most teams don't do contract testing". The author runs a competing product, so treat the framing with care, but the costs listed match PactFlow's own documentation:
https://dev.to/deepaksatyam/pact-is-great-its-also-why-most-teams-dont-do-contract-testing-5c14

1. **Every consumer team must adopt a DSL.** That means rewriting integration tests as Pact interactions, learning matchers, and setting up mock servers and publishing.
   ContractLab response: consumer files are plain YAML with JSONPath-style assertions, and need no SDK or test-framework changes.
2. **A broker is required**, either self-hosted or a PactFlow subscription.
   ContractLab response: no server. Contracts, consumers and runs live in a local, content-addressed store or in the repository.
3. **Existing artefacts such as OpenAPI files are not reused.**
   ContractLab response: OpenAPI is the primary input, and consumer files reference operations in it.
4. **Provider verification needs the service and its dependencies in CI.**
   ContractLab response: static analysis works on its own. Runtime comparison is optional and targets two services you already run for testing.
5. **Value only arrives with high coverage.**
   ContractLab response: the spec diff is useful with zero consumer files. Each consumer file added sharpens the verdict, for example by escalating CL042 to breaking for that consumer.

Spec-diff tools have the opposite problem. They report "an enum value was added to a response" as a warning for everyone, because they cannot know who switches exhaustively over it. The demo in this repository is built around exactly that case.

## Specification sources used for the rules

- OpenAPI 3.2.0: https://github.com/OAI/OpenAPI-Specification/blob/main/versions/3.2.0.md. Covers the `query` method, `additionalOperations`, `in: querystring` and `oauth2MetadataUrl`. Accept, Content-Type and Authorization header parameters are ignored.
- Upgrading 3.1 to 3.2: https://learn.openapis.org/upgrading/v3.1-to-v3.2.html
- Upgrading 3.0 to 3.1: https://learn.openapis.org/upgrading/v3.0-to-v3.1.html. Covers `nullable` versus `type: [.., "null"]` and the numeric `exclusiveMinimum`/`exclusiveMaximum`.
- OpenAPI 3.0.4, Schema Object: `nullable` only has effect when `type` is set in the same Schema Object.
- Security: https://learn.openapis.org/specification/security.html
- JSON Schema 2020-12: https://json-schema.org/draft/2020-12/schema
- SARIF 2.1.0: https://json.schemastore.org/sarif-2.1.0.json

## Specific advantage

ContractLab combines three kinds of evidence for each change:

1. A direction-aware spec diff that links to exact lines.
2. Consumer impact from lightweight YAML files, with no broker or DSL.
3. Differential execution: the same requests and generated boundary cases are sent to the old and new **test** services, and the results are compared.

None of the tools above does all three. Optic came closest on runtime and is archived. oasdiff is spec-only. BDCT compares statically and needs PactFlow.

## Name check (2026-12-07)

- npm: `contractlab` and `contract-lab` were both unregistered (404 from the registry).
- PyPI: no `contractlab` distribution.
- GitHub has several small repositories with the name, none of them an API compatibility tool with users. Examples: a dapp tutorial, a contract-drafting workspace, an MCP behaviour-contract runner with 1 star, and a local API stub tool.
- ContractLab is also a generic phrase used for legal contract-management software. That market is unrelated, and the README tagline makes the API meaning clear.
- Decision: keep the name.
