// Rename the one saved question whose value is a deposit amount, not a count.
// Card 171 is used on dashboard 13 only. The question's query, visualization,
// placement and data must not change. No credentials or bank rows are printed.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {parseEnv,isDeepStrictEqual} from 'node:util';
import path from 'node:path';

const args=process.argv.slice(2);
function opt(key,def){const i=args.indexOf(key);return i<0?def:args[i+1];}
const environment=opt('--environment'),action=opt('--action','check'),envFile=opt('--env-file'),receipt=opt('--receipt');
assert(['practice','production'].includes(environment),'Specify --environment practice or production');
assert(['check','apply','rollback'].includes(action),'Specify --action check, apply or rollback');
assert(envFile,'Specify --env-file');
if(action!=='check')assert(receipt&&path.isAbsolute(receipt),'Specify an absolute --receipt path');
const config=parseEnv(await readFile(envFile,'utf8'));assert(config.METABASE_API_KEY,'Metabase API key missing');
const host='http://records.ihmimm.local:'+(environment==='practice'?11020:3000);
const headers={'x-api-key':config.METABASE_API_KEY,'content-type':'application/json'};
async function api(route,method='GET',body){
 const response=await fetch(host+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(30000)});
 assert(response.ok,`Metabase ${method} ${route} failed with HTTP ${response.status}`);
 return response.json();
}
const DASH=13,CARD=171,PLACEMENT=230,OLD='Number of Deposits',NEW='Deposit Total';
const cardFields=['id','name','description','archived','collection_id','dataset_query','display','visualization_settings','parameters','embedding_params','enable_embedding','cache_ttl','type','database_id','table_id','parameter_mappings','collection_position','result_metadata','dashboard_id'];
const tileFields=['id','card_id','dashboard_tab_id','row','col','size_x','size_y','parameter_mappings','series','visualization_settings','action_id','entity_id'];
const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>k in x).map(k=>[k,x[k]]));
const cardProjection=c=>pick(c,cardFields);
const dashProjection=d=>({id:d.id,name:d.name,description:d.description,parameters:d.parameters,tabs:d.tabs,dashcards:d.dashcards.map(x=>pick(x,tileFields))});
function assertPlacement(d){
 assert.equal(d.id,DASH,'Unexpected dashboard');assert(Array.isArray(d.dashcards),'Missing dashboard cards');
 const found=d.dashcards.filter(x=>x.card_id===CARD);assert.equal(found.length,1,'Unexpected number of card placements');
 assert.equal(found[0].id,PLACEMENT,'Unexpected placement ID');
 assert(found[0].visualization_settings?.['card.title']===undefined,'Dashboard has a custom title; review manually');
}
async function verifyQuestion(card){
 assert.equal(card.id,CARD);assert([OLD,NEW].includes(card.name),'Question title changed; review manually');
 const dashboards=await api('/api/card/'+CARD+'/dashboards');
 assert(Array.isArray(dashboards)&&dashboards.length===1&&dashboards[0].id===DASH,'Question is used on a different set of dashboards');
 const translated=await api('/api/dataset/native','POST',card.dataset_query);
 assert(typeof translated.query==='string'&&/SUM\s*\(\s*`current_bank_history`\.`Deposit`\s*\)/i.test(translated.query)&&/FROM\s+`current_bank_history`/i.test(translated.query),'Question is not the expected deposit total');
}
const before=await api('/api/card/'+CARD),dashboard=await api('/api/dashboard/'+DASH);
await verifyQuestion(before);assertPlacement(dashboard);
if(action==='check'){
 console.log(JSON.stringify({environment,dashboard:DASH,card:CARD,placement:PLACEMENT,title:before.name,expectedQuestion:'deposit sum'}));
}else{
 if(action==='apply'&&before.name===NEW){console.log(JSON.stringify({environment,action:'apply',alreadyCorrect:true}));process.exit(0);}
 if(action==='rollback'){
  const r=JSON.parse(await readFile(receipt,'utf8'));
  assert(r.version===1&&r.environment===environment&&r.card===CARD&&r.dashboard===DASH&&r.before?.name===OLD,'Receipt does not match this change');
  assert.equal(before.name,NEW,'The installed name is no longer present; review manually');
  const unchanged=cardProjection(before);unchanged.name=OLD;
  assert(isDeepStrictEqual(unchanged,r.before),'Question changed after the rename; review manually');
 }
 const newName=action==='apply'?NEW:OLD;
 const expected=cardProjection(before);expected.name=newName;
 // Do not overwrite a concurrent edit observed between the initial read and
 // this recheck. Metabase does not expose an atomic compare-and-swap here.
 const recheck=await api('/api/card/'+CARD),dashRecheck=await api('/api/dashboard/'+DASH);
 assert(isDeepStrictEqual(cardProjection(recheck),cardProjection(before))&&isDeepStrictEqual(dashProjection(dashRecheck),dashProjection(dashboard)),'Question or dashboard changed during preflight');
 let saved=false;
 if(action==='apply'){
  await mkdir(path.dirname(receipt),{recursive:true});
  await writeFile(receipt,JSON.stringify({version:1,environment,card:CARD,dashboard:DASH,before:cardProjection(before),dashboardBefore:dashProjection(dashboard)},null,2),{encoding:'utf8',flag:'wx',mode:0o600});saved=true;
 }
 try{
  await api('/api/card/'+CARD,'PUT',{name:newName});
  const after=await api('/api/card/'+CARD),dashAfter=await api('/api/dashboard/'+DASH);
  assert(isDeepStrictEqual(cardProjection(after),expected),'Unexpected question metadata change; inspect the receipt');
  assert(isDeepStrictEqual(dashProjection(dashAfter),dashProjection(dashboard)),'Unexpected dashboard metadata change; inspect the receipt');
  assertPlacement(dashAfter);
  const placement=dashAfter.dashcards.find(x=>x.id===PLACEMENT);
  assert.equal(placement.card?.name,newName,'Dashboard does not show the updated question name');
  console.log(JSON.stringify({environment,action,verified:true,card:CARD,title:after.name,dashboard:DASH}));
 }catch(error){if(saved)console.error('A pre-change receipt was saved; inspect the question and dashboard before retrying.');throw error;}
}
