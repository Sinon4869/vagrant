import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {git} from './runtime.mjs';
import {parsePatchLines} from './web/review-patch.mjs';

const runFile=promisify(execFile);
const active=new Set(['starting','running','stopping']);
const stampOk=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hashOk=x=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
const MAX_NOTES=1500, MAX_WORKSPACE_NOTES=120, MAX_PATCH_NOTES=40, MAX_NOTE=1200;
function fail(message,status=400){throw Object.assign(new Error(message),{status});}

// Accept only GitHub.com origins, not arbitrary URLs, from local Git configuration.
export function parseGitHubRemote(origin){
 if(typeof origin!=='string')return null;
 const match=/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+)\/([^/]+)\/?$/i.exec(origin.trim());
 if(!match)return null;
 const [,owner,tail]=match,repo=tail.replace(/\.git$/i,'');
 if(!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(owner)||!/^[a-z0-9_.-]{1,100}$/i.test(repo)||repo==='.'||repo==='..')return null;
 return {owner,repo,slug:owner+'/'+repo};
}
function readGitHubOrigin(root){
 try{
  const urls=git(root,['remote','get-url','--all','origin']).trim().split('\n');
  return urls.length===1?parseGitHubRemote(urls[0]):null;
 }catch{return null;}
}
const cleanLine=(value,max)=>String(value??'').replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim().slice(0,max).trimEnd();
const ghString=(value,max)=>typeof value==='string'?cleanLine(value,max):'';
function ghView(data,{slug},kind,number){
 if(!data||data.number!==number||typeof data.title!=='string'||!['open','closed'].includes(data.state))
  fail('GitHub returned an unexpected result.',502);
 if(kind==='issue'&&data.pull_request)fail('This number belongs to a pull request. Select PR and try again.',404);
 const ref=kind==='pr';
 return {kind,number,title:ghString(data.title,400),author:ghString(data.user?.login,100),
  state:ref&&data.merged===true?'merged':data.state,url:'https://github.com/'+slug+(ref?'/pull/':'/issues/')+number,
  ...(ref?{draft:data.draft===true,base:ghString(data.base?.ref,160),head:ghString(data.head?.ref,160)}:{})};
}

const CI_PAGE=30;
const githubSha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const knownRunStatus=new Set(['queued','in_progress','requested','waiting','pending','completed']);
const knownConclusion=new Set(['success','failure','neutral','cancelled','skipped','timed_out','action_required','stale','startup_failure']);
function checkedSource(data,kind,head){
 const run=kind==='checks',items=run?data?.check_runs:data?.statuses;
 if(!Array.isArray(items)||!Number.isSafeInteger(data.total_count)||data.total_count<items.length||
   (!run&&data.sha!==head))return {availability:'invalid',total:null,limited:false,rows:[]};
 const rows=[];
 for(const item of items.slice(0,CI_PAGE)){
  if(run?item?.head_sha!==head:!item)continue;
  const name=ghString(run?item.name:item.context,150);
  if(!name)continue;
  const status=run?(knownRunStatus.has(item.status)?item.status:'unknown'):
   (['success','failure','pending','error'].includes(item.state)?item.state:'unknown');
  const conclusion=run&&status==='completed'?(knownConclusion.has(item.conclusion)?item.conclusion:'unknown'):null;
  rows.push({name,status,conclusion,...(run?{app:ghString(item.app?.slug,80)}:{})});
 }
 return {availability:'available',total:data.total_count,limited:data.total_count>rows.length,rows};
}

function readChanges(path,from,to){
 const entries=git(path,['diff','--no-ext-diff','--no-textconv','--no-renames','--name-status','-z',from,to,'--']).split('\0');
 if(entries.at(-1)==='')entries.pop();
 const files=[];
 for(let i=0;i<entries.length;i+=2)if(entries[i+1])files.push({status:entries[i],path:entries[i+1]});
 return files;
}
const displayPath=path=>/[\p{Cc}\p{Cf}`]/u.test(path)?JSON.stringify(path).replace(/[\p{Cf}`]/gu,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')):path;
function makeDraft(workspace,patch){
 const compare=readChanges(workspace.path,workspace.base,patch.tree);
 const title=cleanLine(workspace.title,160)||'Update workspace';
 const summary=title.replace(/[!#&()*+.<>@[\]\\_`|~]/g,'\\$&');
 const details=compare.slice(0,40).map(x=>x.status+'  '+displayPath(x.path).slice(0,500));
 if(compare.length>40)details.push('… '+(compare.length-40)+' more');
 const pending=Boolean(patch.summary);
 const prBody=[
  '## Summary','',summary,'',
  '## Changed files','',
  ...(compare.length?['```text',...details,'```']:['No changes relative to the workspace base.']),
  '','Workspace base: '+workspace.base.slice(0,12),
  ...(pending?['This list includes the current uncommitted review snapshot.']:[]),
  '','## Verification','','- [ ] Add the checks you ran.',
 ].join('\n');
 return {commitMessage:pending?title:'',prTitle:title,prBody,changedFiles:compare.length,includesUncommitted:pending};
}

export function createReviewTools({runtime,home,ghBin='gh',execute=runFile}){
 const stateFile=join(home,'review-notes.json');
 let notes;
 try{
  notes=JSON.parse(readFileSync(stateFile,'utf8'));
  if(!Array.isArray(notes))throw Error('Invalid data.');
 }catch(err){
  if(err.code!=='ENOENT')throw Error('Could not read local review notes.');
  notes=[];
 }
 function replaceNotes(next){
  const tmp=stateFile+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{
   writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
   renameSync(tmp,stateFile);
   notes=next;
  }finally{rmSync(tmp,{force:true});}
 }
 function reviewStamp(id,workspace,stamp){
  if(active.has(workspace.status)||workspace.handedOff)fail('Wait for Pi to finish and return control before using the review snapshot.',409);
  if(!stampOk(stamp))fail('Open a current review snapshot first.',400);
  const patch=runtime.review(id);
  if(stamp!==patch.stamp)fail('Changes moved since review. Refresh the diff and try again.',409);
  return patch;
 }
 let githubRunning=false;
 function workspaceRemote(id){
  try{return readGitHubOrigin(runtime.workspaceContext?.(id).root??runtime.root);}
  catch{return null;}
 }
 async function lookup(id,body,withChecks=false){
  if(!['issue','pr'].includes(body.kind)||!Number.isInteger(body.number)||body.number<1||body.number>2_147_483_647||
   (withChecks&&body.kind!=='pr'))fail('Enter a valid pull request or issue number.');
  const repo=workspaceRemote(id);
  if(!repo)fail('Set one GitHub.com fetch URL for the local origin remote first.',409);
  if(githubRunning)fail('Another GitHub lookup is in progress.',409);
  const env={...process.env,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',
   GH_NO_EXTENSION_UPDATE_NOTIFIER:'1',GH_PAGER:'cat',NO_COLOR:'1'};
  delete env.GH_DEBUG;
  const prefix='/repos/'+repo.slug;
  async function get(path){
   // Only checked metadata from the explicit origin goes to GitHub. No prompt or local diff.
   const {stdout}=await execute(ghBin,['api','--hostname','github.com','--method','GET',prefix+path],
    {cwd:home,env,encoding:'utf8',timeout:12000,maxBuffer:1024*1024,windowsHide:true});
   try{return JSON.parse(stdout);}catch{fail('GitHub returned unreadable metadata.',502);}
  }
  githubRunning=true;
  try{
   const data=await get('/'+(body.kind==='pr'?'pulls':'issues')+'/'+body.number);
   const item=ghView(data,repo,body.kind,body.number);
   if(!withChecks)return item;
   const head=data.head?.sha;
   if(!githubSha(head))fail('GitHub did not return a valid PR head commit.',502);
   // The SHA comes from this fresh PR response, never from the submitted form.
   const commit='/commits/'+head;
   const sources=await Promise.allSettled([
    get(commit+'/check-runs?filter=latest&per_page='+CI_PAGE),
    get(commit+'/status?per_page='+CI_PAGE),
   ]);
   if(workspaceRemote(id)?.slug!==repo.slug)fail('The workspace origin changed. Refresh and look up the pull request again.',409);
   const read=(index,kind)=>sources[index].status==='fulfilled'?checkedSource(sources[index].value,kind,head):
    {availability:'unavailable',total:null,limited:false,rows:[]};
   let localHead=null,relation='unknown';
   try{
    const patch=runtime.review(id);
    if(hashOk(patch.head)){
     localHead=patch.head;
     relation=localHead!==head?'different':patch.summary?'dirty':'same';
    }
   }catch{}
   const sourceRepo=ghString(data.head?.repo?.full_name,140).toLowerCase();
   return {item,head,localHead,relation,fork:sourceRepo?sourceRepo!==repo.slug.toLowerCase():null,
    checkedAt:new Date().toISOString(),checks:read(0,'checks'),statuses:read(1,'statuses')};
  }catch(err){
   if(err.status)throw err;
   if(err.code==='ENOENT')fail('Install the GitHub CLI and sign in to look up GitHub items.',501);
   if(err.killed)fail('GitHub did not respond in time.',504);
   if(/HTTP 404\b/.test(err.stderr??''))fail('GitHub item not found, or the CLI cannot access it.',404);
   fail('GitHub lookup failed. Check the CLI sign-in and repository access.',502);
  }finally{githubRunning=false;}
 }

 async function action(id,body){
  const {workspace}=runtime.detail(id);
  if(!body||typeof body!=='object'||Array.isArray(body))fail('Expected a review action.');
  const own=notes.filter(note=>note.workspaceId===id);
  switch(body.action){
   case 'list':
    return {notes:own,github:workspaceRemote(id)};
   case 'add':{
    if(!Number.isInteger(body.row)||body.row<0||body.row>=15000)fail('Select a line in the review diff.');
    const message=typeof body.message==='string'?body.message.trim():'';
    if(!message||message.length>MAX_NOTE||/\x00/.test(message))fail('Enter a note of up to '+MAX_NOTE+' characters.');
    const patch=reviewStamp(id,workspace,body.stamp);
    const anchor=parsePatchLines(patch.diff)[body.row];
    if(!anchor)fail('Select a changed line or a surrounding line in a diff hunk.');
    if(notes.length>=MAX_NOTES||own.length>=MAX_WORKSPACE_NOTES||own.filter(n=>n.stamp===patch.stamp).length>=MAX_PATCH_NOTES)
     fail('Review note limit reached. Delete an older note to add another.',409);
    const note={id:randomBytes(8).toString('hex'),workspaceId:id,stamp:patch.stamp,anchor,message,createdAt:new Date().toISOString()};
    replaceNotes([...notes,note]);
    return {note};
   }
   case 'remove':{
    if(!stampOk(body.stamp)||typeof body.noteId!=='string'||!/^[a-f0-9]{16}$/.test(body.noteId))fail('Select a valid review note.');
    const note=own.find(n=>n.id===body.noteId&&n.stamp===body.stamp);
    if(!note)fail('Review note not found.',404);
    replaceNotes(notes.filter(n=>n!==note));
    return {removed:note.id};
   }
   case 'draft':{
    const patch=reviewStamp(id,workspace,body.stamp);
    if(!hashOk(workspace.base)||!hashOk(patch.tree))fail('A valid Git base and review tree are required.',409);
    return makeDraft({...workspace,path:runtime.workspaceContext?.(id).path??workspace.path},patch);
   }
   case 'github':return lookup(id,body);
   case 'github-checks':return lookup(id,body,true);
   default:fail('Unknown review action.');
  }
 }
 return {action};
}
