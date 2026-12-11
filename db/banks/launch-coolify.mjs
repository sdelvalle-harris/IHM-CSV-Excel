// Uses an authorized local Coolify config without printing or placing secrets in argv.
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

function args(values) {
  const [action,...rest]=values;
  if(!['check','install','rollback'].includes(action)||rest.length%2) throw Error('Expected action and named options');
  const options=Object.fromEntries(Array.from({length:rest.length/2},(_,i)=>[rest[i*2],rest[i*2+1]]));
  const required=['--config','--coolify-origin','--db-host','--server-sha256','--python','--deps'];
  if(action!=='check')required.push('--backup');
  if(required.some(k=>!options[k])||!/^\d+$/.test(options['--port']??'3306')||!/^([a-f0-9]{64})$/.test(options['--server-sha256'])) throw Error('Required release options are missing or invalid');
  return {action,options};
}

async function main() {
  const {action,options}=args(process.argv.slice(2));
  const config=parseEnv(await readFile(options['--config'],'utf8'));
  if(!config.COOLIFY_API_KEY)throw Error('Coolify API key not found in authorized config');
  const origin=new URL(options['--coolify-origin']);
  const response=await fetch(new URL('/api/v1/databases',origin),{headers:{Authorization:'Bearer '+config.COOLIFY_API_KEY},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Coolify database inventory could not be read');
  const inventory=await response.json(),port=Number(options['--port']??3306);
  const candidates=(Array.isArray(inventory)?inventory:(inventory.data??[])).filter(d=>d.database_type==='standalone-mysql'&&d.is_public&&Number(d.public_port)===port);
  if(candidates.length!==1||!candidates[0].mysql_root_password)throw Error('Expected public MySQL service is not uniquely identifiable');
  const allow=['PATH','Path','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','HOMEDRIVE','HOMEPATH'];
  const env=Object.fromEntries(allow.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env,{WSFS_DB_HOST:options['--db-host'],WSFS_DB_PORT:String(port),WSFS_DB_USER:'root',WSFS_DB_PASSWORD:candidates[0].mysql_root_password,WSFS_PYTHON_DEPS:options['--deps']});
  const script=path.join(path.dirname(fileURLToPath(import.meta.url)),'release.py');
  const argv=[script,action,'--server-sha256',options['--server-sha256']];
  if(options['--backup'])argv.push('--backup',options['--backup']);
  const child=spawn(options['--python'],argv,{env,stdio:'inherit',windowsHide:true});
  const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  if(exit!==0)process.exitCode=1;
}
main().catch(()=>{console.error('Release launcher stopped; configuration or connection could not be verified.');process.exitCode=1;});
