import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {createServer as createHTTPServer} from 'node:http';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRuntime,git} from '../../runtime.mjs';
import {serve} from '../../server.mjs';

const execute=promisify(execFile);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const keygen=process.env.VAGRANT_TEST_SSH_KEYGEN??'ssh-keygen';
const ssh=process.env.VAGRANT_TEST_SSH??'ssh';
const fixture=process.env.VAGRANT_SSH_FIXTURE;
const desktop=process.env.VAGRANT_DESKTOP_BIN,realPi=process.env.VAGRANT_SSH_REAL_PI;

async function port(){
 const socket=createServer().listen(0,'127.0.0.1');
 await once(socket,'listening');const number=socket.address().port;
 await new Promise(r=>socket.close(r));return number;
}
async function waitFor(fn,description){
 for(let i=0;i<180;i++){
  const got=await fn();if(got)return got;await sleep(75);
 }
 assert.fail('Timed out: '+description);
}
async function stop(child){
 if(child.pid===undefined||child.exitCode!==null||child.signalCode!==null)return;
 const done=once(child,'exit');child.kill('SIGTERM');
 const killer=setTimeout(()=>child.kill('SIGKILL'),1500);
 try{await done;}finally{clearTimeout(killer);}
}
function startedProcess(child){
 const rec={out:'',err:'',failure:null};child.on('error',e=>{rec.failure=e;});
 child.stdout.on('data',c=>{rec.out+=c;});child.stderr.on('data',c=>{rec.err+=c;});
 return rec;
}
function tunnelArgs({port,remotePort,localPort,identity,known}){
 return ['-F','/dev/null','-N','-T','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes',
  '-o','StrictHostKeyChecking=yes','-o','GlobalKnownHostsFile=/dev/null',
  '-o','UserKnownHostsFile='+known,'-o','IdentitiesOnly=yes','-o','ConnectTimeout=2',
  '-i',identity,'-p',String(port),'-L','127.0.0.1:'+localPort+':127.0.0.1:'+remotePort,
  'fixture@127.0.0.1'];
}
async function frames(path,origin){
 const res=await fetch(origin+path,{signal:AbortSignal.timeout(3500)});
 assert.equal(res.status,200);
 const reader=res.body.getReader(),decoder=new TextDecoder();let text='';
 try{
  while(!/event: synced\nid: [0-9]+\ndata: [^\n]+\n\n/.test(text)){
   const {value,done}=await reader.read();
   if(done)break;text+=decoder.decode(value,{stream:true});
  }
  return text;
 }finally{await reader.cancel().catch(()=>{});}
}

async function startFixtureModel(t,tmp){
 const cfg=join(tmp,'pi');mkdirSync(cfg);
 let release,entered,modelCalls=0;
 const firstCall=new Promise(resolve=>{entered=resolve;});
 const disconnected=new Promise(resolve=>{release=resolve;});
 const server=createHTTPServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions'){res.writeHead(404);res.end();return;}
  const chunks=[];for await(const part of req)chunks.push(part);
  const call=JSON.parse(Buffer.concat(chunks).toString('utf8'));modelCalls++;
  if(modelCalls===1){entered();await disconnected;}
  const toolResult=call.messages.some(message=>message.role==='tool');
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'ssh-fixture',object:'chat.completion.chunk',created:1,
   model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');
  send({role:'assistant'});
  if(toolResult){send({content:'done slow'});send({},'stop');}
  else{
   send({tool_calls:[{index:0,id:'write_fixture',type:'function',function:{name:'write',
    arguments:JSON.stringify({path:'generated.txt',content:'slow\n'})}}]});send({},'tool_calls');
  }
  res.end('data: [DONE]\n\n');
 }).listen(0,'127.0.0.1');
 await once(server,'listening');
 const previous=process.env.PI_CODING_AGENT_DIR;
 process.env.PI_CODING_AGENT_DIR=cfg;
 t.after(()=>{
  release();server.closeAllConnections();server.close();
  if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;
 });
 writeFileSync(join(cfg,'models.json'),JSON.stringify({providers:{fixture:{
  baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'ssh-fixture-local-only',api:'openai-completions',
  models:[{id:'fixture',name:'SSH local fixture',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:16000,maxTokens:1024}]
 }}}));
 return {firstCall,release,calls:()=>modelCalls};
}

test('real SSH forwarding: pin host identity, cut tunnel, replay a running task exactly once and continue editing',
 {skip:!fixture&&'Build the loopback-only fixture and pass VAGRANT_SSH_FIXTURE',timeout:45000},async t=>{
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-ssh-test-')),repo=join(tmp,'repo'),home=join(tmp,'ade');
 const list=[];
 t.after(async()=>{for(const child of list.reverse())await stop(child);rmSync(tmp,{force:true,recursive:true});});
 mkdirSync(repo);
 git(repo,['init','-qb','main']);git(repo,['config','user.name','SSH fixture']);git(repo,['config','user.email','fixture@example.invalid']);
 writeFileSync(join(repo,'README.md'),'fixture\n');git(repo,['add','.']);git(repo,['commit','-qm','test']);
 const identity=join(tmp,'id_ed25519'),known=join(tmp,'known_hosts'),wrong=join(tmp,'wrong_hosts');
 execFileSync(keygen,['-qt','ed25519','-N','','-f',identity]);
 const model=realPi?await startFixtureModel(t,tmp):null;
 const localPort=await port(),rt=createRuntime({root:repo,home,pi:realPi??fileURLToPath(new URL('../../test/fake-pi.mjs',import.meta.url)),
  model:model?'fixture/fixture':undefined,timeoutMs:22000});
 const server=serve(rt,0,{home,sshLocalPort:localPort});await once(server,'listening');
 t.after(()=>{rt.close();server.closeAllConnections();server.close();});
 const remotePort=server.address().port,origin='http://127.0.0.1:'+localPort,direct='http://127.0.0.1:'+remotePort;
 const daemon=spawn(fixture,[String(remotePort),identity+'.pub'],{stdio:['pipe','pipe','pipe']});list.push(daemon);
 const info=startedProcess(daemon);
 const {port:sshPort,hostKey}=await waitFor(()=>{
  if(info.failure||daemon.exitCode!==null)throw Error(info.failure?.message??info.err);
  if(info.out.includes('\n'))return JSON.parse(info.out.split('\n')[0]);
 },'SSH fixture announcement');
 writeFileSync(known,'[127.0.0.1]:'+sshPort+' '+hostKey+'\n',{mode:0o600});
 writeFileSync(wrong,'[127.0.0.1]:'+sshPort+' '+readFileSync(identity+'.pub','utf8'),{mode:0o600});
 const args={port:sshPort,remotePort,localPort,identity,known};
 // A pinned, incorrect server key must fail closed. No accept-new fallback.
 const bad=spawn(ssh,tunnelArgs({...args,known:wrong}));list.push(bad);
 const failure=startedProcess(bad);const [badExit]=await once(bad,'close');
 assert.notEqual(badExit,0);assert.match(failure.err,/host key verification failed|identification has changed/i);
 async function connect(){
  const child=spawn(ssh,tunnelArgs(args));list.push(child);const logs=startedProcess(child);
  await waitFor(async()=>{
   if(logs.failure||child.exitCode!==null)throw Error(logs.failure?.message??logs.err);
   try{
    const r=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(400)});
    if(r.status!==200)return false;
    const value=await r.json();
    return value.protocol==='vagrant-ade'&&value.version===1;
   }catch{return false;}
  },'known host tunnel opens');
  return child;
 }
 let link=await connect();
 if(desktop)assert.match((await execute(desktop,['--check-connection',origin],{timeout:6500})).stdout,/PASS:/);
 const health=await fetch(origin+'/api/health').then(r=>r.json());
 assert.deepEqual(health,{protocol:'vagrant-ade',version:1});
 assert.equal((await fetch(origin+'/api/health',{headers:{Origin:direct}})).status,403,'native Origin may not mutate a tunneled request');
 assert.equal((await fetch(origin+'/api/health',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 const state=()=>fetch(origin+'/api/state').then(x=>x.json());
 const {key}=await state();
 const post=(path,b)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(b)});
 const created=await post('/api/workspaces',{title:'SSH fixture worktree',ref:'HEAD'});
 assert.equal(created.status,201);
 const w=await created.json(),entry='/api/workspaces/'+w.id;
 const terminal=await post(entry+'/terminal/open',{});
 assert.equal(terminal.status,201);
 const {session}=await terminal.json();
 const readTerminal=after=>post(entry+'/terminal/read',{session,after}).then(r=>r.json());
 await waitFor(async()=>{const view=await readTerminal(0);return view.status==='running';},'terminal ready');
 const termInput=await post(entry+'/terminal/input',{session,line:"printf '\\n%s_%s\\n' LINK READY; while test ! -e resume-terminal; do sleep .1; done; printf '\\n%s_%s\\n' LINK BACK"});
 assert.equal(termInput.status,200);
 const terminalOrigin=await waitFor(async()=>{const view=await readTerminal(0);return view.output?.includes('\nLINK_READY\n')&&view;},'terminal first output');
 const before=rt.detail(w.id).events.at(-1).seq;
 assert.doesNotMatch(await frames(entry+'/events?after='+before,origin),/event: catchup/);
 const dropped=new AbortController(),online=await fetch(origin+entry+'/events?after='+before,{signal:AbortSignal.any([dropped.signal,AbortSignal.timeout(10000)])});
 assert.equal(online.status,200);const active=online.body.getReader();
 assert.equal((await post(entry+'/prompt',{message:'slow'})).status,202);
 if(model){
  let limit;try{await Promise.race([model.firstCall,new Promise((_,reject)=>{limit=setTimeout(()=>reject(Error('Pi did not reach the local model fixture')),8000);})]);}
  finally{clearTimeout(limit);}
 }
 await stop(link);
 writeFileSync(join(w.path,'resume-terminal'),'fixture\n');
 model?.release();
 await assert.rejects(async()=>{for(let i=0;i<20;i++){const next=await active.read();if(next.done)throw Error('stream ended on disconnect');}},{message:/terminated|aborted|stream ended/i});
 dropped.abort();
 await waitFor(()=>rt.detail(w.id).workspace.status==='review','Pi finishes after transport is cut');
 assert.equal(readFileSync(join(w.path,'generated.txt'),'utf8'),'slow\n');
 link=await connect();assert.equal((await state()).key,key);
 if(desktop)assert.match((await execute(desktop,['--check-connection',origin],{timeout:6500})).stdout,/PASS:/);
 const replay=await frames(entry+'/events?after='+before,origin);
 const event=JSON.parse(/event: catchup\nid: \d+\ndata: ([^\n]+)/.exec(replay)?.[1]??'null');
 assert.ok(event);assert.equal(event.workspace.status,'review');
 assert.equal(event.events.filter(e=>e.kind==='user'&&e.text==='slow').length,1);
 assert.equal(event.events.filter(e=>e.kind==='assistant'&&e.text==='done slow').length,1);
 assert.doesNotMatch(await frames(entry+'/events?after='+event.events.at(-1).seq,origin),/event: catchup/);
 if(model)assert.equal(model.calls(),2,'one tool call and one final answer, with no rerun');
 else assert.equal(readFileSync(join(home,'sessions',w.id,'fixture.jsonl'),'utf8'),'slow\n');
 const diff=await fetch(origin+entry+'/diff').then(r=>r.json());
 assert.match(diff.diff,/\+slow/);
 const files=await post(entry+'/editor/list',{path:''});
 assert.equal(files.status,200);
 const resumed=await waitFor(async()=>{const view=await readTerminal(terminalOrigin.cursor);return view.output?.includes('\nLINK_BACK\n')&&view;},'same terminal returns its missing output');
 assert.equal(resumed.status,'running');
 assert.doesNotMatch(resumed.output,/\nLINK_READY\n/);
 assert.equal((await post(entry+'/terminal/stop',{session})).status,200);
});
