# WSFS deposit-total label

`wsfs-dashboard-label.mjs` corrects saved question 171 from **Number of
Deposits** to **Deposit Total**. Its query sums amounts; a separate question
counts rows. The script verifies that the question is currently used only by
dashboard 13, that its query is the expected deposit sum, and that its
dashboard placement has no custom title. Renaming the question also changes
its name anywhere the saved question itself is shown. It does not edit its
query, visualization, dashboard placement, or bank data.

Use the existing Metabase environment file and keep the receipt private. The
receipt contains the question and dashboard configuration before the change;
it does not contain query results. Never commit a receipt or credentials.

```text
node scripts/metabase/wsfs-dashboard-label.mjs --environment practice --env-file <existing-env-file> --action check
node scripts/metabase/wsfs-dashboard-label.mjs --environment practice --env-file <existing-env-file> --action apply --receipt <new-absolute-private-receipt-path>
node scripts/metabase/wsfs-dashboard-label.mjs --environment practice --env-file <existing-env-file> --action check
node scripts/metabase/wsfs-dashboard-label.mjs --environment practice --env-file <existing-env-file> --action rollback --receipt <same-receipt-path>
node scripts/metabase/wsfs-dashboard-label.mjs --environment practice --env-file <existing-env-file> --action check
```

The script re-reads the question and dashboard immediately before the update,
checks the expected preconditions, saves an exclusive receipt, changes only the
name using the card API, and compares the saved question and dashboard metadata
afterward. It refuses to guess if the name, query, placement, dashboard usage,
or receipt differs. If a write or post-write verification fails, inspect the
receipt and current state before retrying. A receipt is not a full Metabase
backup. The Metabase API offers no atomic compare-and-swap for this operation,
so avoid making dashboard or question edits concurrently during release.

Practice apply, verification, and rollback succeeded; a separate comparison
confirmed that the captured card and dashboard metadata matched their original
state afterward. The saved question and dashboard APIs were verified, but a
headless visual check timed out at login. Production has been checked read-only
and has not been changed by the rehearsal.
