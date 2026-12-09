# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x beta | Yes |

## Reporting a vulnerability

Please report privately through GitHub's **Report a vulnerability** button on the [Security tab](https://github.com/velutinous/contractlab/security/advisories/new). Do not open a public issue.

Include the ContractLab version, the smallest contract or consumer file that shows the problem, and what an attacker gains. Do not send real credentials or private contracts.

You will get an acknowledgement within 7 days. Fixes for confirmed issues are released as soon as practical, and you will be credited unless you prefer otherwise.

## Scope

In scope:

- The CLI and library.
- The HTML report viewer: script injection, or a CSP bypass, from contract or response content.
- The GitHub Action: input injection.
- The runtime safety controls: the production guard, unsafe-method skipping, secret redaction, redirect, size and time limits.

Out of scope:

- Problems that need a target you deliberately marked with the wrong `environment`.
- Denial of service through contracts larger than the documented limits when those limits were raised by configuration.

The design is described in [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
