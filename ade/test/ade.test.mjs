import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRuntime,git} from '../runtime.mjs';
import {serve} from '../server.mjs';
const fake=fileURLToPath(new URL('./fake-pi.mjs',import.meta.url));
function fixture(t){
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-ade-'));const root=join(tmp,'repo'),home=join(tmp,'data');mkdirSync(root);
 git(root,['init','-q','-b','main']);git(root,['config','user.name','Test']);git(root,['config','user.email','test@example.invalid']);
 writeFileSync(join(root,'README.md'),'original\n');git(root,['add','README.md']);git(root,['commit','-qm','fixture']);
 const opt={root,home,pi:fake};const runtimes=[];const open=(extra={})=>{const r=createRuntime({...opt,...extra});runtimes.push(r);return r;};
 t.after(()=>{for(const r of runtimes)r.close();rmSync(tmp,{recursive:true,force:true});});return {root,home,open};
}
async function state(rt,id,status){for(let i=0;i<100;i++){if(rt.detail(id).workspace.status===status)return;await new Promise(r=>setTimeout(r,30));}assert.fail(JSON.stringify(rt.detail(id)));}
test('parallel tasks write to separate worktrees; review commits only exact snapshot',async t=>{
 const {root,open}=fixture(t),r=open();const a=r.create('Alpha','main'),b=r.create('Beta','main');assert.notEqual(a.branch,b.branch);
 r.prompt(a.id,'alpha');r.prompt(b.id,'beta');await Promise.all([state(r,a.id,'review'),state(r,b.id,'review')]);
 assert.match(r.review(a.id).diff,/\+alpha/);assert.match(r.review(b.id).diff,/\+beta/);
 assert.equal(git(root,['status','--short']),'');const prior=r.review(a.id);writeFileSync(join(a.path,'generated.txt'),'changed\n');
 assert.throws(()=>r.commit(a.id,{stamp:prior.stamp,message:'docs: add alpha'}),{status:409});
 assert.equal(git(a.path,['diff','--cached','--name-only']),'');
 const hash=r.commit(a.id,{stamp:r.review(a.id).stamp,message:'docs: add alpha'});
 assert.equal(git(a.path,['show',hash+':generated.txt']),'changed\n');assert.notEqual(git(root,['rev-parse','HEAD']).trim(),hash);
 assert.equal(r.review(a.id).summary,'');
});
test('stop, persisted history, same Pi session on restart, and provider errors',async t=>{
 const {home,open}=fixture(t),r=open();const w=r.create('Report');
 r.prompt(w.id,'slow');await state(r,w.id,'running');r.abort(w.id);await state(r,w.id,'interrupted');
 r.prompt(w.id,'first');await state(r,w.id,'review');r.close();
 const second=open();assert.match(second.detail(w.id).events.map(x=>x.text).join(' '),/done first/);
 second.prompt(w.id,'second');await state(second,w.id,'review');
 const dir=join(home,'sessions',w.id);assert.deepEqual(readdirSync(dir),['fixture.jsonl']);assert.equal(readFileSync(join(dir,'fixture.jsonl'),'utf8'),'first\nsecond\n');
 second.prompt(w.id,'fail');await state(second,w.id,'failed');assert.match(second.detail(w.id).events.at(-1).text,/provider failed/);
});
test('archives without deleting worktree and blocks secret-like files from review',async t=>{
 const {open}=fixture(t),r=open(),w=r.create('Archive');
 assert.equal(r.archive(w.id,true).archived,true);
 assert.throws(()=>r.prompt(w.id,'not while archived'),{status:409});
 assert.equal(readFileSync(join(w.path,'README.md'),'utf8'),'original\n');
 assert.equal(r.archive(w.id,false).archived,false);
 writeFileSync(join(w.path,'.env.local'),'TEST_FIXTURE=placeholder\n');
 assert.throws(()=>r.review(w.id),{status:409});
});
test('hands off a saved Pi session and blocks the workbench until explicit return',async t=>{
 const {open}=fixture(t),r=open(),w=r.create('Handoff');
 await assert.rejects(r.handoff(w.id),{status:409});
 r.prompt(w.id,'first');await state(r,w.id,'review');
 const h=await r.handoff(w.id);assert.equal(h.cwd,w.path);assert(h.session.endsWith('fixture.jsonl'));
 assert.equal(h.workspace.handedOff,true);assert.throws(()=>r.prompt(w.id,'should not run'),{status:409});
 assert.equal(r.returnControl(w.id).handedOff,false);
 r.prompt(w.id,'second');await state(r,w.id,'review');
});
test('HTTP workbench requires same-origin mutations, sends SSE replay, and rejects nonexistent projects',async t=>{
 const {open}=fixture(t),r=open(),s=serve(r,0,{frontend:'legacy'});await new Promise(resolve=>s.once('listening',resolve));
 t.after(()=>{s.closeAllConnections();s.close();});
 const origin='http://127.0.0.1:'+s.address().port;
 const call=(route,data,key,site=origin)=>fetch(origin+route,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','Origin':site,'X-ADE-Token':key??''},body:JSON.stringify(data)});
 assert.match(await (await call('/')).text(),/给 Pi 的任务/);
 const {key}=await (await call('/api/state')).json();
 assert.equal((await call('/api/workspaces',{title:'A'})).status,403);
 assert.equal((await call('/api/workspaces',{title:'A'},key,'https://outside.invalid')).status,403);
 assert.equal((await call('/api/workspaces/not-a-workspace')).status,404);
 const {id}=await (await call('/api/workspaces',{title:'HTTP'},key)).json();
 const res=await call('/api/workspaces/'+id+'/events?after=0');const reader=res.body.getReader();const {value}=await reader.read();
 assert.match(Buffer.from(value).toString(),/event: catchup/);await reader.cancel();
 assert.equal((await call('/api/workspaces/'+id+'/prompt',{message:'test'},key)).status,202);await state(r,id,'review');
 assert.match((await (await call('/api/workspaces/'+id+'/diff')).json()).diff,/\+test/);
});

test('SSE reconnect distinguishes replay, expired history and an invalid future cursor',async t=>{
 const {home,open}=fixture(t),r=open(),a=r.create('Reconnect'),saved=JSON.parse(readFileSync(join(home,'state.json'),'utf8'));
 // Simulate the retained window of a long session without generating unrelated model output.
 saved[0].events=[{seq:40,kind:'state',text:'older output retained',at:a.updated},{seq:41,kind:'assistant',text:'latest output',at:a.updated}];
 writeFileSync(join(home,'state.json'),JSON.stringify(saved));r.close();
 const restored=open(),server=serve(restored,0,{frontend:'legacy'});await new Promise(ok=>server.once('listening',ok));
 t.after(()=>{server.closeAllConnections();server.close();});
 const base='http://127.0.0.1:'+server.address().port+'/api/workspaces/'+a.id+'/events';
 async function frames(query,headers={}){
  const res=await fetch(base+'?after='+query,{headers,signal:AbortSignal.timeout(10000)});
  assert.equal(res.status,200);const reader=res.body.getReader(),decoder=new TextDecoder();let output='';
  try{
   while(!/event: synced\nid: 41\ndata: [^\n]+\n\n/.test(output)){
    const {value,done}=await reader.read();if(done)break;output+=decoder.decode(value,{stream:true});
   }
   return Object.fromEntries([...output.matchAll(/event: (\w+)\nid: (\d+)\ndata: ([^\n]+)/g)].map(m=>[m[1],{id:Number(m[2]),...JSON.parse(m[3])}]));
  }finally{await reader.cancel();}
 }
 const resume=await frames(0,{'Last-Event-ID':'40'});assert.deepEqual(resume.catchup.events.map(e=>e.seq),[41]);assert.equal(resume.synced.workspace.id,a.id);assert.equal(resume.synced.historyGap,true);
 assert.equal((await frames(41)).catchup,undefined);
 for(const before of ['2','99','bad','-1']){
  const frame=await frames(before);assert.deepEqual(frame.reset.events.map(e=>e.seq),[40,41]);assert.equal(frame.reset.historyGap,true);assert.equal(frame.synced.id,41);
 }
});
