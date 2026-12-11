// Scoped Budibase copy update. Run only after the cleaner version described by
// the instructions is deployed in the target environment. No credentials are
// printed. This script changes screen copy only; it does not change bank data.
//
// node scripts/budibase/wsfs-instructions.mjs --environment practice \
//   --env-file <path-to-existing-env> --action check|stage|publish \
//   --direction install|rollback
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {isDeepStrictEqual} from 'node:util';

const args=process.argv.slice(2);
function option(name,defaultValue){const i=args.indexOf(name);return i<0?defaultValue:args[i+1];}
const environment=option('--environment'), action=option('--action','check'), direction=option('--direction','install'), envFile=option('--env-file');
assert(['practice','production'].includes(environment),'Specify --environment practice or production');
assert(['check','stage','publish'].includes(action),'Specify --action check, stage, or publish');
assert(['install','rollback'].includes(direction),'Specify --direction install or rollback');
assert(envFile,'Specify --env-file');
const raw=await readFile(envFile,'utf8');const config=parseEnv(raw);
const password=raw.match(/^BB_Pass\s*=\s*(['"])(.*)\1\s*$/m)?.[2]??config.BB_Pass;
assert(config.BB_User&&password,'Budibase credentials not found');
const host='http://records.ihmimm.local:'+(environment==='practice'?11051:8888);
const core='app_7802cd6837644635b98cc134b51bb026', draft=core.replace('app_','app_dev_');
const sign=await fetch(host+'/api/global/auth/default/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:config.BB_User,password}),redirect:'manual'});
assert(sign.ok,'Budibase sign-in failed');
const cookie=sign.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
async function call(app,path,method='GET',body){
 const r=await fetch(host+path,{method,headers:{cookie,'x-budibase-app-id':app,'content-type':'application/json',origin:host,referer:host+'/builder'},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(30000)});
 assert(r.ok,`Budibase ${method} ${path} failed with HTTP ${r.status}`);
 return r.status===204?null:r.json();
}
const volatile=new Set(['_rev','createdAt','updatedAt','publishedAt','lastPublishedAt']);
function clean(x){if(Array.isArray(x))return x.map(clean);if(!x||typeof x!=='object')return x;return Object.fromEntries(Object.entries(x).filter(([k])=>!volatile.has(k)).map(([k,v])=>[k,clean(v)]));}
const oldFormatter='This tool will automatically correct common formatting issues such as **header spacing, extra formulas or calculations, and blank rows**. While using this step is **not required**, it is recommended if you encounter formatting errors during upload.';
const newFormatter='Use this tool for **every WSFS statement**. It fixes header spacing and shows any removed rows for review. Check **Rows Removed**, the number of deposits, and **Deposit total** against the original file. If a removed row may be a deposit, the total does not match, or anything is unclear, stop and contact support. If a confirmation box appears, select it only after checking that the removed rows do not include deposits.';
const oldUpload='upload the provided template file.';
const newUpload='upload the **CloudBeaver Ready File (.csv)** downloaded from **WSFS Spreadsheet Formatter**.';
const changes=[{route:'/spreadsheet-formatter',old:oldFormatter,new:newFormatter},{route:'/upload-bank-statement',old:oldUpload,new:newUpload}];
function desired(screen,change,requestedDirection=direction){
 const copy=structuredClone(screen);let hits=0,already=0;
 const from=requestedDirection==='install'?change.old:change.new,to=requestedDirection==='install'?change.new:change.old;
 function visit(v){
  if(typeof v==='string'){
   if(v.includes(from)){assert.equal(v.split(from).length,2,'Unexpected duplicate text');hits++;return v.replace(from,to);}
   if(v.includes(to))already++;
   return v;
  }
  if(Array.isArray(v))return v.map(visit);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x)]));
  return v;
 }
 copy.props=visit(copy.props);
 assert((hits===1&&already===0)||(hits===0&&already===1),`Unexpected screen copy on ${change.route}; no changes made`);
 return copy;
}
async function resources(app,path){
 const value=await call(app,path);if(Array.isArray(value))return value;
 const key=Object.keys(value).find(k=>Array.isArray(value[k]));assert(key,`Unexpected response for ${path}`);return value[key];
}
const liveScreens=await resources(core,'/api/screens'), draftScreens=await resources(draft,'/api/screens');
const liveById=new Map(liveScreens.map(x=>[x._id,x]));const draftById=new Map(draftScreens.map(x=>[x._id,x]));
const targets=changes.map(change=>{
 const live=liveScreens.find(x=>x.routing?.route===change.route);assert(live,`Missing ${change.route}`);
 const candidate=draftById.get(live._id);assert(candidate,`Missing draft ${change.route}`);
 const want=desired(live,change), alternate=desired(live,change,direction==='install'?'rollback':'install');
 assert(isDeepStrictEqual(clean(candidate),clean(live))||isDeepStrictEqual(clean(candidate),clean(want))||isDeepStrictEqual(clean(candidate),clean(alternate)),`Unrelated edit in ${change.route}`);
 return {live,candidate,want,alternate,route:change.route};
});
const wantById=new Map(targets.map(x=>[x.live._id,x.want]));
const alternateById=new Map(targets.map(x=>[x.live._id,x.alternate]));
// Publishing a Budibase workspace can include unrelated drafts. Refuse to stage
// or publish unless every compared workspace resource is live or our own edit.
for(const path of ['/api/screens','/api/queries','/api/workspaceApp','/api/tables','/api/datasources','/api/roles','/api/automations']){
 const [draftRows,liveRows]=path==='/api/screens'?[draftScreens,liveScreens]:await Promise.all([resources(draft,path),resources(core,path)]);
 const liveIndex=path==='/api/screens'?liveById:new Map(liveRows.map(x=>[x._id,x]));
 assert.equal(draftRows.length,liveRows.length,`Unrelated pending resources in ${path}`);
 for(const row of draftRows){
  const live=liveIndex.get(row._id);assert(live,`Unrelated new resource in ${path}`);
  const wanted=path==='/api/screens'?wantById.get(row._id):undefined;
  const alternate=path==='/api/screens'?alternateById.get(row._id):undefined;
  assert(isDeepStrictEqual(clean(row),clean(live))||(wanted&&isDeepStrictEqual(clean(row),clean(wanted)))||(alternate&&isDeepStrictEqual(clean(row),clean(alternate))),`Unrelated pending change in ${path}`);
 }
}
if(action==='check'){
 console.log(JSON.stringify({environment,direction,parity:'passed',screens:targets.map(x=>({route:x.route,liveIsDesired:isDeepStrictEqual(clean(x.live),clean(x.want)),draftIsDesired:isDeepStrictEqual(clean(x.candidate),clean(x.want))}))}));
}else if(action==='stage'){
 for(const x of targets){
  if(isDeepStrictEqual(clean(x.candidate),clean(x.want)))continue;
  await call(draft,'/api/screens','POST',{...x.want,_rev:x.candidate._rev});
  console.log(JSON.stringify({environment,staged:x.route}));
 }
 const reloaded=await resources(draft,'/api/screens');
 for(const x of targets)assert(isDeepStrictEqual(clean(reloaded.find(y=>y._id===x.live._id)),clean(x.want)),`Staged verification failed for ${x.route}`);
 console.log(JSON.stringify({environment,stage:'verified',direction}));
}else{
 for(const x of targets)assert(isDeepStrictEqual(clean(x.candidate),clean(x.want)),`Stage ${x.route} first`);
 const status=await call(draft,'/api/deploy/status');
 for(const x of Object.values(status.workspaceApps))assert(!x.unpublishedChanges||x.name==='Banks','Unrelated pending app');
 for(const x of [...Object.values(status.automations),...Object.values(status.tables)])assert(!x.unpublishedChanges,'Unrelated pending change');
 await call(draft,'/api/applications/'+draft+'/publish','POST',{seedProductionTables:false});
 const reloaded=await resources(core,'/api/screens');
 for(const x of targets)assert(isDeepStrictEqual(clean(reloaded.find(y=>y._id===x.live._id)),clean(x.want)),`Published verification failed for ${x.route}`);
 console.log(JSON.stringify({environment,publish:'verified',direction}));
}
