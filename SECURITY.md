# Security Policy

## Supported Versions

Security updates are provided for the latest stable release.

| Version | Supported |
| --- | --- |
| 1.5.x (current: 1.5.5-rc.6) | Yes |
| 1.4.x | No |
| < 1.4.0 | No |

## Reporting a Vulnerability

Please do not open public issues for potential security vulnerabilities.

Instead:

1. Use [GitHub's private vulnerability reporting](https://github.com/voyvodka/LumaSync/security/advisories/new). It reaches the maintainer only.
2. Include reproduction steps, impact, and affected versions.
3. If possible, include a minimal proof of concept.

Suggested report template:

- Title: short summary of the issue
- Affected area: frontend, Tauri command, shell contract, or dependency
- Impact: what an attacker can do
- Reproduction: exact steps and environment
- Proposed mitigation: optional

## Response Expectations

- Initial acknowledgement target: within 72 hours
- Triage and severity assessment: as soon as possible
- Fix timeline: depends on severity and release readiness

## Disclosure Process

- Vulnerabilities are fixed privately first.
- Public disclosure is coordinated after a patch is available.
- If needed, release notes will include impact and upgrade guidance.

## Dependencies

CI checks the Rust dependencies with `cargo audit`, and no advisory is ignored
(`src-tauri/.cargo/audit.toml`).
