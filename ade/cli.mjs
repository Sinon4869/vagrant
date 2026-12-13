import process from 'node:process';
import {spawnSync} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function cli(argv,{url='http://127.0.0.1:4312',print=console.log,run=spawnSync}={}){
 const base=new URL(url);
 if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw Error('Use a local 127.0.0.1 HTTP URL (an SSH local tunnel also works).');
 const [command,id,...extra]=argv;
 if(!command||['help','--help','-h'].includes(command)){
  print('Vagrant ADE CLI: repos | list | create TITLE [REF] [REPO-ID] | status ID | archive-batch ID [ID ...] | restore-batch ID [ID ...] | card ID | card-set ID REVISION STAGE NOTE [--pin|--unpin] | diff ID | prompt ID MESSAGE | stop ID | commit ID STAMP [--verified] MESSAGE | check ID | test ID LABEL -- PROGRAM [ARG ...]');return;
 }
 const state=await get('/api/state');
 async function get(path,body){
  const response=await fetch(new URL(path,base),{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json','X-ADE-Token':state.key,'Origin':base.origin}}),redirect:'error',signal:AbortSignal.timeout(22000)});
  const json=await response.json();if(!response.ok)throw Error(json.error??('HTTP '+response.status));return json;
 }
 if(command==='repos'){print(state.repositories??[]);return;}
 if(command==='list'){print(state.workspaces);return;}
 if(command==='create'){if(!id)throw Error('Usage: create TITLE [REF] [REPO-ID]');print(await get('/api/workspaces',{title:id,ref:extra[0]??'HEAD',repo:extra[1]}));return;}
 if(['archive-batch','restore-batch'].includes(command)){
  const ids=[id,...extra];
  if(ids.length>30||ids.some(key=>typeof key!=='string'||!/^[a-f0-9]{16}$/.test(key))||new Set(ids).size!==ids.length)
   throw Error('Supply 1–30 different workspace IDs from the same repository.');
  print((await get('/api/workspaces/archive-batch',{ids,archived:command==='archive-batch'})).workspaces);return;
 }
 if(!/^[a-f0-9]{16}$/.test(id??''))throw Error('Supply a 16-character workspace ID from list.');
 const prefix='/api/workspaces/'+id;
 if(command==='status'){print(await get(prefix));return;}
 if(command==='card'){print(await get(prefix+'/card'));return;}
 if(command==='card-set'){
  const [rev,stage,note,pin]=extra;
  if(extra.length<3||extra.length>4||!/^\d+$/.test(rev)||!Number.isSafeInteger(Number(rev))||
   (pin!==undefined&&!['--pin','--unpin'].includes(pin)))
   throw Error('Usage: card-set ID REVISION STAGE NOTE [--pin|--unpin]. Read the current revision with card ID.');
  const workspace=await get(prefix+'/card',{revision:Number(rev),stage,note,...(pin!==undefined?{pinned:pin==='--pin'}:{})});
  print(workspace.card);return;
 }
 if(command==='diff'){const d=await get(prefix+'/diff');print(d.diff);print('Review stamp: '+d.stamp);return;}
 if(command==='prompt'){const message=extra.join(' ');if(!message)throw Error('Type a prompt.');print(await get(prefix+'/prompt',{message}));return;}
 if(command==='check'){
  const {tree}=await get(prefix+'/diff'),result=await get(prefix+'/evidence',{action:'run-git-check',tree});
  print(result.git);return result.git.status==='pass'?0:1;
 }
 if(command==='test'){
  const [label,separator,program,...args]=extra;
  if(!label||separator!=='--'||!program||program.startsWith('-'))throw Error('Usage: test ID LABEL -- PROGRAM [ARG ...]');
  const endpoint=prefix+'/evidence',stamp=await get(prefix+'/diff');
  const job=await get(endpoint,{action:'begin-project',tree:stamp.tree,label});
  let finished=false;
  try{
   if(!isAbsolute(job.path)||!Number.isInteger(job.timeoutSeconds)||job.timeoutSeconds<1||job.timeoutSeconds>600)throw Error('Bad local test configuration.');
   // Run only the operator's explicitly supplied command, on this computer, with no shell expansion.
   const result=run(program,args,{cwd:job.path,stdio:'inherit',shell:false,timeout:job.timeoutSeconds*1000,killSignal:'SIGKILL'});
   if(result.error||result.status===null)throw Error('Project test did not finish ('+(result.error?.code??result.signal??'unknown')+'). No result recorded.');
   const saved=await get(endpoint,{action:'finish-project',ticket:job.ticket,exitCode:result.status});
   finished=true;print(saved.project);return result.status;
  }finally{
   if(!finished)await get(endpoint,{action:'cancel-project',ticket:job.ticket}).catch(()=>{});
  }
 }
 if(command==='stop'){print(await get(prefix+'/abort',{}));return;}
 if(command==='commit'){
  const [stamp,...words]=extra,verification=words[0]==='--verified'?(words.shift(),'required'):'skip';
  if(!/^[a-f0-9]{64}$/.test(stamp??'')||!words.length)throw Error('Inspect the diff, then pass its review stamp and a commit message.');
  print(await get(prefix+'/commit',{stamp,verification,message:words.join(' ')}));return;
 }
 throw Error('Unknown command. Run help.');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)try{const status=await cli(process.argv.slice(2),{url:process.env.VAGRANT_ADE_URL??'http://127.0.0.1:4312',print:x=>console.log(typeof x==='string'?x:JSON.stringify(x,null,2))});if(Number.isInteger(status))process.exitCode=status;}catch(e){console.error(e.message);process.exitCode=1;}
