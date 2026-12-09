# Architecture

ContractLab is a Node.js (22+) command-line tool and library written in plain ES modules, with JSDoc types checked by `tsc --checkJs`. It has two runtime dependencies: `yaml`, which parses YAML and records the line of every key, and `graphql`, used for GraphQL SDL only. There is no server, no database and no network access, except the requests a `run` sends to the two targets you configure.

```
             contract files                 consumer YAML               two test services
                  │                              │                              ▲
     ┌────────────▼───────────┐       ┌──────────▼─────────┐      ┌─────────────┴──────────┐
     │ openapi/load.js        │       │ consumers/         │      │ runtime/generate.js    │
     │  parse, $ref crawl,    │       │  consumer.js parse │      │  seeded boundary cases │
     │  pointer → line map    │       │  + lint            │      │ runtime/execute.js     │
     │ openapi/validate.js    │       │                    │      │  safety, send, compare │
     │ openapi/model.js       │       │                    │      │  minimise              │
     │  operations, params    │       │                    │      │ runtime/http.js        │
     │ openapi/schema.js      │       │                    │      │  fetch, caps, secrets  │
     │  normalised views      │       │                    │      └─────────────┬──────────┘
     └────────────┬───────────┘       └──────────┬─────────┘                    │
                  │                              │                              │
         ┌────────▼────────┐          ┌──────────▼─────────┐                    │
         │ diff/compare.js │─────────▶│ consumers/impact.js│                    │
         │ diff/rules.js   │ findings │  affected, CL100-2 │                    │
         └────────┬────────┘          └──────────┬─────────┘                    │
                  └───────────────┬──────────────┴──────────────────────────────┘
                          ┌───────▼────────┐        ┌──────────────────────────┐
                          │ analyze.js     │───────▶│ report/: text, markdown, │
                          │ one report obj │        │ json, sarif, html+viewer │
                          └───────┬────────┘        └──────────────────────────┘
                                  │
                          store/store.js (versions, consumers, runs)
```

## Stages

1. **Load** (`src/openapi/load.js`)
   - Reads the entry file, parses YAML or JSON with duplicate keys rejected, and follows relative `$ref`s eagerly.
   - Every file becomes a `SourceFile` with a map from JSON pointer to line and column. That map is how every finding links to an exact location.
   - Remote references, and references that leave the contract's folder, are reported and never followed.
2. **Validate** (`src/openapi/validate.js`)
   - Structural checks that matter for comparison: version, paths, parameters, security references, schema types, `required`, enums, patterns and impossible bounds.
   - An invalid contract stops the verdict (`invalid`, exit 2). Comparing it would give confident nonsense.
3. **Model** (`src/openapi/model.js`)
   - Operations are keyed by method and path template with parameter names erased: `GET /orders/{}`.
   - Path parameters are keyed by position. A rename (`{id}` to `{orderId}`) is therefore `CL004` (info), not a removal plus an addition.
   - Header parameter names are case-insensitive.
   - OpenAPI 3.2 `query` and `additionalOperations` are included.
4. **Schema views** (`src/openapi/schema.js`)
   - Each schema is normalised into one shape. OpenAPI 3.0 `nullable` and 3.1 `type` arrays are unified, 3.0 boolean `exclusiveMinimum` is converted, and `allOf` is merged.
   - The view records anything it could not interpret, so the comparison can report it for review instead of silently ignoring it.
5. **Compare** (`src/diff/compare.js`)
   - Walks operations, parameters, bodies, responses, headers, content types and security, keeping track of direction.
   - **Request** positions use "the new contract must accept a superset". **Response** positions use "the new contract must produce a subset". `readOnly` and `writeOnly` are honoured.
   - Each finding carries the rule, severity, `before`/`after`, the old and new locations (pointing at the specific keyword where possible), migration options and assumptions.
6. **Consumers** (`src/consumers/`)
   - Consumer files are parsed strictly, with line numbers. Each interaction is matched to an operation in the old contract.
   - `impact.js` then:
     - marks the findings an interaction touches;
     - escalates `CL042` when a consumer asserts `oneOf` on that field;
     - reports `CL101` when an assertion the old contract guaranteed is not guaranteed by the new one;
     - reports `CL100` when a consumer's request is invalid against the new contract.
7. **Generate** (`src/runtime/generate.js`)
   - Takes the consumer's request as the base case and varies the inputs listed in `generate.vary`. Values are drawn from the **old** contract's boundaries (enum values, min/max, length limits, omitted optional inputs), so every case was valid before the change.
   - Strategy: one factor at a time, then seeded random pairs. The seed is `seed XOR hash(interaction)`, so adding an interaction does not reshuffle the others.
8. **Execute** (`src/runtime/execute.js`, `src/runtime/http.js`)
   - Checks target safety first (see SECURITY-MODEL.md).
   - Sends each case to the baseline and the candidate with bounded concurrency, timeouts, a total deadline and a request budget, and evaluates the consumer's assertions against both responses.
   - Classifies each result:
     - **regression** (`CL200`): passes on baseline, fails on candidate;
     - status change (`CL205`);
     - shape change (`CL202`);
     - response not matching its own contract (`CL201`);
     - pre-existing failure (`CL204`);
     - request failed (`CL203`).
   - Failing generated cases are minimised greedily by dropping one variation at a time while the regression still reproduces.
   - Results are grouped so that five variants of the same failure appear as one finding with variants listed.
9. **Analyse** (`src/analyze.js`)
   - Assembles one versioned report object (`reportVersion: 1`): contracts with hashes, summary and verdict, findings, consumers, interactions, runtime evidence, and optionally the contract sources.
   - Runtime findings are linked to the schema findings they confirm (`confirms` / `observed`).
10. **Report** (`src/report/`)
    - Every format renders the same object.
    - The HTML report is a single file. It embeds the JSON, CSS and a small viewer, and has a Content-Security-Policy that allows only that script and style, by hash.

## GraphQL

`src/graphql/compare.js` runs the same pipeline shape on SDL.

- graphql-js `findSchemaChanges` classifies changes. Its breaking and dangerous categories already encode GraphQL's direction rules: output non-null to nullable is breaking, while input nullable to non-null is breaking.
- ContractLab maps each change type to a rule (`CL300` to `CL330`) and finds the SDL line of each schema coordinate.
- It validates consumer operation documents against both schemas (`CL340`) and computes which operation uses which coordinate, per operation.

## Store

`src/store/store.js` keeps contract versions, consumer files and run reports under `.contractlab/`.

- Blobs are stored by SHA-256 and verified on read.
- Manifests are written atomically (temp file plus rename) under a lock file.
- Versions are immutable: adding an existing version with different content is refused unless `--force` is given.
- `store:name@latest|previous|<version>` references resolve through the manifest.

## Decisions

| Decision | Why |
|---|---|
| Plain JavaScript + JSDoc, two dependencies | Small install, easy to audit, runs anywhere Node 22 runs; the HTML viewer can be serialised from the same source. |
| Own OpenAPI comparison instead of wrapping a spec-diff library | Direction, consumer impact and exact keyword locations have to be part of the comparison itself, not post-processing of another tool's messages. |
| Reuse graphql-js for GraphQL classification | It is the reference implementation; re-implementing GraphQL's rules would add risk without benefit. |
| Generated values come from the old contract | A case that was invalid before cannot show a regression; differences between baseline and candidate must be attributable to the change. |
| `CL042` (new response enum value) is a warning by default and breaking only with evidence | Many clients tolerate unknown values; flagging every enum addition as breaking trains people to ignore the tool. A consumer's `oneOf` assertion is evidence. |
| Runtime findings never replace schema findings | Schema findings are about what the contract allows; runtime findings are about what the services did. The report keeps them separate and links them. |
| Apache-2.0 | Permissive with an explicit patent grant, common for developer tooling. |
