# P0: recovering DataSphere on Render without data loss

**Release gate: NO-GO until the original backup is restored and validated.**

The incident involves an existing PostgreSQL database whose tables do not match this repository and whose Prisma migration ledger is missing. Do not initialize, baseline, reset, truncate, overwrite or run migrations on that database simply because the connection works. Preserve it; it may serve a different application.

## Recovery sequence

1. Locate and hash the original logical backup; verify its format, date and database identity independently of file name. Preserve the original.
2. Restore into an isolated PostgreSQL instance or dedicated test database, never the existing live database. For custom-format dumps, examine `pg_restore --list` before restoring. Do not execute untrusted SQL against production.
3. Compare tables, columns, constraints, indexes, migration metadata and checksums to the repository. Record aggregate row counts for users, LinkedIn accounts, posts, teams and CRM. Do not log personal data or credentials.
4. If the restored database lacks the Prisma ledger, do not mark migrations applied automatically. Prove a migration-by-migration baseline against an isolated copy, then obtain a separately reviewed baseline plan.
5. On the isolated copy, run the database gate and migrations only after reviewing the diff. Validate login, existing records, tenant isolation, read/write/rollback, publication in dry-run/sandbox mode, and releases with genuine PostgreSQL. Recheck counts and compare schema. Do not send real LinkedIn posts or prospect messages during tests.
6. Verify a recent recoverable backup and the prior deployment/environment configuration. Use a staged cutover (the other service sharing main must remain untouched until separately qualified); avoid two schedulers writing the same database.
7. Only then change the target service's connection secrets in Render, deploy the reviewed commit, configure HTTP health check `/api/health`, and verify HTTP 200, schema, auth, metrics and logs. A rollback of code alone is not a database rollback; use the tested restore plan and reconcile any writes that arrived after cutover.

## New startup gate

- `DATABASE_URL`: normal runtime PostgreSQL connection. Use a pooled Neon URL for runtime if appropriate.
- `DIRECT_URL` (or `DATABASE_URL_UNPOOLED`): direct migration connection to exactly the same host/endpoint, database and schema. An exact Neon pooled hostname can be converted to its matching direct hostname if the separate variable is omitted; TLS options are retained. The normal runtime URL is never changed.
- `ALLOW_EMPTY_DATABASE_BOOTSTRAP=true`: only for an explicitly authorized brand-new empty database, never a restored or populated schema.
- `ALLOW_SCHEMA_MIGRATION=true`: only for an approved pending migration release, after branch testing and backup. Remove/reset the flag immediately after the approved release. An already-current database starts without either flag.
- A nonempty database without migration history, foreign/failed history, changed migration checksums, or missing application schema is blocked. These checks are a safety guard, not a complete schema diff or backup verification. The server does not open its HTTP port before passing the gate.
- No credentials or raw Prisma errors are printed by the startup gate. Database error logs carry a stable reason or Prisma error code.

CI includes unit coverage of the guard and an actual PostgreSQL E2E job that initializes through the gate and reruns it without migration permission. The deployment must stay blocked until CI is green and the separately restored backup passes these tests.
