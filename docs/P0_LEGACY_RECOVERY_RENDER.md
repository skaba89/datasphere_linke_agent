# P0 — Recover legacy PostgreSQL before a Render release

This runbook applies when a nonempty legacy database lacks the Prisma migration
ledger. It is not a request to create or overwrite a database. The production
startup gate must continue to reject the incompatible schema.

## 1. Preserve before changing anything

- Verify the source identity (project, branch, database and direct endpoint)
  against the Render Dashboard without logging any connection string.
- Create a preservation branch in the same project without changing the source
  or default branch. A branch is not an independent backup.
- From an authorized secure operator environment with a direct PostgreSQL
  connection, make a complete **independent** custom-format dump of the verified
  source. Include all schemas and large objects. Keep the dump in encrypted
  access-controlled storage, never GitHub/CI artifacts/chat. Record its SHA-256,
  timestamp, source identity and tool version. Do not copy tokens/passwords into
  reports or migration fixtures.
- Validate a full restoration with `scripts/historical-restore-check.sh` on an
  isolated temporary PostgreSQL instance. The historical schema may legitimately
  differ from the current schema; never mark it production-ready just because
  restoration succeeded.
- Preserve the original source and the independent archive throughout the release.

## 2. Establish the baseline

Run `scripts/legacy-recovery-inventory.sql` as a read-only query on the legacy
source/preserved branch (not on the new Prisma target). It returns aggregate
counts only, fails for missing expected legacy relations/columns, and explicitly
sets production_ready=false. It detects ownership gaps and duplicate external
publication IDs. It does not substitute for the full archive, per-table exact
counts, or reconciliation by stable source IDs.

## 3. Migrate in isolation (not yet implemented)

Prepare a new isolated target with the **current** Prisma migrations. Import
nothing into a live service or a schema with an unknown migration ledger.
Maintain a reconciliation manifest for every legacy table, including unmapped
tables; do not silently discard columns/records. Store original IDs, lineage,
counts and quarantine decisions securely.

| Historical entity | Proposed target or disposition |
|---|---|
| User | User, preserve identity; review roles, inactive accounts and authentication. Never assume legacy password is a compatible hash. Require secure reset if incompatible. |
| LinkedInAccount | LinkedInAccount; preserve ownership and metadata, require OAuth reconnection rather than blindly copying bearer tokens. |
| Post | PostProposal only through an explicit reviewed transformation; preserve all original records and metadata in the archive. |
| Workspace / WorkspaceMember | Team / TeamMember only after explicit RBAC and ownership review. |
| Notification | Notification after field-level mapping, preserving unread/read and previously recorded timestamps. |
| PublicationLog, Settings, ContentIdea, and all other legacy tables | Preserve in the independent archive; reconcile individually before claiming migration completeness. |

Publication safety: previously posted records with an external ID must remain
terminal/nonpublishable, and duplicate IDs or previously posted records without
external IDs must be quarantined. Historic approved/failed posts must not
automatically become eligible for posting. Drafts without content must be
preserved in quarantine. No cron, email, LinkedIn, webhook, or other outbound
side effects from the recovery environment.

## 4. Render release gate

1. Reconcile all source rows with imported or quarantined rows by stable ID,
   review ownership and roles, and compare exact counts before/after. Independently
   restore the backup and test rollback.
2. Run the application database gate, Prisma migration history/checksum checks,
   authenticated E2E, cross-user access tests, and publication idempotency
   checks against an isolated target with integrations disabled.
3. Prove that the target is distinct from the original production database and
   that no secret values were committed. Confirm the selected active Render
   service, branch and environment variables using the dashboard.
4. Only after explicit cutover approval and a written rollback procedure, update
   the intended service to the validated target and deploy the tested commit.
   Do not redeploy the duplicate service indiscriminately. Verify /api/health
   and functional smoke tests. Roll back to the known previous service/DB
   configuration if validation fails; do not reverse migrations on the source.

**NO-GO conditions:** no independent verified archive; inconsistent history;
unmapped/unreconciled rows; orphan ownership; unsafe publication status;
unverified Render target; failed checks. Do not run `prisma db push`,
`prisma migrate reset`, implicit baseline, destructive SQL or change a
production connection to an unverified target.
