import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,existsSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {stageApp} from '../stage.mjs';
import {git} from '../../runtime.mjs';

test('packaged desktop application layout serves the production workbench without a source checkout',async t=>{
 const root=mkdtempSync(join(tmpdir(),'vagrant-desktop-test-')),app=process.env.VAGRANT_DESKTOP_APP_ROOT??join(root,'app'),repo=join(root,'selected-repo'),home=join(root,'state');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(repo);
 git(repo,['init','-qb','main']);git(repo,['config','user.name','Fixture']);git(repo,['config','user.email','fixture@example.invalid']);
 writeFileSync(join(repo,'README.md'),'fixture\n');git(repo,['add','.']);git(repo,['commit','-qm','base']);
 if(!process.env.VAGRANT_DESKTOP_APP_ROOT)stageApp(app);
 assert.ok(existsSync(join(app,'ade/desktop/sidecar.mjs')));
 for(const local of ['node_modules','ade/ui/node_modules','ade/test','.git'])assert.equal(existsSync(join(app,local)),false);
 const {startLocalWorkbench}=await import(pathToFileURL(join(app,'ade/desktop/startup.mjs')));
 const instance=await startLocalWorkbench([repo],{home,env:{VAGRANT_DISABLE_TERMINAL:'1', VAGRANT_DESKTOP_PI_PROBLEM:'Pi 未安装：请配置 VAGRANT_PI_BIN 后重启。'}});
 try{
  const page=await fetch(instance.origin);assert.equal(page.status,200);
  const html=await page.text(),asset=/src="(\/ui-assets\/[^"]+\.js)"/.exec(html)?.[1];
  assert.ok(asset,'desktop must load production assets');
  assert.equal((await fetch(instance.origin+asset)).status,200);
  const {repositories,key,piProblem}=await fetch(instance.origin+'/api/state').then(x=>x.json());
  assert.equal(repositories[0].name,'selected-repo');
  assert.match(piProblem,/VAGRANT_PI_BIN/);
  const post=(path,body)=>fetch(instance.origin+path,{method:'POST',headers:{Origin:instance.origin,'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(body)});
  const created=await post('/api/workspaces',{title:'Local Git still works',ref:'HEAD',repo:repositories[0].id});
  assert.equal(created.status,201);
  const {id}=await created.json();
  const rejected=await post('/api/workspaces/'+id+'/prompt',{message:'Never start Pi'});
  assert.equal(rejected.status,503);
  assert.equal((await rejected.json()).error,piProblem);
  const diff=await fetch(instance.origin+'/api/workspaces/'+id+'/diff');
  assert.equal(diff.status,200);
 }finally{instance.close();instance.close();}
});
