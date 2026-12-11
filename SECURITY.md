# Security

iLaTeX runs an AI agent that can edit files in your project folders and, when you allow it, run
commands. Treat access to iLaTeX like shell access to the account it runs as.

## Recommendations

- Keep the default `host: "127.0.0.1"`, or allow only trusted networks in `allowedCidrs`.
- Use a long, unique login password (`npm run setup` to change it).
- Don't expose iLaTeX directly to the internet; use a VPN or an authenticating reverse proxy.
- Keep model servers bound to `127.0.0.1` and reach them through SSH tunnels.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[security advisories](https://github.com/parag1604/ilatex/security/advisories/new) for this
repository, not in public issues. Include steps to reproduce and the affected version or commit.
You should hear back within a week.
