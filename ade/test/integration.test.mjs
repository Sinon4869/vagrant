import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRuntime,git} from '../runtime.mjs';
import {serve} from '../server.mjs';
test('workbench serves all panes and carries editor changes into review notes and terminal',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'vagrant-integration-')),root=join(dir,'repo'),home=join(dir,'ade');
 mkdirSync(root);git(root,['init','-qb','main']);git(root,['config','user.name','Test']);git(root,['config','user.email','test@example.invalid']);
 writeFileSync(join(root,'README.md'),'base\n');git(root,['add','.']);git(root,['commit','-qm','Fixture']);
 const rt=createRuntime({root,home}),s=serve(rt,0,{home,frontend:'legacy'});await new Promise(resolve=>s.once('listening',resolve));
 t.after(async()=>{rt.close();s.closeAllConnections();await new Promise(ok=>s.close(ok));rmSync(dir,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+s.address().port,{key}=await fetch(origin+'/api/state').then(r=>r.json());
 const post=async(path,data)=>{const r=await fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(data)});const j=await r.json();assert(r.ok,JSON.stringify(j));return j;};
 const {id}=await post('/api/workspaces',{title:'Combined example'});
 const base='/api/workspaces/'+id;
 for(const asset of ['/','/app.js','/style.css','/editor.js','/editor.css','/terminal.js','/review-tools.js','/review-patch.mjs'])assert.equal((await fetch(origin+asset)).status,200,asset);
 const {revision}=await post(base+'/editor/read',{path:'README.md'});
 await post(base+'/editor/write',{path:'README.md',revision,content:'Edited in the workspace\n'});
 let d=await fetch(origin+base+'/diff').then(r=>r.json());
 assert.match(d.diff,/^\+Edited in the workspace/m);
 const row=d.diff.split('\n').findIndex(x=>x.startsWith('+Edited'));
 const {note}=await post(base+'/review-tools',{action:'add',row,stamp:d.stamp,message:'Please keep this line clear.'});
 assert.equal(note.anchor.newLine,1);
 assert.equal((await post(base+'/review-tools',{action:'list'})).notes.length,1);
 const {session}=await post(base+'/terminal/open',{});
 for(let i=0;i<100;i++){const state=await post(base+'/terminal/read',{session,after:0});if(state.status==='running')break;if(state.status==='closed')assert.fail(JSON.stringify(state));await new Promise(r=>setTimeout(r,25));}
 await post(base+'/terminal/input',{session,line:"printf '%s\\n' ui-terminal-ok"});
 for(let i=0;i<100;i++){
  const state=await post(base+'/terminal/read',{session,after:0});if(state.output.split('\n').includes('ui-terminal-ok'))break;
  if(i===99)assert.fail(JSON.stringify(state));await new Promise(r=>setTimeout(r,25));
 }
 await post(base+'/terminal/stop',{session});
});
