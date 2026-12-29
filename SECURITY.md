# Security Policy

## Reporting a Vulnerability

Please report suspected vulnerabilities privately through GitHub Private Vulnerability Reporting / Security Advisories for `jaxver/ciDash` (`https://github.com/jaxver/ciDash/security/advisories/new`). Do not open public issues for security vulnerabilities.

## Deployment Assumptions

- **Unauthenticated by design:** ciDash has no built-in authentication and listens on all interfaces. Expose it only on a trusted network or behind an authenticating reverse proxy.
- **GitHub token scope:** Use a fine-grained, read-only PAT limited to the target repository (`Actions: Read`, `Metadata: Read`, `Pull requests: Read`, `Administration: Read`).
- **SSH probes:** Optional host probes run read-only commands in `BatchMode=yes` using a dedicated private key (`deploy/ssh/cidash_ed25519`, `chmod 600`) copied into `/home/node/.ssh` by `deploy/entrypoint.sh` before dropping root privileges. The example SSH config uses `StrictHostKeyChecking accept-new` with `UserKnownHostsFile /app/data/known_hosts` (trust on first use). For stricter host verification, pre-populate `data/known_hosts` and switch to `StrictHostKeyChecking yes`.
