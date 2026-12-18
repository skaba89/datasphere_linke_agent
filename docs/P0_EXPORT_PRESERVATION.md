# P0: independent copy of the preservation branch

This procedure never changes Neon, Prisma, Render or application records.
A Neon branch is a useful recovery checkpoint, not an independent backup.

## Run on your own secure machine

Use Bash in WSL/Linux or a trusted VPS, local Docker with the PostgreSQL 16 image,
and an existing encrypted private directory outside the git checkout. The
database archive contains sensitive application data; do not upload it into
GitHub, CI, chat, or an unencrypted shared directory.

1. In Neon, select the preservation branch. Verify the parent and branch name;
   select its **direct** endpoint, disabling connection pooling.
2. Pull the official PostgreSQL 16 Docker image locally (`docker pull postgres:16`).
   No PostgreSQL client or server packages are needed on the host. The script
   refuses remote Docker contexts. On Ubuntu/OVH, install `git` and `gocryptfs`
   separately; use `scripts/export-preserved-neon-ovh.sh` for an encrypted FUSE
   directory. All dump bytes stream into that directory, without a Docker bind
   mount. The source password travels on stdin to a short-lived client container;
   it is not included in Docker configuration, command arguments, or files.
3. Run:

   `bash scripts/export-preserved-neon.sh DIRECT_PRESERVATION_HOST /existing/encrypted/private/directory`

   Enter the confirmation, database, role and password in the secure terminal.
   The password is not placed in the command line or shell history. The caller
   must independently verify the provided host belongs to the preservation
   branch, not the live source. The direct connection validates TLS certificates
   and uses channel binding. The script requires a read-only source session.

4. Verify the private output directory has a status of
   `VERIFIED_RESTORE_AND_TABLE_COUNTS`. The archive contains the full database
   with original ownership/ACL metadata, not just selected application tables.
   The script records exact table counts before and after the dump, restores
   into a temporary local PostgreSQL 16 container with a temporary RAM-backed database directory (1 GiB limit), no networking or published
   ports, compares every table count, verifies the archive SHA-256, and destroys
   only that disposable local container. The archive is kept even after a
   failed verification, marked UNVERIFIED. Privileges and ownership are not
   applied to the disposable container. Foreign tables require separate backup
   assessment; the script refuses them. Counting rows is not a content-by-content
   checksum or proof of application compatibility.

5. Keep the independent encrypted archive and hash under access control. Copy
   a second encrypted copy to another trusted location according to the backup
   policy. Do not send passwords, raw archive or private diagnostics to the
   agent. Report only the status, total count of tables, and SHA-256 if desired.

No cutover until the independent archive is verified, every legacy entity is
reconciled, and the new deployment passes the isolated migration/recovery tests.
