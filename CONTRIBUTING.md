# Contributing

Thanks for helping. ContractLab is small on purpose. Changes that make verdicts more correct are the most valuable kind.

## Setup

```bash
git clone https://github.com/velutinous/contractlab && cd contractlab
npm ci
npm test            # unit + end-to-end, about 5 s
npm run typecheck   # JSDoc types via tsc --checkJs
npm run demo        # the full demo against two local services
```

Node.js 22 or newer. There is no build step for development; `npm run build` only produces release artifacts in `dist/`.

## Changing or adding a rule

1. Add or edit the rule in `src/diff/rules.js`: id, name, default severity, direction, why, migrations.
2. Implement it in `src/diff/compare.js` (or `src/consumers/impact.js`, `src/runtime/execute.js`).
3. Add a test in `test/unit/compare.test.js` with the smallest old and new contracts. Cover the request **and** response direction where both make sense.
4. Run `npm run docs:rules` to regenerate `docs/RULES.md`. A test fails if you forget.

A severity change needs a sentence in the PR on which real client code breaks (or does not).

## Ground rules

- Do not weaken a test to make a change pass. If a test encodes the wrong behaviour, say why in the PR and change it deliberately.
- No new runtime dependencies without a discussion in an issue first.
- Contract and consumer fixtures must not contain real credentials, real customer data or internal hostnames. Use `example.test` and `${env:NAME}`.
- Disruptive tests (timeouts, oversized bodies, redirects) run only against in-process servers on 127.0.0.1.

## Commit and PR

Small, focused PRs with a test. Describe the user-visible change; add a line to `CHANGELOG.md` under "Unreleased".
