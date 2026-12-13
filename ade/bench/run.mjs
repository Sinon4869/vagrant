import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {promisify} from 'node:util';
import {createRuntime,git} from '../runtime.mjs';
import {serve} from '../server.mjs';
import {tasks} from './tasks.mjs';

const exec=promisify(execFile),cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'vagrant-ade-bench-'));
const rows=[];
try{
 for(const [i,task] of tasks.entries()){
  const repo=join(root,task.id),state=join(root,task.id+'-state');mkdirSync(repo);
  put(repo,task.base);
  git(repo,['init','-qb','main']);git(repo,['config','user.name','ADE Benchmark']);git(repo,['config','user.email','benchmark@example.invalid']);
  git(repo,['add','.']);git(repo,['commit','-qm','fixture baseline']);const baseline=git(repo,['rev-parse','HEAD']).trim();
  const evaluator=join(root,task.id+'-acceptance.cjs');
  writeFileSync(evaluator,`const a=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs');
const mod=require(path.resolve('index.cjs'));
for(const [key,args,want] of ${JSON.stringify(task.checks)})a.deepEqual(mod[key](...args.map(x=>x?.date?new Date(x.date):x)),want,key);
const testFile=${JSON.stringify(task.testFile??null)};
if(testFile){
 a.equal(fs.readFileSync('index.cjs','utf8'),${JSON.stringify(task.base['index.cjs'])},'test-only change');
 for(const TZ of ['UTC','Asia/Shanghai','America/Los_Angeles'])
  cp.execFileSync(process.execPath,[testFile],{env:{...process.env,TZ},timeout:5000});
 // Inject a broken implementation in a separate directory to prove the proposed unit test can fail.
 const mutant=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'vagrant-test-mutant-'));
 try {
  fs.copyFileSync(testFile,path.join(mutant,testFile));
  fs.writeFileSync(path.join(mutant,'index.cjs'),'exports.day=()=>1;');
  const result=cp.spawnSync(process.execPath,[testFile],{cwd:mutant,timeout:5000,encoding:'utf8'});
  a.equal(result.status,1);a.match(result.stderr,/AssertionError/);
 }finally{fs.rmSync(mutant,{recursive:true,force:true});}
}
`);
  // Validate fixture quality independently: baseline should never satisfy the full acceptance rubric.
  assert.throws(()=>execFileSync(process.execPath,[evaluator],{cwd:repo,stdio:'pipe',timeout:15000}));
  const rt=createRuntime({root:repo,home:state}),server=serve(rt,0,{frontend:'legacy',enableTerminal:false});
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  try{
   const url='http://127.0.0.1:'+server.address().port;
   const {key}=await fetch(url+'/api/state').then(r=>r.json());
   const post=async (path,body,status=200)=>{
    const result=await fetch(url+path,{method:'POST',headers:{Origin:url,'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const json=await result.json();assert.equal(result.status,status,JSON.stringify(json));return json;
   };
   const start=performance.now();
   const a=await post('/api/workspaces',{title:'Candidate A'},201),b=await post('/api/workspaces',{title:'Candidate B'},201);
   const [good,bad]=i%2?[b,a]:[a,b];
   put(good.path,task.reference);put(bad.path,task.distractor);
   const compare={left:a.id,right:b.id};
   for(const candidate of [a,b]){
    const args=[cli,'test',candidate.id,'Acceptance','--',process.execPath,evaluator];
    try{await exec(process.execPath,args,{env:{...process.env,VAGRANT_ADE_URL:url},timeout:25000});assert.equal(candidate.id,good.id);}
    catch(e){if(candidate.id!==bad.id||e.code!==1)throw e;}
   }
   const result=await post('/api/compare',compare),sides=[result.left,result.right];
   assert.equal(sides.find(x=>x.id===bad.id).projectEvidence.status,'fail');
   const selected=sides.find(x=>x.projectEvidence.status==='pass');assert.equal(selected?.id,good.id);
   const route='/api/workspaces/'+selected.id;
   const patch=await fetch(url+route+'/diff').then(r=>r.json());
   await post(route+'/evidence',{action:'run-git-check',tree:patch.tree});
   const {commit}=await post(route+'/commit',{stamp:patch.stamp,verification:'required',message:'bench: accept candidate'},201);
   assert.equal(git(good.path,['rev-parse','HEAD']).trim(),commit);
   const saved=await post(route+'/evidence',{action:'list'});assert.equal(saved.project.status,'pass');
   assert.equal(git(repo,['rev-parse','HEAD']).trim(),baseline);
   assert.equal(git(repo,['status','--porcelain']).trim(),'');
   const waitMs=Math.round(performance.now()-start);
   rows.push({task:task.id,kind:task.kind,acceptance:'pass',rejectedDistractor:true,mainUnchanged:true,workflowMs:waitMs});
  }finally{rt.close();server.closeAllConnections();await new Promise(ok=>server.close(ok));}
 }
 const sorted=rows.map(x=>x.workflowMs).sort((a,b)=>a-b);
 console.log(JSON.stringify({suite:'vagrant-synthetic-workflow-v1',scope:'seeded local candidates, no model, no human latency, no competitors',completed:rows.length,passed:rows.filter(x=>x.acceptance==='pass').length,medianWorkflowMs:sorted[Math.floor(sorted.length/2)],tasks:rows},null,2));
}finally{rmSync(root,{recursive:true,force:true});}

function put(dir,files){for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);}
