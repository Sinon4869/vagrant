import {existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {git} from './runtime.mjs';

const usefulHash=s=>typeof s==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const working=w=>w.handedOff||['starting','running','stopping'].includes(w.status);
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const trimLog=input=>String(input??'').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'').trim().slice(0,4000);
const name='Git 补丁检查';
export function createEvidence({runtime,home}){
 const db=join(home,'snapshot-evidence.json');
 let history=existsSync(db)?JSON.parse(readFileSync(db,'utf8')):[];
 if(!Array.isArray(history))fail('Invalid evidence database.',500);
 function write(item){
  const own=history.filter(e=>e.workspaceId===item.workspaceId);
  const keep=new Set(own.slice(0,34));
  const next=[item,...history.filter(e=>e.workspaceId!==item.workspaceId||keep.has(e))].slice(0,500);
  const temp=db+'.new-'+randomBytes(6).toString('hex');
  writeFileSync(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});renameSync(temp,db);history=next;
 }
 const tickets=new Map(), maxSeconds=600;
 const snapshot=(id,tree,kind='git-patch')=>{
  const item=history.find(e=>e.workspaceId===id&&e.kind===kind);
  const label=kind==='project-test'?'本地项目测试':name;
  if(!item)return {status:'untested',name:label};
  return {name:label,status:item.tree===tree?item.result:'stale',checkedAt:item.checkedAt,tree:item.tree,
   ...(kind==='project-test'?{source:'local-cli',label:item.label,exitCode:item.exitCode,durationMs:item.durationMs}:{})};
 };
 const project=(id,tree)=>snapshot(id,tree,'project-test');
 const view=(id,tree)=>({tree,git:snapshot(id,tree),project:project(id,tree),history:history.filter(r=>r.workspaceId===id).slice(0,12)});
 function validated(id){
  const {workspace:w}=runtime.detail(id);
  if(working(w))fail('Stop Pi and return terminal control before verifying a stable snapshot.',409);
  const patch=runtime.review(id);
  if(!usefulHash(w.base)||!usefulHash(patch.tree))fail('Could not capture a Git snapshot.',409);
  return {w,patch};
 }
 function requirePassed(id,tree){
  const active=tickets.get(id);
  if(active&&Date.now()-active.started<=(maxSeconds+60)*1000)fail('本机项目测试正在运行，结束后再提交。',409);
  const statuses={untested:'未运行',fail:'未通过',stale:'已过期'};
  const checks=[['Git 补丁检查',snapshot(id,tree)],['本机项目测试',project(id,tree)]];
  const problems=checks.filter(([,item])=>item.status!=='pass').map(([name,item])=>name+statuses[item.status]);
  if(problems.length)fail('当前快照无法验证提交：'+problems.join('；')+'。',409);
 }
 function action(id,body){
  const op=body?.action;
  if(!['list','run-git-check','begin-project','finish-project','cancel-project'].includes(op))fail('Unknown verification action.');
  for(const [key,ticket] of tickets)if(Date.now()-ticket.started>(maxSeconds+60)*1000)tickets.delete(key);
  if(op==='finish-project'||op==='cancel-project'){
   const ticket=tickets.get(id);
   if(!ticket||body.ticket!==ticket.token)fail('Unknown or expired project test ticket.',409);
   tickets.delete(id);
   if(op==='cancel-project')return {cancelled:true};
   if(!Number.isInteger(body.exitCode)||body.exitCode<0||body.exitCode>255)fail('A completed test must report an exit code.');
   const {w,patch}=validated(id);
   if(w.archived||w.base!==ticket.base||patch.tree!==ticket.tree)fail('The workspace changed during the test. No project result was recorded.',409);
   write({workspaceId:id,kind:'project-test',label:ticket.label,source:'local-cli',result:body.exitCode===0?'pass':'fail',
    exitCode:body.exitCode,tree:ticket.tree,base:ticket.base,checkedAt:new Date().toISOString(),durationMs:Date.now()-ticket.started});
   return view(id,patch.tree);
  }
  const {w,patch}=validated(id);
  if(op==='list')return view(id,patch.tree);
  if(w.archived)fail('Restore this workspace before running a new check.',409);
  if(op==='begin-project'){
   if(body.tree!==patch.tree)fail('Code changed since preview. Refresh before testing.',409);
   if(tickets.has(id))fail('A project test is already open in this workspace.',409);
   const label=typeof body.label==='string'?trimLog(body.label):'';
   if(!label||label.length>100||/[\r\n]/.test(label))fail('Use a short project test label (1–100 characters).');
   const {path}=runtime.workspaceContext(id);
   const token=randomBytes(24).toString('hex');
   tickets.set(id,{token,label,tree:patch.tree,base:w.base,started:Date.now()});
   return {ticket:token,path,tree:patch.tree,timeoutSeconds:maxSeconds};
  }
  if(body.tree!==patch.tree)fail('Code changed since preview. Refresh before checking.',409);
  const {path}=runtime.workspaceContext(id);
  let result='pass',output='';
  try{
   output=git(path,['-c','core.whitespace=blank-at-eol,blank-at-eof,space-before-tab','diff','--check','--no-ext-diff','--no-textconv','--no-renames',w.base,patch.tree,'--']);
  }catch(e){
   // git diff --check uses status 2 when the displayed patch has whitespace errors.
   if(e.status!==2)fail('Git check could not finish. No result was recorded.',503);
   result='fail';
   output=[e.stdout,e.stderr].filter(Boolean).join('\n');
  }
  const entry={workspaceId:id,kind:'git-patch',name,result,tree:patch.tree,base:w.base,checkedAt:new Date().toISOString(),output:trimLog(output)};
  write(entry);
  return view(id,patch.tree);
 }
 return {action,snapshot,project,requirePassed};
}
