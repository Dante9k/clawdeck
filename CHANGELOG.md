# Changelog

## 1.0.0-rc.5

- Add administrator-only per-container CPU, memory and PID limits with a preview and Docker configuration read-back; support running and stopped Linux containers.
- Preserve CPU accounting mode and swap allowance, check live shrink headroom and host capabilities, reject stale revisions, and record account-attributed resource changes.
- Serialize updates, replay operation IDs and report uncertain results without automatic retry or rollback. Provide Compose service snippets for recreation persistence.
- Add resource controls to the offline demo and read-only limit summaries for owners; extend unit, authorization and real Docker socket fixture coverage.

## 1.0.0-rc.4

- Add administrator-created local owner accounts with exact container assignments, password resets, disabling and self-service password changes.
- Restrict owners to assigned instance status, logs and lifecycle controls; deny configuration, cloning, backups and user management on the server.
- Persist salted scrypt hashes atomically; revoke sessions after account changes and record actors on mutations. Bind idempotent requests to the actor and account version.
- Add account administration and owner preview to the offline demo, plus authorization/revocation regression tests and Linux Docker fixture coverage.

## 1.0.0-rc.3

- Copy a managed instance into an independent sibling container and volume, pinning its image ID.
- Preserve model selection, provider definitions, Agent workspaces and Markdown memory while clearing model keys and excluding source environment/auth files/channels.
- Preview filtered and skipped files; reject stale previews and replay duplicate operation IDs without creating extra containers.
- Add bounded archive transfer, loopback port assignment, ownership-aware cleanup and Docker integration coverage.

## 1.0.0-rc.2

- Fix a race in operation-ID reservation during expired-record cleanup; concurrent requests now have one owner.
- Expire completed IDs before replay lookup, validate persisted records and sort recovered operations by timestamp.
- Reject misleading JSON media types and malformed cross-origin requests consistently.
- Use salted scrypt for administrator password verification and independently constrain operation-record paths at the filesystem boundary.
- Enforce absolute Docker request/exec deadlines and reject truncated multiplexed responses.
- Extract HTTP, audit, fleet and pure configuration modules; remove unused code and unify formatting.
- Replace source-rewriting demo assembly with an esbuild module bundle.
- Add pinned development dependencies, format/lint checks and additional regression tests.
- Add MIT licensing, English/Chinese documentation, contribution and security policies, and a bilingual product website.

## 1.0.0-rc.1

- Initial single-host Docker dashboard with explicit container management authorization.
- Model/provider/channel editing, masked diffs, native validation, backups and editable-scope restoration.
- Batch model changes, operation tracking, idempotency and unknown-outcome handling.
- In-memory demonstration and deployment acceptance checklist.
