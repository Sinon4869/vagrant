import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,readFileSync,renameSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createRuntime,git} from '../runtime.mjs';
import {createPortfolio} from '../portfolio.mjs';
import {serve} from '../server.mjs';

const execute=promisify(execFile);
const pi=fileURLToPath(new URL('./fake-pi.mjs',import.meta.url));
const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function init(path){
 mkdirSync(path);git(path,['init','-qb','main']);git(path,['config','user.name','Fixture']);
 git(path,['config','user.email','fixture@example.invalid']);
 writeFileSync(join(path,'README.md'),'fixture\n');git(path,['add','.']);git(path,['commit','-qm','base']);
}
async function until(check){
 for(let i=0;i<100;i++){if(await check())return;await delay(30);}
 assert.fail('Fixture did not reach the expected state.');
}

test('batch archives and restores atomically; failures leave worktrees, notes and live state intact',async t=>{
 const root=mkdtempSync(join(tmpdir(),'vagrant-batch-')),repo=join(root,'repo'),home=join(root,'state');
 init(repo);let runtime=createRuntime({root:repo,home,pi});
 t.after(()=>{runtime.close();rmSync(root,{force:true,recursive:true});});
 const one=runtime.create('One'),two=runtime.create('Two'),ids=[one.id,two.id];
 writeFileSync(join(one.path,'work.txt'),'uncommitted draft\n');
 runtime.updateCard(one.id,{revision:0,note:'Keep the handoff note',stage:'in-review'});
 runtime.prompt(two.id,'slow');
 assert.throws(()=>runtime.archiveMany(ids,true),{status:409});
 assert.equal(runtime.detail(one.id).workspace.archived,false);
 runtime.abort(two.id);await until(()=>!['running','starting','stopping'].includes(runtime.detail(two.id).workspace.status));
 runtime.prompt(two.id,'handoff fixture');await until(()=>runtime.detail(two.id).workspace.status==='review');
 await runtime.handoff(two.id);
 assert.throws(()=>runtime.archiveMany(ids,true),{status:409});
 assert.equal(runtime.detail(one.id).workspace.archived,false);
 runtime.returnControl(two.id);
 const snapshot=runtime.review(one.id),history=runtime.detail(two.id).events;
 let writes=0,seen=[];
 const stop=runtime.watchAll(()=>{writes++;seen=runtime.list().map(w=>w.archived);});
 for(const bad of [[],[one.id,one.id],[one.id,'bad'],Array(31).fill(one.id)])
  assert.throws(()=>runtime.archiveMany(bad,true),{status:400});
 assert.throws(()=>runtime.archiveMany([one.id,'f'.repeat(16)],true),{status:404});
 const state=join(home,'state.json'),backup=state+'.fixture-backup';
 renameSync(state,backup);mkdirSync(state);
 try{
  assert.throws(()=>runtime.archiveMany(ids,true));
  assert.deepEqual(runtime.list().map(w=>w.archived),[false,false]);assert.equal(writes,0);
 }finally{rmdirSync(state);renameSync(backup,state);}
 assert.deepEqual(runtime.archiveMany(ids,true).map(w=>w.archived),[true,true]);
 assert.equal(writes,1);assert.deepEqual(seen,[true,true]);
 assert.throws(()=>runtime.archiveMany(ids,true),{status:409},'stale batch confirmations fail closed');
 const moved=two.path+'.fixture-moved';
 renameSync(two.path,moved);
 try{assert.throws(()=>runtime.archiveMany(ids,false),{status:409});assert.deepEqual(runtime.list().map(w=>w.archived),[true,true]);}
 finally{renameSync(moved,two.path);}
 assert.deepEqual(runtime.archiveMany(ids,false).map(w=>w.archived),[false,false]);
 assert.equal(writes,2);assert.deepEqual(seen,[false,false]);stop();
 assert.equal(runtime.review(one.id).stamp,snapshot.stamp);
 assert.equal(git(one.path,['rev-parse','--abbrev-ref','HEAD']).trim(),one.branch);
 assert.equal(readFileSync(join(one.path,'work.txt'),'utf8'),'uncommitted draft\n');
 assert.equal(runtime.detail(one.id).workspace.card.note,'Keep the handoff note');
 assert.deepEqual(runtime.detail(two.id).events.slice(0,history.length),history);
 runtime.close();runtime=createRuntime({root:repo,home,pi});
 assert.deepEqual(runtime.list().map(w=>w.archived),[false,false]);
});

test('batch API and CLI reject mixed repositories and active human terminals before mutating',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'vagrant-batch-api-')),a=join(dir,'one'),b=join(dir,'two'),home=join(dir,'state');
 init(a);init(b);
 const runtime=createPortfolio({paths:[a,b],home,pi});
 const [one,two]=runtime.choices();
 const x=runtime.create('X','HEAD',one.id),y=runtime.create('Y','HEAD',one.id),z=runtime.create('Z','HEAD',two.id);
 const server=serve(runtime,0,{home});await once(server,'listening');
 t.after(()=>{runtime.close();server.closeAllConnections();server.close();rmSync(dir,{force:true,recursive:true});});
 const origin='http://127.0.0.1:'+server.address().port;
 const {key}=await fetch(origin+'/api/state').then(r=>r.json());
 const post=(route,body,token=key)=>fetch(origin+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-ADE-Token':token},body:JSON.stringify(body)});
 const route='/api/workspaces/archive-batch',req=(ids,archived=true)=>post(route,{ids,archived});
 assert.equal((await post(route,{ids:[x.id,y.id],archived:true},'')).status,403);
 assert.equal((await req([x.id,z.id])).status,409);
 assert.equal(runtime.detail(x.id).workspace.archived,false);
 const term='/api/workspaces/'+y.id+'/terminal/';
 const opened=await post(term+'open',{});assert.equal(opened.status,201);
 const {session}=await opened.json();
 assert.equal((await req([x.id,y.id])).status,409);
 assert.equal(runtime.detail(x.id).workspace.archived,false);
 await post(term+'stop',{session});
 await until(async()=>((await (await post(term+'read',{session,after:0})).json()).status)==='closed');
 const run=(...args)=>execute(process.execPath,[cli,...args],{timeout:4500,env:{...process.env,VAGRANT_ADE_URL:origin}});
 const archived=JSON.parse((await run('archive-batch',x.id,y.id)).stdout);
 assert.deepEqual(archived.map(row=>row.archived),[true,true]);assert.equal(runtime.detail(z.id).workspace.archived,false);
 assert.equal((await post(term+'open',{})).status,409);
 const restored=JSON.parse((await run('restore-batch',x.id,y.id)).stdout);
 assert.deepEqual(restored.map(row=>row.archived),[false,false]);
});
