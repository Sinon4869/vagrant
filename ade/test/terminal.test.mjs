import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createRuntime,git} from '../runtime.mjs';
import {createTerminals} from '../terminal.mjs';

function fixture(t,options={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'vagrant-terminal-')));
 const root=join(dir,'repo'),home=join(dir,'state');
 mkdirSync(root);git(root,['init','-q','-b','main']);git(root,['config','user.name','Terminal Test']);git(root,['config','user.email','terminal@example.invalid']);
 writeFileSync(join(root,'README.md'),'fixture\n');git(root,['add','.']);git(root,['commit','-qm','fixture']);
 const runtime=createRuntime({root,home});
 const a=runtime.create('Alpha'),b=runtime.create('Beta');
 const service=createTerminals({runtime,...options});
 t.after(()=>{service.close();runtime.close();rmSync(dir,{recursive:true,force:true});});
 return {dir,root,runtime,a,b,service};
}
async function waitFor(read,predicate){
 let last;
 for(let i=0;i<120;i++){
  last=read();
  if(predicate(last))return last;
  await delay(20);
 }
 assert.fail('Terminal did not reach expected state: '+JSON.stringify(last).slice(0,500));
}
const start=async(service,id,body={})=>{
 const {session}=service.open(id,body);
 const read=(after=0)=>service.read(id,{session,after});
 const info=await waitFor(read,x=>x.status==='running'||x.status==='closed');
 assert.equal(info.status,'running',JSON.stringify(info));
 return {session,read,input:line=>service.input(id,{session,line}),stop:()=>service.stop(id,{session}),mode:info.mode};
};

test('only explicit session input runs in the selected worktree, without startup scripts or inherited tokens',async t=>{
 const {a,b,dir,root,runtime,service}=fixture(t,{pty:'off'});
 const maliciousRC=join(dir,'rc'),startupFile=join(a.path,'unsafe-startup');
 writeFileSync(maliciousRC,'printf unsafe > unsafe-startup\n');
 const beforeRc=process.env.BASH_ENV,beforeToken=process.env.VAGRANT_TEST_PROVIDER_KEY;
 process.env.BASH_ENV=maliciousRC;process.env.VAGRANT_TEST_PROVIDER_KEY='do-not-inherit';
 let term;
 try{
  assert.throws(()=>service.open(a.id,{line:'touch unsafe-startup'}),{status:400});
  assert.throws(()=>service.open(a.id,{cwd:root}),{status:400});
  assert.throws(()=>service.read(a.id,{session:'a'.repeat(32)}),{status:404});
  assert.throws(()=>service.open('f'.repeat(16)),{status:404});
  term=await start(service,a.id);
 }finally{
  if(beforeRc===undefined)delete process.env.BASH_ENV;else process.env.BASH_ENV=beforeRc;
  if(beforeToken===undefined)delete process.env.VAGRANT_TEST_PROVIDER_KEY;else process.env.VAGRANT_TEST_PROVIDER_KEY=beforeToken;
 }
 const {read,input,session}=term;
 assert.equal(read().output,'');
 assert.throws(()=>service.input(b.id,{session,line:'touch wrong-worktree'}),{status:404});
 assert.throws(()=>service.read(b.id,{session}),{status:404});
 assert.throws(()=>service.stop(b.id,{session}),{status:404});
 assert.throws(()=>service.open(a.id,{}),{status:409});
 assert.throws(()=>input('touch unsafe-startup\nprintf bad'),{status:400});
 assert.throws(()=>input('界'.repeat(1334)),{status:400});
 assert.throws(()=>service.input(a.id,{session,interrupt:true}),{status:409});
 input('printf "%s\\n" "$PWD"; printf "token=%s\\n" "${VAGRANT_TEST_PROVIDER_KEY-unset}"; printf "local only\\n" > generated.txt');
 const data=await waitFor(read,x=>x.output.includes('token=unset\n'));
 assert.match(data.output,/token=unset/);
 assert.ok(data.output.includes(a.path));
 await waitFor(()=>existsSync(join(a.path,'generated.txt')),Boolean);
 assert.equal(readFileSync(join(a.path,'generated.txt'),'utf8'),'local only\n');
 assert.ok(!existsSync(join(b.path,'generated.txt'))&&!existsSync(join(root,'generated.txt'))&&!existsSync(startupFile));
 assert.ok(!runtime.detail(a.id).events.some(e=>e.text.includes('token=unset')));
 assert.equal(read(data.cursor).output,'');
 input('exit 17');
 const exited=await waitFor(read,x=>x.status==='closed');
 assert.equal(exited.exitCode,17);assert.equal(exited.reason,'exited');
 assert.throws(()=>input('true'),{status:409});
});

test('rejects mismatched, symlinked and forged Git worktree registrations',t=>{
 const {a,root,dir,runtime}=fixture(t);
 const outside=join(dir,'outside',a.id);mkdirSync(outside,{recursive:true});
 const realGit=readFileSync(join(a.path,'.git'),'utf8');
 writeFileSync(join(outside,'.git'),realGit);
 const service=createTerminals({runtime:{workspaceContext:()=>({root,worktreeRoot:join(dir,'outside'),path:outside})},pty:'off'});
 t.after(()=>service.close());
 assert.throws(()=>service.open(a.id),{status:409});
 const alternate=join(dir,'alias',a.id);mkdirSync(join(dir,'alias'));symlinkSync(a.path,alternate,'dir');
 const alias=createTerminals({runtime:{workspaceContext:()=>({root,path:alternate})},pty:'off'});
 t.after(()=>alias.close());
 assert.throws(()=>alias.open(a.id),{status:409});
 const valid=createTerminals({runtime:{root,detail:runtime.detail},pty:'off'});
 t.after(()=>valid.close());
 assert.equal(valid.open(a.id).mode,'pipe');
});

test('stops long-lived child groups and expires unused terminals',async t=>{
 const {a,b,service}=fixture(t,{pty:'off',maxSessions:1,leaseMs:120,idleMs:3000});
 const term=await start(service,a.id);
 assert.throws(()=>service.open(b.id),{status:409});
 term.input("trap 'printf cleaned > stopped.txt; exit' TERM; printf waiting; sleep 30");
 await waitFor(term.read,x=>x.output.includes('waiting'));
 term.stop();
 const closed=await waitFor(term.read,x=>x.status==='closed');
 assert.equal(closed.reason,'stopped');
 assert.equal(readFileSync(join(a.path,'stopped.txt'),'utf8'),'cleaned');
 const idle=await start(service,b.id);
 await delay(230);
 const stale=await waitFor(idle.read,x=>x.status==='closed');
 assert.equal(stale.reason,'disconnected');
});

test('limits output, removes terminal control strings, and resumes with an output cursor',async t=>{
 const {a,service}=fixture(t,{pty:'off',maxOutputChars:150,maxTotalBytes:4096});
 const term=await start(service,a.id);
 term.input("printf '\\033]52;c;hidden\\007plain \\033[31mred\\033[0m\\n'");
 const first=await waitFor(term.read,x=>x.output.includes('plain red'));
 assert.equal(first.output,'plain red\n');
 assert.equal(term.read(first.cursor).output,'');
 term.input("printf '%300s\\n' x; printf 'tail\\n'");
 const second=await waitFor(term.read,x=>x.output.includes('tail'));
 assert.equal(second.truncated,true);
 assert.ok(second.output.length<=150);
 term.input("yes x");
 const closed=await waitFor(term.read,x=>x.status==='closed');
 assert.equal(closed.reason,'output-limit');assert.ok(closed.output.length<=150);
});

const hasPty=()=>{
 if(process.platform!=='linux')return false;
 try{return execFileSync('/usr/bin/script',['--version'],{encoding:'utf8'}).includes('util-linux');}catch{return false;}
};
test('Linux PTY attaches a real tty and permits explicit interruption',{skip:!hasPty()},async t=>{
 const {a,service}=fixture(t);
 const term=await start(service,a.id);
 assert.equal(term.mode,'pty');
 term.input('if test -t 0 && test -t 1; then printf "\\nLINUX_HAS_%s\\n" TTY; fi');
 await waitFor(term.read,x=>x.output.includes('\nLINUX_HAS_TTY\n'));
 term.input('printf "\\nsleep_%s\\n" begun; sleep 30; printf "\\nsleep_%s\\n" finished');
 await waitFor(term.read,x=>x.output.includes('\nsleep_begun\n'));
 service.input(a.id,{session:term.session,interrupt:true});
 const next=await waitFor(term.read,x=>x.status==='closed'||x.output.includes('^C'));
 assert.ok(!next.output.includes('\nsleep_finished\n'));
 if(next.status!=='closed')term.stop();
 await waitFor(term.read,x=>x.status==='closed');
});

test('only same-origin token-authenticated POSTs can open, read, type in or stop a terminal',async t=>{
 const {a,b,runtime}=fixture(t);
 const {serve}=await import('../server.mjs');
 const server=serve(runtime,0);
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const origin='http://127.0.0.1:'+server.address().port;
 const {key}=await fetch(origin+'/api/state').then(r=>r.json());
 const route=(id,op)=>'/api/workspaces/'+id+'/terminal/'+op;
 const request=(id,op,body,token=key,site=origin)=>fetch(origin+route(id,op),{
  method:'POST',headers:{'Content-Type':'application/json','X-ADE-Token':token,Origin:site},body:JSON.stringify(body)
 });
 assert.equal((await fetch(origin+route(a.id,'open'))).status,404);
 assert.equal((await request(a.id,'open',{},'')).status,403);
 assert.equal((await request(a.id,'open',{},key,'https://outside.invalid')).status,403);
 assert.equal((await request(a.id,'open',{line:'pwd'})).status,400);
 const opened=await request(a.id,'open',{});assert.equal(opened.status,201);
 const {session}=await opened.json();
 let current;
 for(let i=0;i<100;i++){
  current=await request(a.id,'read',{session,after:0}).then(res=>res.json());
  if(current.status==='running')break;
  await delay(20);
 }
 assert.equal(current?.status,'running',JSON.stringify(current));
 for(const op of ['read','input','stop']){
  assert.equal((await request(a.id,op,{session,line:'pwd'},'')).status,403);
  assert.equal((await request(b.id,op,{session,line:'pwd'})).status,404);
 }
 assert.equal((await fetch(origin+route(a.id,'read')+'?session='+session)).status,404);
 assert.equal((await request(a.id,'input',{session,line:"printf '%s\\n' \"$PWD\""})).status,200);
 for(let i=0;i<100;i++){
  current=await request(a.id,'read',{session,after:0}).then(res=>res.json());
  if(current.output.includes(a.path))break;
  await delay(20);
 }
 assert.ok(current.output.includes(a.path));
 assert.equal((await request(a.id,'stop',{session})).status,200);
});
