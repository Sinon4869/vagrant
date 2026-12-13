import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPortfolio} from '../portfolio.mjs';
import {git} from '../runtime.mjs';
import {serve} from '../server.mjs';
test('candidate compare measures base to the full snapshot without mutating review or branches',async t=>{
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-compare-'));
 const paths=['first','second'].map(name=>{
  const p=join(tmp,name);mkdirSync(p);git(p,['init','-qb','main']);git(p,['config','user.name','Fixture']);git(p,['config','user.email','fixture@example.invalid']);writeFileSync(join(p,'README.md'),'base\n');
  git(p,['add','.']);git(p,['commit','-qm','base']);return p;
 });
 const rt=createPortfolio({paths,home:join(tmp,'state')});
 const server=serve(rt,0,{frontend:'legacy'});await new Promise(ok=>server.once('listening',ok));
 t.after(()=>{rt.close();server.closeAllConnections();server.close();rmSync(tmp,{recursive:true,force:true});});
 const [repo,other]=rt.choices(),a=rt.create('A','main',repo.id),b=rt.create('B','main',repo.id),c=rt.create('C','main',other.id);
 writeFileSync(join(a.path,'README.md'),'left\n');rt.commit(a.id,{stamp:rt.review(a.id).stamp,message:'left committed'});
 writeFileSync(join(b.path,'README.md'),'right\n');
 writeFileSync(join(b.path,'extra.md'),'extra\n');
 const origin='http://127.0.0.1:'+server.address().port,{key}=await fetch(origin+'/api/state').then(r=>r.json());
 const call=async(left,right,status,tok=key)=>{
  const r=await fetch(origin+'/api/compare',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-ADE-Token':tok},body:JSON.stringify({left,right})});
  const result=await r.json();assert.equal(r.status,status,JSON.stringify(result));return result;
 };
 await call(a.id,a.id,400);await call(a.id,c.id,409);await call(a.id,b.id,403,'bad');
 const old=rt.review(b.id),main=git(paths[0],['rev-parse','HEAD']);
 const v=await call(a.id,b.id,200);
 assert.deepEqual(v.overlap,['README.md']);assert.equal(v.left.files.length,1);assert.equal(v.right.files.length,2);
 assert.match(v.diff,/-left/);assert.match(v.diff,/\+right/);assert.equal(rt.review(b.id).stamp,old.stamp);
 assert.equal(git(paths[0],['rev-parse','HEAD']),main);
 const d=rt.create('Other base',v.left.head,repo.id);
 await call(a.id,d.id,409);
 const e=rt.create('Clean twin 1','main',repo.id),f=rt.create('Clean twin 2','main',repo.id);
 const same=await call(e.id,f.id,200);assert.equal(same.identical,true);assert.equal(same.diff,'');
});
