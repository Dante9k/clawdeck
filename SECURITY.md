# Security policy

## Supported versions

Security fixes currently target the latest release candidate and the `main` branch. No long-term support window is promised before a stable release.

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/Dante9k/clawdeck/security/advisories/new). Include affected versions, the smallest reproduction and likely impact. Do not submit real API keys, private configuration files or customer data. Do not open a public issue containing an exploitable vulnerability.

If the private reporting form is unavailable, open a public issue asking for a private contact channel without including vulnerability details. Response timing depends on maintainer availability; there is no guaranteed SLA.

## Deployment boundary

ClawDeck is a single-host administration tool. Access to the Docker socket provides host-level authority. The fixed admin/owner roles enforce application-level access to explicitly assigned container IDs. This is not tenant or host isolation. Administrators must be trusted; owners are trusted to see all logs and interrupt tasks on their assigned instances. The bootstrap admin is a shared identity.

- Keep the default loopback binding and use SSH, or deploy behind an authenticated HTTPS proxy. Set `COOKIE_SECURE=true` with HTTPS.
- Local owner passwords use salted scrypt hashes in `users.json` (mode 0600). User-store corruption fails startup; never share or edit this file to grant access. Account changes revoke active sessions. Container recreation requires reassignment.
- Logs can contain business information or unrecognized secrets, and containers may share external resources. Instance assignment does not isolate those resources.
- Keep the panel password, `.env`, data directory, container configuration and backups private. Run one panel per data directory.
- Explicit management labels authorize container mutations and configuration access. Automatic discovery alone permits status and recent logs.
- Configuration responses and diffs mask recognized secrets. Log masking is heuristic; third-party logs can contain unrecognized sensitive data.
- Backups contain original configuration including credentials. Store them in appropriately protected persistent volumes and manage retention.
- Native validation executes the OpenClaw CLI already installed in a managed container. Only manage trusted images.

Validation and revision checks reduce accidental overwrites. They cannot coordinate arbitrary external writers during the final check-to-rename interval. A result marked `unknown` requires inspection before another request.
