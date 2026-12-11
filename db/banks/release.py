"""Guarded WSFS procedure release. Review README.md before use.

This tool requires a single direct MySQL session. It never stores credentials.
Routine DDL is non-transactional; callers must stop bank work during release.
"""
from __future__ import annotations
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
MANIFEST = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
NAMES = tuple(MANIFEST['procedures'])

def connect_with_required_tls(pymysql, **kwargs):
    """Reject a non-TLS server before sending any authentication response.

    PyMySQL 1.1.1 otherwise silently proceeds when CLIENT.SSL is absent.
    The existing deployment uses an untrusted/self-signed server certificate;
    this encrypts transport but does not authenticate the TLS certificate.
    """
    class RequireTLSConnection(pymysql.connections.Connection):
        def _get_server_information(self):
            super()._get_server_information()
            if not self.server_capabilities & pymysql.constants.CLIENT.SSL:
                raise RuntimeError('Database server does not offer TLS')

    context=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version=ssl.TLSVersion.TLSv1_2
    context.check_hostname=False
    context.verify_mode=ssl.CERT_NONE
    connection=RequireTLSConnection(ssl=context,**kwargs)
    try:
        if not isinstance(connection._sock,ssl.SSLSocket) or not connection._sock.cipher():
            raise RuntimeError('Database TLS socket was not established')
        with connection.cursor() as cur:
            cur.execute("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
            row=cur.fetchone()
            if not row or not row.get('Value'): raise RuntimeError('Database TLS cipher was not negotiated')
    except Exception:
        connection.close()
        raise
    return connection

def sha(value: str) -> str:
    return hashlib.sha256(value.encode('utf-8')).hexdigest()

def candidate_body(name: str) -> str:
    item=MANIFEST['procedures'][name]
    body=(ROOT/item['candidate_body_file']).read_text(encoding='utf-8')
    if sha(body)!=item['candidate_body_sha256']: raise RuntimeError('Candidate procedure has changed')
    return body

def dpapi(data: bytes, decrypt: bool = False) -> bytes:
    method = 'Unprotect' if decrypt else 'Protect'
    command = ("Add-Type -AssemblyName System.Security; "
               "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); "
               "$r=[Security.Cryptography.ProtectedData]::" + method +
               "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); "
               "[Console]::Out.Write([Convert]::ToBase64String($r))")
    run = subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',command],
                         input=base64.b64encode(data),capture_output=True,check=True,
                         creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    return base64.b64decode(run.stdout,validate=True)

def backup_write(path: Path, snapshot: dict) -> None:
    if not path.is_absolute(): raise ValueError('Backup path must be absolute')
    if ROOT.parent.parent in path.resolve().parents: raise ValueError('Backup must be outside the repository')
    plain=json.dumps(snapshot,sort_keys=True).encode('utf-8')
    encrypted=dpapi(plain)
    if dpapi(encrypted,True)!=plain: raise RuntimeError('Backup verification failed')
    with path.open('xb') as target:
        target.write(encrypted)
        target.flush()
        os.fsync(target.fileno())
    if dpapi(path.read_bytes(),True)!=plain: raise RuntimeError('Backup read-back failed')

def backup_read(path: Path) -> dict:
    if not path.is_absolute(): raise ValueError('Backup path must be absolute')
    return json.loads(dpapi(path.read_bytes(),True))

def ident(value: str) -> str:
    if not re.fullmatch(r'[A-Za-z0-9_]+',value): raise ValueError('Unexpected server identifier')
    return '`'+value+'`'

def one(cur, sql, args=()):
    cur.execute(sql,args)
    result=cur.fetchone()
    if result is None: raise RuntimeError('Expected metadata was not returned')
    return result

def get_routine(cur, name: str) -> dict:
    if name not in NAMES: raise ValueError('Unexpected procedure')
    meta=one(cur,"SELECT ROUTINE_DEFINITION body, DEFINER definer, SECURITY_TYPE security_type, SQL_MODE sql_mode FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='banks' AND ROUTINE_NAME=%s",(name,))
    created=one(cur,'SHOW CREATE PROCEDURE `banks`.'+ident(name))
    ddl=created['Create Procedure']
    body=meta['body']
    if not isinstance(body,str) or not isinstance(ddl,str) or not ddl.rstrip().endswith(body.rstrip()):
        raise RuntimeError('Procedure metadata is not complete')
    if meta['security_type']!='DEFINER' or not re.search(r'\bDEFINER\s*=',ddl,re.I):
        raise RuntimeError('Procedure definer could not be preserved')
    return {'name':name,'body':body,'ddl':ddl,'definer':meta['definer'],
            'sql_mode':created['sql_mode'],'character_set_client':created['character_set_client'],
            'collation_connection':created['collation_connection'],
            'database_collation':created['Database Collation']}

def session_for_create(cur, snapshot: dict) -> None:
    charset=snapshot['character_set_client']; collation=snapshot['collation_connection']
    if not re.fullmatch(r'[A-Za-z0-9_]+',charset) or not re.fullmatch(r'[A-Za-z0-9_]+',collation):
        raise ValueError('Invalid connection character set or collation')
    cur.execute('SET SESSION sql_mode=%s',(snapshot['sql_mode'],))
    cur.execute('SET SESSION character_set_client=%s',(charset,))
    cur.execute('SET SESSION collation_connection=%s',(collation,))

def ddl_for_body(snapshot: dict, body: str) -> str:
    ddl=snapshot['ddl'].rstrip(); old=snapshot['body'].rstrip()
    if not ddl.endswith(old): raise RuntimeError('Procedure body could not be located safely')
    return ddl[:-len(old)] + body.strip()

def drop(cur, name: str) -> None:
    check_routine_grants(cur,name)
    cur.execute('DROP PROCEDURE IF EXISTS `banks`.'+ident(name))

def check_routine_grants(cur, name: str) -> None:
    if name not in NAMES: raise ValueError('Unexpected procedure')
    grants=one(cur,"SELECT COUNT(*) n FROM mysql.procs_priv WHERE Db='banks' AND Routine_name=%s",(name,))
    if grants['n']!=0: raise RuntimeError('Procedure grants changed; manual review is required')

def create(cur, snapshot: dict, ddl: str, expected_body: str) -> None:
    session_for_create(cur,snapshot)
    cur.execute(ddl)
    result=get_routine(cur,snapshot['name'])
    mismatch=[]
    if result['body'].strip()!=expected_body.strip(): mismatch.append('body')
    for key in ('definer','sql_mode','character_set_client','collation_connection','database_collation'):
        if result[key]!=snapshot[key]: mismatch.append(key)
    if mismatch: raise RuntimeError('Created procedure does not match required metadata: '+', '.join(mismatch))
    check_routine_grants(cur,snapshot['name'])

def replace_all(names, do_drop, do_create, do_restore):
    touched=[]
    try:
        for name in names:
            touched.append(name)
            # A lost response can mean DROP succeeded on the server even when
            # the client saw an error; include this routine in recovery.
            do_drop(name)
            do_create(name)
    except Exception:
        failures=[]
        for name in reversed(touched):
            try: do_restore(name)
            except Exception: failures.append(name)
        if failures:
            raise RuntimeError('Installation failed and automatic rollback did not complete; use the encrypted backup')
        raise RuntimeError('Installation failed; changed procedures were restored from backup')

def preflight(cur, expected_server_hash: str, verify_baseline: bool, allow_missing: bool = False) -> dict:
    if not re.fullmatch(r'[a-f0-9]{64}',expected_server_hash): raise ValueError('Expected server hash is required')
    server=one(cur,'SELECT @@server_uuid server_uuid, CURRENT_USER() executor_name')
    if sha(server['server_uuid'])!=expected_server_hash: raise RuntimeError('Database server identity does not match')
    rows=one(cur,"SELECT (SELECT COUNT(*) FROM banks.banks_staging) staging,(SELECT COUNT(*) FROM banks.current_bank) current_rows")
    if rows['staging'] or rows['current_rows']: raise RuntimeError('Bank staging or current records are not empty')
    index=one(cur,"SELECT COUNT(*) n FROM (SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA='banks' AND TABLE_NAME='current_bank_run' GROUP BY INDEX_NAME HAVING MAX(NON_UNIQUE)=0 AND COUNT(*)=1 AND MAX(COLUMN_NAME='run_ym')=1) i")
    if index['n']!=1: raise RuntimeError('Expected unique archive-month index not found')
    grants=one(cur,"SELECT COUNT(*) n FROM mysql.procs_priv WHERE Db='banks' AND Routine_name IN ('sp_load_banks_staging_to_current','sp_banks_history')")
    if grants['n']!=0: raise RuntimeError('Explicit procedure grants require review before replacement')
    snapshot={'server_hash':expected_server_hash,'schema':'banks','routines':{}}
    for name in NAMES:
        exists=one(cur,"SELECT COUNT(*) n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='banks' AND ROUTINE_NAME=%s",(name,))
        if exists['n']==0 and allow_missing:
            snapshot['routines'][name]=None
            continue
        if exists['n']!=1: raise RuntimeError('Expected procedure is missing or ambiguous')
        r=get_routine(cur,name)
        if r['definer']!=server['executor_name']: raise RuntimeError('Existing definer differs from the connected user')
        if verify_baseline and sha(r['body'])!=MANIFEST['procedures'][name]['baseline_body_sha256']:
            raise RuntimeError('Existing procedure definition has changed')
        snapshot['routines'][name]=r
    return snapshot

def install(cur, backup_path: Path, server_hash: str) -> None:
    snapshot=preflight(cur,server_hash,True)
    candidate={name:candidate_body(name) for name in NAMES}
    backup_write(backup_path,snapshot)
    saved=backup_read(backup_path)
    if saved!=snapshot: raise RuntimeError('Encrypted backup verification failed')
    lock=one(cur,"SELECT GET_LOCK('banks.wsfs.workflow',0) acquired")
    if lock['acquired']!=1: raise RuntimeError('Another banking operation is running')
    try:
        # Re-read baseline and queue after backup, immediately before DDL.
        if preflight(cur,server_hash,True)!=snapshot: raise RuntimeError('Preflight changed before release')
        def restore(name):
            drop(cur,name); create(cur,snapshot['routines'][name],snapshot['routines'][name]['ddl'],snapshot['routines'][name]['body'])
        replace_all(NAMES,lambda n:drop(cur,n),lambda n:create(cur,snapshot['routines'][n],ddl_for_body(snapshot['routines'][n],candidate[n]),candidate[n]),restore)
    finally:
        cur.execute("DO RELEASE_LOCK('banks.wsfs.workflow')")

def rollback(cur, backup_path: Path, server_hash: str) -> None:
    backup=backup_read(backup_path)
    if backup.get('server_hash')!=server_hash or backup.get('schema')!='banks': raise RuntimeError('Backup does not match target')
    current=preflight(cur,server_hash,False,True)
    executor=one(cur,'SELECT CURRENT_USER() executor_name')['executor_name']
    for name in NAMES:
        original=backup['routines'][name]
        expected=MANIFEST['procedures'][name]['baseline_body_sha256']
        candidate=candidate_body(name)
        present=current['routines'][name]
        if (sha(original['body'])!=expected or original['definer']!=executor or
            (present is not None and (present['body'].strip() not in (original['body'].strip(),candidate.strip()) or
             any(present[key]!=original[key] for key in ('definer','sql_mode','character_set_client','collation_connection','database_collation'))))):
            raise RuntimeError('Current or saved procedure definition is not the expected version')
    lock=one(cur,"SELECT GET_LOCK('banks.wsfs.workflow',0) acquired")
    if lock['acquired']!=1: raise RuntimeError('Another banking operation is running')
    try:
        if preflight(cur,server_hash,False,True)!=current: raise RuntimeError('Preflight changed before rollback')
        for name in reversed(NAMES):
            snap=backup['routines'][name]
            present=current['routines'][name]
            if present is not None and present['body'].strip()==snap['body'].strip(): continue
            drop(cur,name); create(cur,snap,snap['ddl'],snap['body'])
    finally:
        cur.execute("DO RELEASE_LOCK('banks.wsfs.workflow')")

def main() -> None:
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['check','install','rollback']);parser.add_argument('--backup',type=Path);parser.add_argument('--server-sha256',required=True)
    args=parser.parse_args()
    if args.action!='check' and args.backup is None: raise RuntimeError('An encrypted backup path is required')
    if os.environ.get('WSFS_PYTHON_DEPS'): sys.path.insert(0,os.environ['WSFS_PYTHON_DEPS'])
    import pymysql
    required=['WSFS_DB_HOST','WSFS_DB_USER','WSFS_DB_PASSWORD']
    if any(not os.environ.get(key) for key in required): raise RuntimeError('Database connection environment is incomplete')
    connection=connect_with_required_tls(pymysql,host=os.environ['WSFS_DB_HOST'],port=int(os.environ.get('WSFS_DB_PORT','3306')),user=os.environ['WSFS_DB_USER'],password=os.environ['WSFS_DB_PASSWORD'],database='banks',autocommit=True,connect_timeout=8,cursorclass=pymysql.cursors.DictCursor)
    try:
        with connection.cursor() as cur:
            if args.action=='check':
                preflight(cur,args.server_sha256,True)
                for name in NAMES: candidate_body(name)
            else: (install if args.action=='install' else rollback)(cur,args.backup,args.server_sha256)
        print('Procedure '+args.action+' completed; verify behavior before opening bank uploads.')
    finally: connection.close()

if __name__=='__main__':
    try: main()
    except Exception as exc:
        print('Release stopped:',str(exc) if isinstance(exc,(RuntimeError,ValueError)) else type(exc).__name__,file=sys.stderr)
        sys.exit(1)
