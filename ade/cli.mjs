import process from 'node:process';
import {pathToFileURL} from 'node:url';

export async function cli(argv,{url='http://127.0.0.1:4312',print=console.log}={}){
 const base=new URL(url);
 if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw Error('Use a local 127.0.0.1 HTTP URL (an SSH local tunnel also works).');
 const [command,id,...extra]=argv;
 if(!command||['help','--help','-h'].includes(command)){
  print('Vagrant ADE CLI: repos | list | create TITLE [REF] [REPO-ID] | status ID | diff ID | prompt ID MESSAGE | stop ID | commit ID STAMP MESSAGE');return;
 }
 const state=await get('/api/state');
 async function get(path,body){
  const response=await fetch(new URL(path,base),{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json','X-ADE-Token':state.key,'Origin':base.origin}}),redirect:'error',signal:AbortSignal.timeout(22000)});
  const json=await response.json();if(!response.ok)throw Error(json.error??('HTTP '+response.status));return json;
 }
 if(command==='repos'){print(state.repositories??[]);return;}
 if(command==='list'){print(state.workspaces);return;}
 if(command==='create'){if(!id)throw Error('Usage: create TITLE [REF] [REPO-ID]');print(await get('/api/workspaces',{title:id,ref:extra[0]??'HEAD',repo:extra[1]}));return;}
 if(!/^[a-f0-9]{16}$/.test(id??''))throw Error('Supply a 16-character workspace ID from list.');
 const prefix='/api/workspaces/'+id;
 if(command==='status'){print(await get(prefix));return;}
 if(command==='diff'){const d=await get(prefix+'/diff');print(d.diff);print('Review stamp: '+d.stamp);return;}
 if(command==='prompt'){const message=extra.join(' ');if(!message)throw Error('Type a prompt.');print(await get(prefix+'/prompt',{message}));return;}
 if(command==='stop'){print(await get(prefix+'/abort',{}));return;}
 if(command==='commit'){const [stamp,...words]=extra;if(!/^[a-f0-9]{64}$/.test(stamp??'')||!words.length)throw Error('Inspect the diff, then pass its review stamp and a commit message.');print(await get(prefix+'/commit',{stamp,message:words.join(' ')}));return;}
 throw Error('Unknown command. Run help.');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)try{await cli(process.argv.slice(2),{url:process.env.VAGRANT_ADE_URL??'http://127.0.0.1:4312',print:x=>console.log(typeof x==='string'?x:JSON.stringify(x,null,2))});}catch(e){console.error(e.message);process.exitCode=1;}
