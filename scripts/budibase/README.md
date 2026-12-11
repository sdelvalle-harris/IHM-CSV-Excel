# WSFS Budibase instructions

`wsfs-instructions.mjs` changes only the copy on the two existing bank screens.
The formatter screen makes the cleaner required and explains the removed-row
review; the upload screen names the downloaded CSV. The existing SQL command,
email example, and all other screen components are preserved.

Use the existing Budibase environment file; never commit or print credentials.
Deploy and verify the matching cleaner first: the new copy refers to its
deposit total and review confirmation. The script supports `practice` and
`production`; run each operation against the intended environment explicitly.

```text
node scripts/budibase/wsfs-instructions.mjs --environment practice --env-file <existing-env-file> --action check --direction install
node scripts/budibase/wsfs-instructions.mjs --environment practice --env-file <existing-env-file> --action stage --direction install
node scripts/budibase/wsfs-instructions.mjs --environment practice --env-file <existing-env-file> --action publish --direction install
node scripts/budibase/wsfs-instructions.mjs --environment practice --env-file <existing-env-file> --action check --direction install
```

`check` reads the target and validates draft/published workspace parity;
`stage` updates only the two draft screens; `publish` requires both targets
staged and checks for unrelated pending workspace changes before publishing.
After publishing it verifies both live screens. If staging stops partway, the
draft may contain one changed screen; do not publish without rerunning `check`.

To reverse the exact copy changes, repeat the same `check`, `stage`, `publish`,
and final `check` sequence with `--direction rollback`. The script refuses to
guess if the expected text or unrelated drafts have changed; stop and review.
Rollback changes only the copy, not the cleaner, database, or bank records.

Practice stage, verification, and draft rollback were rehearsed without
publishing. The published Practice screen was not changed by that rehearsal.
Production has been checked read-only but has not been staged or published.
