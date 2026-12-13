import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createPortfolio} from '../portfolio.mjs';
import {git} from '../runtime.mjs';
import {serve} from '../server.mjs';

const execute=promisify(execFile);
const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
function init(path){
 mkdirSync(path);
 git(path,['init','-q','-b','main']);git(path,['config','user.name','Fixture']);git(path,['config','user.email','fixture@example.invalid']);
 writeFileSync(join(path,'README.md'),'baseline\n');git(path,['add','.']);git(path,['commit','-qm','init']);
}

test('work card edits bind revisions, survive restart, and leave Git and Pi history untouched',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'vagrant-card-')),one=join(dir,'one'),two=join(dir,'two'),home=join(dir,'state');
 init(one);init(two);const paths=[one,two];
 let portfolio=createPortfolio({paths,home});
 t.after(()=>{portfolio.close();rmSync(dir,{force:true,recursive:true});});
 const [first,second]=portfolio.choices();
 const a=portfolio.create('A','HEAD',first.id),b=portfolio.create('B','HEAD',second.id);
 const original=portfolio.detail(a.id),bOriginal=portfolio.detail(b.id),patch=portfolio.review(a.id),updates=[];
 assert.deepEqual(original.workspace.card,{revision:0,stage:'todo',note:'',pinned:false,updatedAt:null});
 const off=portfolio.watchAll(w=>updates.push(w));
 const updated=portfolio.updateCard(a.id,{revision:0,stage:'blocked',note:' awaiting review\r\nbring logs ',pinned:true});
 assert.deepEqual({...updated.card,updatedAt:null},{revision:1,stage:'blocked',note:'awaiting review\nbring logs',pinned:true,updatedAt:null});
 assert.equal(updates.length,1);assert.equal(updates[0].id,a.id);
 assert.equal((statSync(join(home,first.id,'work-cards',a.id+'.json')).mode&0o777),0o600);
 assert.equal(portfolio.updateCard(a.id,{revision:1,pinned:true}).card.revision,1);
 assert.equal(updates.length,1,'idempotent saves do not broadcast changes');
 assert.throws(()=>portfolio.updateCard(a.id,{revision:0,note:'stale'}),{status:409});
 for(const body of [{revision:1,stage:'other'},{revision:1,note:'\u0000'},{revision:1,note:'x'.repeat(1001)},
  {revision:1,pinned:'true'},{revision:1},{revision:1,stage:'todo',job:'prompt me'}])assert.throws(()=>portfolio.updateCard(a.id,body),{status:400});
 assert.deepEqual(portfolio.detail(a.id).events,original.events);
 assert.deepEqual(portfolio.detail(b.id),bOriginal);
 assert.equal(portfolio.review(a.id).stamp,patch.stamp);
 assert.equal(portfolio.detail(a.id).workspace.status,original.workspace.status);
 off();portfolio.close();portfolio=createPortfolio({paths,home});
 assert.deepEqual(portfolio.detail(a.id).workspace.card,updated.card);
 assert.equal(portfolio.archive(a.id,true).card.pinned,true);
 assert.equal(portfolio.archive(a.id,false).card.note,updated.card.note);
});

test('CLI and protected HTTP edit the same work card; stale revision cannot overwrite',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'vagrant-card-http-')),root=join(dir,'repo'),home=join(dir,'state');
 init(root);const rt=createPortfolio({paths:[root],home}),w=rt.create('Shared checkpoint');
 const server=serve(rt,0,{home,enableTerminal:false});await once(server,'listening');
 t.after(()=>{rt.close();server.closeAllConnections();server.close();rmSync(dir,{force:true,recursive:true});});
 const origin='http://127.0.0.1:'+server.address().port;
 const run=(...args)=>execute(process.execPath,[cli,...args],{timeout:4500,env:{...process.env,VAGRANT_ADE_URL:origin}});
 const route=origin+'/api/workspaces/'+w.id+'/card';
 const {key}=await fetch(origin+'/api/state').then(r=>r.json());
 const post=(data,token=key,source=origin)=>fetch(route,{method:'POST',headers:{Origin:source,'Content-Type':'application/json','X-ADE-Token':token},body:JSON.stringify(data)});
 assert.equal(JSON.parse((await run('card',w.id)).stdout).revision,0);
 assert.equal((await post({revision:0,stage:'blocked'},'')).status,403);
 assert.equal((await post({revision:0,stage:'blocked'},key,'http://outside.invalid')).status,403);
 const first=JSON.parse((await run('card-set',w.id,'0','in-progress','Working through fixture','--pin')).stdout);
 assert.equal(first.revision,1);assert.equal(first.pinned,true);
 assert.equal((await post({revision:0,note:'stale view'})).status,409);
 const second=await post({revision:1,note:'Human handoff',stage:'in-review'});
 assert.equal(second.status,200);assert.equal((await second.json()).card.revision,2);
 await assert.rejects(run('card-set',w.id,'1','completed','too old'),/changed/);
 const now=await fetch(route).then(r=>r.json());
 assert.equal(now.stage,'in-review');assert.equal(now.note,'Human handoff');assert.equal(now.pinned,true);
});
