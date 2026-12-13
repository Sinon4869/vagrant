import {spawn, execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {join, basename, relative, isAbsolute, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {StringDecoder} from 'node:string_decoder';
import {createWorkCards} from './work-card.mjs';

const limit=3*1024*1024, active=new Set(['starting','running','stopping']);
export const git=(cwd,args,env={})=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{cwd,encoding:'utf8',maxBuffer:limit,timeout:20000,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',...env}});
const hash=x=>createHash('sha256').update(x).digest('hex');
const clip=(x,n=8000)=>String(x??'').slice(0,n);
const now=()=>new Date().toISOString();
const id=()=>randomBytes(8).toString('hex');
function invalid(m,status=400){throw Object.assign(new Error(m),{status});}
export function validateArchiveBatch(ids,value){
 if(typeof value!=='boolean'||!Array.isArray(ids)||ids.length<1||ids.length>30||
   ids.some(key=>typeof key!=='string'||!/^[a-f0-9]{16}$/.test(key))||new Set(ids).size!==ids.length)
  invalid('请选择同一仓库的 1 至 30 个不同工作区，并指定归档或恢复。');
}
export function patchOf(path){
 const head=git(path,['rev-parse','HEAD']).trim();
 const changes=git(path,['status','--porcelain=v1','-z','--untracked-files=all','--no-renames']).split('\0').filter(Boolean).map(e=>e.slice(3));
 const sensitive=changes.some(name=>name.split('/').some(part=>/^(?:\.env(?:\.|$)|id_(?:rsa|ed25519|ecdsa)(?:\.|$)|credentials(?:\.|$))|\.(?:pem|key|p12|pfx)$/i.test(part)&&!/^\.env\.(?:example|sample|template)$/i.test(part)));
 if(sensitive)invalid('An environment or credential-like file changed. Exclude it before opening a combined review.',409);
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-review-'));
 try{
  const env={GIT_INDEX_FILE:join(tmp,'index')};
  git(path,['read-tree',head],env);
  git(path,['add','-A','--','.'],env);
  const tree=git(path,['write-tree'],env).trim();
  const diff=git(path,['diff','--cached','--no-renames','--no-ext-diff','--no-textconv','--binary','--src-prefix=a/','--dst-prefix=b/','--output-indicator-new=+','--output-indicator-old=-','--output-indicator-context= ',head,'--'],env);
  const summary=git(path,['diff','--cached','--no-renames','--name-status',head,'--'],env).trim();
  const staged=git(path,['diff','--cached','--name-status',head,'--']).trim();
  if(staged)invalid('Unstage existing Git changes first; this view reviews the complete working copy.',409);
  return {head,tree,summary,diff,stamp:hash(JSON.stringify([head,tree,diff]))};
 }finally{rmSync(tmp,{recursive:true,force:true});}
}

export function createRuntime({root,home,pi='pi',piArgs=[],model='',maxJobs=4,timeoutMs=15*60_000}){
 root=realpathSync(git(realpathSync(root),['rev-parse','--show-toplevel']).trim());
 mkdirSync(home,{recursive:true,mode:0o700});home=realpathSync(home);
 const fromRepo=relative(root,home);
 if(!fromRepo||(!isAbsolute(fromRepo)&&fromRepo!=='..'&&!fromRepo.startsWith('..'+sep)))invalid('Keep ADE data outside the repository.');
 const state=join(home,'state.json'), worktrees=join(home,'worktrees'), sessions=join(home,'sessions');
 mkdirSync(worktrees,{recursive:true,mode:0o700});mkdirSync(sessions,{recursive:true,mode:0o700});
 let tasks=existsSync(state)?JSON.parse(readFileSync(state,'utf8')):[];
 const processes=new Map(), watchers=new Map(), globalWatchers=new Set(),handoffs=new Set();
 const cards=createWorkCards(home);
 const save=(records=tasks)=>{
  const tmp=state+'.'+randomBytes(6).toString('hex')+'.tmp';
  try{writeFileSync(tmp,JSON.stringify(records),{mode:0o600,flag:'wx'});renameSync(tmp,state);}
  finally{rmSync(tmp,{force:true});}
 };
 const find=k=>tasks.find(t=>t.id===k)??invalid('Workspace not found.',404);
 const view=t=>({id:t.id,title:t.title,branch:t.branch,path:t.path,base:t.base,status:t.status,updated:t.updated,commit:t.commit??null,handedOff:Boolean(t.handedOff),archived:Boolean(t.archived),card:cards.get(t.id)});
 const list=()=>tasks.map(view);
 function workspaceContext(key){
  const t=find(key),expected=join(worktrees,t.id);
  if(t.path!==expected)invalid('Stored worktree path is invalid.',409);
  try{
   if(realpathSync(t.path)!==expected||realpathSync(git(t.path,['rev-parse','--show-toplevel']).trim())!==expected)throw Error();
   const common=(p)=>realpathSync(git(p,['rev-parse','--path-format=absolute','--git-common-dir']).trim());
   if(common(t.path)!==common(root))throw Error();
  }catch{invalid('Worktree is missing or detached from the configured repository.',409);}
  return {root,worktreeRoot:worktrees,path:expected};
 }
 function eventRecord(t,kind,text,at=now()){
  const entry={seq:(t.events.at(-1)?.seq??0)+1,at,kind,text:clip(text,14000)};
  const events=[...t.events,entry].slice(-500);
  // Bound stored content even during a long/verbose session.
  let total=events.reduce((n,e)=>n+e.text.length,0);
  while(total>400_000)total-=events.shift().text.length;
  return {entry,events,updated:at};
 }
 function emit(t,entry){const w=view(t);for(const fn of watchers.get(t.id)??[])fn(entry,w);}
 function publish(t,kind,text=''){
  const {entry,events,updated}=eventRecord(t,kind,text);
  Object.assign(t,{events,updated});save();
  emit(t,entry);
  if(kind!=='assistant')for(const fn of globalWatchers)fn(view(t));
 }
 for(const t of tasks)if(active.has(t.status)){t.status='interrupted';publish(t,'state','The ADE restarted; reopen the saved Pi session to continue.');}
 function create(title,ref='HEAD'){
  title=typeof title==='string'?title.trim():'';
  if(!title||title.length>100)invalid('Enter a workspace name (max 100 characters).');
  if(tasks.length>=100)invalid('Workspace limit reached.');
  if(typeof ref!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,180}$/.test(ref))invalid('Choose an existing Git branch, tag or commit.');
  let base;try{base=git(root,['rev-parse','--verify','--end-of-options',ref+'^{commit}']).trim();}catch{invalid('Base ref was not found.');}
  const key=id(), slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,36)||'workspace';
  const branch='ade/'+slug+'-'+key.slice(0,6),path=join(worktrees,key);
  git(root,['worktree','add','-b',branch,path,base]);
  const t={id:key,branch,path,base,title,status:'ready',events:[]};
  tasks.unshift(t);publish(t,'state','Workspace created on '+base.slice(0,9));return view(t);
 }
 function live(t){if(active.has(t.status))invalid('Stop or wait for Pi before committing.',409);}
 function review(key){return patchOf(workspaceContext(key).path);}
 function commit(key,body,verify){
  const t=find(key);workspaceContext(key);live(t);
  if(t.handedOff||t.archived)invalid('Return control or restore the workspace before committing.',409);
  const message=typeof body.message==='string'?body.message.trim():'';
  if(!message||message.length>160)invalid('Enter a commit message (max 160 characters).');
  if(git(t.path,['symbolic-ref','--quiet','--short','HEAD']).trim()!==t.branch)invalid('Workspace is no longer on its ADE branch.',409);
  const last=patchOf(t.path);if(body.stamp!==last.stamp)invalid('Changes moved since review. Refresh the diff and review again.',409);
  if(!last.summary)invalid('No changes to commit.',409);
  verify?.(last.tree);
  const next=git(t.path,['commit-tree',last.tree,'-p',last.head,'-m',message]).trim();
  git(t.path,['update-ref','-m','Vagrant ADE reviewed snapshot','refs/heads/'+t.branch,next,last.head]);
  t.commit=next;
  try{git(t.path,['read-tree',next]);}catch{publish(t,'diagnostic','Commit succeeded, but Git could not refresh its index. Inspect git status before continuing.');}
  publish(t,'state','Local commit '+t.commit.slice(0,9));return t.commit;
 }
 function processFor(t){
  if(processes.has(t.id))return processes.get(t.id);
  if(processes.size>=maxJobs){
   const idle=[...processes.values()].find(p=>!active.has(p.task.status));
   if(idle){idle.child.stdin.end();idle.child.kill('SIGTERM');processes.delete(idle.task.id);}
   if(processes.size>=maxJobs)invalid('All Pi slots are busy.',409);
  }
  const dir=join(sessions,t.id);mkdirSync(dir,{recursive:true,mode:0o700});
  const args=['--mode','rpc','--session-dir',dir,'--tools','read,edit,write','--no-extensions','--no-skills','--no-prompt-templates','--no-mcp','--no-context-files'];
  if(readdirSync(dir).some(x=>x.endsWith('.jsonl')))args.push('--continue');
  if(model)args.push('--model',model);
  const child=spawn(pi,[...piArgs,...args],{cwd:t.path,stdio:['pipe','pipe','pipe'],shell:false});
  const p={task:t,child,timer:null,buffer:'',closing:false,prompt:null,abort:null};
  processes.set(t.id,p);
  const finish=(status,msg)=>{
   if(processes.get(t.id)!==p)return;
   clearTimeout(p.timer); p.prompt=null; p.abort=null;t.status=status;publish(t,'state',msg);
  };
  const failure=(msg)=>{if(active.has(t.status))finish('failed',msg);};
  const decoder=new StringDecoder('utf8');
  child.stdout.on('data',chunk=>{
   p.buffer+=decoder.write(chunk);
   for(let ix;(ix=p.buffer.indexOf('\n'))>=0;){
    const line=p.buffer.slice(0,ix);p.buffer=p.buffer.slice(ix+1);
    let evt;try{evt=JSON.parse(line);}catch{if(line.trim())publish(t,'diagnostic','Ignored non-JSON stdout from Pi.');continue;}
    if(evt.type==='response'&&p.prompt&&evt.id===p.prompt){
     if(!evt.success)finish('failed',evt.error??'Pi rejected the prompt.');
     else if(evt.data?.disposition==='handled')finish('ready','Pi handled the command without starting a run.');
    }
    if(evt.type==='response'&&p.abort&&evt.id===p.abort&&!evt.success){publish(t,'diagnostic',evt.error??'Abort was rejected.');p.child.kill('SIGTERM');}
    if(evt.type==='agent_start'&&t.status==='starting'){t.status='running';publish(t,'state','Pi is working.');}
    if(evt.type==='message_update'&&evt.assistantMessageEvent?.type==='text_delta')publish(t,'assistant',evt.assistantMessageEvent.delta);
    if(evt.type==='tool_execution_start'||evt.type==='tool_execution_end')publish(t,'tool',(evt.toolName??'tool')+(evt.type.endsWith('_start')?' · running':evt.isError?' · failed':' · done'));
    if(evt.type==='message_end'&&evt.message?.role==='assistant'){
     p.error=evt.message.stopReason==='error'?evt.message.errorMessage??'Provider error':null;
    }
    if(evt.type==='agent_settled'&&active.has(t.status)){
     const stop=t.status==='stopping'||evt.aborted===true;finish(stop?'interrupted':p.error?'failed':'review',stop?'Stopped. Changes are preserved.':p.error??'Pi finished. Review the working tree.');p.error=null;
    }
   }
   if(p.buffer.length>limit){failure('Pi returned an oversized record.');child.kill('SIGTERM');}
  });
  child.stderr.on('data',chunk=>{const d=clip(chunk,1600).trim();if(d)publish(t,'diagnostic',d);});
  child.stdin.on('error',()=>failure('Pi process is not accepting commands.'));
  child.on('error',e=>failure(e.code==='ENOENT'?'Pi CLI not found. Install Pi and configure a model before running.':e.message));
  child.on('close',code=>{
   if(processes.get(t.id)!==p)return;
   if(t.status==='stopping')finish('interrupted','Stopped. Changes are preserved.');
   else failure('Pi exited before completing'+(code===null?'.':' (code '+code+').'));
   clearTimeout(p.timer);processes.delete(t.id);
  });
  return p;
 }
 function send(p,type,extra={}){
  const cmd=id();p.child.stdin.write(JSON.stringify({id:cmd,type,...extra})+'\n');return cmd;
 }
 function prompt(key,message){
  const t=find(key);workspaceContext(key);live(t);
  if(t.handedOff)invalid('Return control from the Pi terminal first.',409);
  if(t.archived)invalid('Restore the workspace before starting Pi.',409);
  if(typeof message!=='string'||!message.trim()||message.length>24_000)invalid('Enter a task prompt (max 24,000 characters).');
  const p=processFor(t);p.error=null;t.status='starting';publish(t,'user',message.trim());
  p.prompt=send(p,'prompt',{message:message.trim()});
  p.timer=setTimeout(()=>{t.status='stopping';publish(t,'state','Run timed out; stopping Pi.');p.child.kill('SIGTERM');setTimeout(()=>p.child.kill('SIGKILL'),2000).unref();},timeoutMs);
  p.timer.unref();return view(t);
 }
 function abort(key){
  const t=find(key),p=processes.get(key);if(!p||!['starting','running'].includes(t.status))invalid('No run to stop.',409);
  t.status='stopping';publish(t,'state','Stop requested.');p.abort=send(p,'abort');
  clearTimeout(p.timer);p.timer=setTimeout(()=>{p.child.kill('SIGTERM');setTimeout(()=>p.child.kill('SIGKILL'),1500).unref();},4500);p.timer.unref();
  return view(t);
 }

 async function handoff(key){
  const t=find(key);workspaceContext(key);live(t);
  if(t.archived)invalid('Restore the workspace before handing off Pi.',409);
  if(handoffs.has(key))invalid('Handoff already in progress.',409);
  const dir=join(sessions,t.id);
  const files=existsSync(dir)?readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&f.name.endsWith('.jsonl')).map(f=>join(dir,f.name)).sort((a,b)=>statSync(b).mtimeMs-statSync(a).mtimeMs):[];
  if(!files.length)invalid('Run Pi in this workspace before handing off its conversation.',409);
  handoffs.add(key);t.handedOff=true;publish(t,'state','Pi conversation reserved for the human terminal.');
  const p=processes.get(key);
  try{if(p){
   try{await new Promise((ok,fail)=>{const timer=setTimeout(()=>{p.child.kill('SIGKILL');fail(Error('Pi did not exit cleanly. Try again once it exits.'));},3000);p.child.once('close',()=>{clearTimeout(timer);ok();});p.child.stdin.end();});}
   catch(e){t.handedOff=false;publish(t,'diagnostic',e.message);throw e;}
  }
  return {workspace:view(t),session:files[0],cwd:t.path};
  }finally{handoffs.delete(key);}
 }
 function returnControl(key){
  if(handoffs.has(key))invalid('Wait for terminal handoff to finish.',409);
  const t=find(key);workspaceContext(key);t.handedOff=false;publish(t,'state','Control returned to the ADE.');return view(t);
 }
 function archiveMany(keys,value,allowUnchanged=false){
  validateArchiveBatch(keys,value);
  const selected=keys.map(find);
  const next=new Map(),at=now(),message=value?'Workspace archived. Files and Git branch were kept.':'Workspace restored.';
  for(const t of selected){
   if(active.has(t.status)||t.handedOff||handoffs.has(t.id))
    invalid('工作区「'+t.title+'」仍在运行或由终端接管；本次未改动任何工作区。',409);
   if(Boolean(t.archived)===value){
    if(!allowUnchanged)invalid('工作区「'+t.title+'」的归档状态已变化；请重新选择。',409);
    continue;
   }
   if(!value)workspaceContext(t.id);
   const {entry,events,updated}=eventRecord(t,'state',message,at);
   next.set(t.id,{entry,state:{archived:value,events,updated}});
  }
  const views=selected.map(t=>view(next.has(t.id)?{...t,...next.get(t.id).state}:t));
  if(next.size){
   // Persist all states together before touching live task objects or notifying listeners.
   save(tasks.map(t=>next.has(t.id)?{...t,...next.get(t.id).state}:t));
   for(const t of selected)if(next.has(t.id))Object.assign(t,next.get(t.id).state);
   const notify=(fn,...args)=>{try{fn(...args);}catch{/* a closed subscriber cannot invalidate persisted state */}};
   selected.forEach((t,index)=>{
    if(next.has(t.id))for(const fn of watchers.get(t.id)??[])notify(fn,next.get(t.id).entry,views[index]);
   });
   for(const fn of globalWatchers)notify(fn,views[0]);
  }
  return views;
 }
 function archive(key,value){return archiveMany([key],value,true)[0];}
 function updateCard(key,body){
  const t=find(key),result=cards.update(t.id,body),w=view(t);
  if(result.changed)for(const fn of globalWatchers)fn(w);
  return w;
 }
 function watch(key,fn){const t=find(key);if(!watchers.has(key))watchers.set(key,new Set());const group=watchers.get(key);group.add(fn);return ()=>{group.delete(fn);if(!group.size)watchers.delete(key);};}
 return {root,home,name:basename(root),workspaceContext,watchAll(fn){globalWatchers.add(fn);return ()=>globalWatchers.delete(fn);},list,create,review,commit,prompt,abort,handoff,returnControl,archive,archiveMany,updateCard,watch,detail:key=>{const t=find(key);return {workspace:view(t),events:t.events.slice()};},close:()=>{for(const p of processes.values()){p.child.stdin.end();p.child.kill('SIGTERM');}}};
}
