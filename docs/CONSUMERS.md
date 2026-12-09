# Consumer files

A consumer file describes what one client of your API sends and what it relies on in the responses. It is written by, or with, the team that owns the client. ContractLab uses it in three ways:

1. **Impact**: which findings touch an interaction (`affectedConsumers` on each finding).
2. **Guarantees**: whether each assertion is still guaranteed by the new contract (`CL101`), and whether the request is still valid (`CL100`).
3. **Runs**: the request is sent to the baseline and candidate services, plus generated variations, and the assertions are checked against both responses.

## Format

```yaml
consumer: billing-dashboard       # required, unique name
version: 3.2.0                    # optional, the client's version
owner: finance-tools              # optional, shown in reports
interactions:
  - id: list-orders               # required, unique within the file
    description: Revenue table    # optional
    request:
      method: GET                 # GET HEAD OPTIONS POST PUT PATCH DELETE QUERY TRACE
      path: /orders               # concrete path, as the client calls it; matched to the contract's templates
      query: { limit: 50, tag: [a, b] }
      headers:
        Authorization: 'Bearer ${env:ORDERS_TOKEN}'   # credentials only by environment reference
        X-Request-Source: dashboard
      contentType: application/json   # for requests with a body
      body: { total: 1200, currency: GBP }
    expect:
      status: 200
      contentType: application/json
      headers:
        x-request-id: { exists: true }
      body:
        - { path: '$.items', type: array, minItems: 0 }
        - { path: '$.items[*].status', oneOf: [pending, paid, refunded, cancelled] }
        - { path: '$.items[*].total.amount', type: integer, gte: 0 }
        - { path: '$.next', exists: false }
        - { path: '$.items[0].id', matches: '^ord_' }
    generate:                     # optional; true is shorthand for "vary everything"
      vary: [query.limit, query.status, body.currency]
      max: 8
```

Validate files with `contractlab consumers lint <path>`. Errors carry the file and line.

### Paths

Assertion paths use a small JSONPath subset:

- `$` is the root.
- `.name` or `['name']` selects a property.
- `[0]` selects an array index.
- `[*]` selects every element.

With `[*]`, the assertion must hold for every element. `exists: true` additionally requires the property on every element.

### Checks

| Key | Meaning |
|---|---|
| `exists` | `true`: the path is present. `false`: it is absent. |
| `type` | `string`, `number`, `integer`, `boolean`, `object`, `array` or `null` |
| `notNull` | Present and not `null` |
| `equals` | Deep equality with the given value |
| `oneOf` | Value is one of the listed values (this is how you say "my client switches over exactly these") |
| `matches` | String matches the regular expression (max 500 characters; only checked on strings up to 10,000 characters) |
| `minItems` / `maxItems` | Array length bounds |
| `gte` / `lte` | Number bounds |

`exists`, `type`, `notNull` and `oneOf` are *structural*. They are checked against the contracts statically, and against generated cases at runtime. `equals`, `matches` and the bounds depend on data, so they are only checked for the consumer's own recorded request, not for generated variations.

## How interactions are matched to operations

The method and concrete path are matched against the old contract's path templates. The most literal template wins: `/orders/summary` beats `/orders/{id}`. A server base path such as `/v1` in `servers[0].url` is removed first. An interaction that matches nothing is reported as `CL102` (review).

## Generation

Generation varies the inputs listed in `vary`. These can be query parameters (`query.limit`), headers (`header.x-region`) or top-level body properties (`body.currency`). Values come from the **old** contract, so every case was valid before the change:

- every enum value (up to 12);
- integer and number minimum and maximum, including exclusive bounds;
- string `minLength`/`maxLength` and a short non-ASCII string (or a format-shaped value for `date`, `date-time`, `uuid` and `email`; strings with a `pattern` are not generated);
- `true` and `false`;
- `null` where nullable;
- *omitted* for optional inputs.

Credential headers are never varied. `readOnly` properties are never sent.

Cases are chosen one factor at a time first, then as seeded random pairs, up to `max` per interaction and `generate.maxCases` overall. The seed comes from the config, or from `--seed`, and is printed in every report. Each interaction uses `seed XOR hash(consumer/interaction)`, so the same seed always produces the same cases, and adding an interaction does not change the cases of others. Use `contractlab generate` to list them without sending anything.

## Minimisation

When a generated case shows a regression, ContractLab removes one variation at a time and keeps each removal that still reproduces the regression. It stops when no single removal reproduces it, or after `limits.maxShrinkRequests` request pairs (default 24). The minimised variations are shown with the evidence. This is greedy, not a full delta-debugging search.

## Secrets

Headers named `Authorization`, `Proxy-Authorization`, `Cookie` or `X-API-Key` must be `${env:NAME}`, `Bearer ${env:NAME}` or `Basic ${env:NAME}`. A literal value fails parsing. Other headers and targets' `headers` may also use `${env:NAME}`.

Values are read from the environment only when a request is built. They are redacted from every report and error message. If a variable is unset, that request is not sent and is reported as `CL203` (request could not be completed); an empty header is never sent.
