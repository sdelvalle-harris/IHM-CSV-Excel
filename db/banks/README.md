# WSFS bank procedure release

This package versions the two database procedures used by the WSFS cleaner workflow. There was no existing bank-procedure migration repository. It is part of the WSFS owner repository; it does not modify banking data during a routine replacement. Historical September correction is a separate task and is not included.

## Before release

- Stop bank imports and archive operations for the entire release and verification window. The old procedures and direct imports do not honor the new advisory lock. MySQL routine DDL commits immediately and the two procedures cannot be swapped atomically.
- Take and verify the normal independent database backup. The encrypted file made by this tool contains the original procedure definitions and metadata, not the bank tables.
- Use the reviewed immutable commit. `manifest.json` pins the exact previously observed production bodies and the two candidate files; the tool refuses changed versions, a different server, missing index, existing routine-specific grants, a different definer, or nonempty staging/current tables.
- Obtain the target server UUID SHA-256 independently from the verified Banks Budibase datasource. This is an identifier hash, not a credential. Confirm it matches the intended production environment.
- Install the pinned PyMySQL dependency into a private task directory, for example `python -m pip install --target <private-deps-directory> -r db/banks/requirements-release.txt`. Keep credentials, backups, and downloaded packages out of Git.

## Secret-safe launcher

`launch-coolify.mjs` reads the existing authorized Coolify configuration in memory. The database password is passed to the direct Python child only in its environment; it is not placed in command arguments or printed. The Python child uses one direct MySQL connection, rejects servers that do not offer TLS before authentication, verifies an encrypted socket and negotiated session cipher, and refuses a server whose independently supplied identity hash does not match. The deployment's MySQL certificate is not authenticated by this tool; its self-signed certificate requires a separately configured trust chain for server-identity verification. The selected account must be the same as the existing routine definer. The launcher requires Node with `parseEnv` and Python with the pinned dependency.

Run from the repository root with non-secret arguments filled in. Use an absolute backup path **outside** the repository; the file must not already exist. The backup uses Windows DPAPI and must be restored by the same Windows user or a separately tested recovery process.

```powershell
node db/banks/launch-coolify.mjs check --config <authorized-env-file> --coolify-origin <coolify-origin> --db-host <published-mysql-host> --server-sha256 <verified-hash> --python <python-exe> --deps <private-deps-directory>
node db/banks/launch-coolify.mjs install --config <authorized-env-file> --coolify-origin <coolify-origin> --db-host <published-mysql-host> --server-sha256 <verified-hash> --python <python-exe> --deps <private-deps-directory> --backup <absolute-new-backup-path>
```

The check is read-only. Install captures both original `SHOW CREATE PROCEDURE` definitions, original SQL modes and character-set/collation metadata, verifies the DPAPI-encrypted backup by decrypting it, then rechecks the baseline immediately before replacing the routines. The original SQL SECURITY DEFINER and modes are preserved. If installation fails, it attempts to restore every touched routine from the verified backup. If the connection is lost or automatic recovery fails, keep bank work paused and use the same Windows user and backup with `rollback`:

```powershell
node db/banks/launch-coolify.mjs rollback --config <authorized-env-file> --coolify-origin <coolify-origin> --db-host <published-mysql-host> --server-sha256 <verified-hash> --python <python-exe> --deps <private-deps-directory> --backup <same-backup-path>
```

Rollback accepts an expected missing routine after an interrupted replacement, but refuses unknown changed definitions, metadata, explicit grants, a mismatched server, or nonempty bank staging/current tables. If it cannot restore automatically, leave banking paused and use the separately verified database recovery procedure. Do not discard the encrypted backup.

After install, verify both procedure definitions and metadata, the mandatory-cleaner guidance, and a synthetic file through the deployed cleaner. Recheck the real October source and staff workflow before its upload. Wait for the import to complete, review retained/removed rows, counts and totals, and check Current Bank before archiving. A procedure cannot determine whether a direct import was only partially completed before loading began.

## Rehearsal limits

The procedures were tested with synthetic data in an isolated Practice schema, including invalid inputs, duplicate-month retry, two simultaneous loader calls, concurrent staging insert, and saved Metabase report queries. The installer was also exercised against a disposable signed MySQL 8.4.8 instance with original routine **bodies only**, synthetic data, metadata checks, forced CREATE failure, encrypted rollback, and fresh-session recovery of a missing routine. Production DDL was not performed by those tests.

For any repeat local MySQL test, use a task-owned data directory, an unregistered server bound to `127.0.0.1` on a non-default port, and explicitly disable the X Plugin (`--mysqlx=0`). Verify the resolved absolute paths before cleanup and stop the server after the test.
