# Claim deletion recovery storage

Abandon Claim saves a complete claim bundle before any database deletion. The default backup
directory is `deleted-claims` beside the open SQLite runtime database, not inside the application
release. Production resolves this to `/data/primary/scalar/active/apps/prospect/data/deleted-claims`,
which is already admitted by the Prospect service sandbox. No release write permission is added.

Recovery files are private (0600), directories are created with 0700, and exclusive creation prevents
overwriting a prior recovery bundle. Backup failure returns an actionable 503 and leaves the claim and
related database rows intact. Explicit backup directories remain supported for isolated tests.

Deletion remains a user-confirmed destructive action. Deploying this repair does not delete a claim.
Verification uses an isolated database copy and a service with the same filesystem restrictions.
Existing recovery bundles and generated document files are retained. Restore requires manual review
of the saved bundle and current database; there is no in-product Undo.
