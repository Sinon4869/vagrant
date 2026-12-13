import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRuntime,git} from '../runtime.mjs';
import {serve} from '../server.mjs';
const t=mkdtempSync(join(tmpdir(),'vagrant-real-pi-'));const root=join(t,'repo'),cfg=join(t,'pi');mkdirSync(root);mkdirSync(cfg);
git(root,['init','-q']);git(root,['config','user.name','Fixture']);git(root,['config','user.email','fixture@invalid.test']);
writeFileSync(join(root,'README.md'),'test\n');git(root,['add','.']);git(root,['commit','-qm','fixture']);
let calls=0,sawTools;
const model=createServer(async(req,res)=>{
 const parts=[];for await(const x of req)parts.push(x);const j=JSON.parse(Buffer.concat(parts));calls++;
 sawTools=j.tools?.map(x=>x.function.name).sort();
 const tool=j.messages.some(m=>m.role==='tool');
 res.writeHead(200,{'content-type':'text/event-stream'});
 const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason}]})+'\n\n');
 send({role:'assistant'});
 if(!tool){send({tool_calls:[{index:0,id:'write_1',type:'function',function:{name:'write',arguments:'{"path":"result.txt","content":"from-real-pi\\n"}'}}]});send({},'tool_calls');}
 else{send({content:'File saved.'});send({},'stop');}
 res.end('data: [DONE]\n\n');
});
model.listen(0,'127.0.0.1');await new Promise(r=>model.once('listening',r));
process.env.PI_CODING_AGENT_DIR=cfg;
writeFileSync(join(cfg,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:'http://127.0.0.1:'+model.address().port+'/v1',apiKey:'fixture-local-only',api:'openai-completions',models:[{id:'fixture',name:'Local Fixture',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:16000,maxTokens:1024}]}}}));
const rt=createRuntime({root,home:join(t,'ade'),pi:process.env.VAGRANT_PI_BIN??'pi',model:'fixture/fixture',timeoutMs:14000});
const server=serve(rt,0,{frontend:'legacy',enableTerminal:false});
await new Promise((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
const origin='http://127.0.0.1:'+server.address().port;
try{
 const w=rt.create('Real RPC protocol'),url=origin+'/api/workspaces/'+w.id,initial=rt.detail(w.id).events.at(-1).seq;
 async function stream(after){
  const res=await fetch(url+'/events?after='+after,{signal:AbortSignal.timeout(15000)}),reader=res.body.getReader();
  const decode=new TextDecoder();let output='';
  assert.equal(res.status,200);
  try{
   while(!/event: synced[^]*?data: [^\n]+\n\n/.test(output)){
    const {value,done}=await reader.read();if(done)break;output+=decode.decode(value,{stream:true});
   }
   return output;
  }finally{await reader.cancel();}
 }
 // Disconnect the actual HTTP event stream, then run Pi while no client is connected.
 assert.doesNotMatch(await stream(initial),/event: catchup/);
 const {key}=await fetch(origin+'/api/state').then(x=>x.json());
 const accepted=await fetch(url+'/prompt',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify({message:'Write result.txt in this fixture.'})});
 assert.equal(accepted.status,202);
 let status;
 for(let i=0;i<150;i++){status=rt.detail(w.id).workspace.status;if(['review','failed','interrupted'].includes(status))break;await new Promise(r=>setTimeout(r,100));}
 if(status!=='review')console.log(JSON.stringify(rt.detail(w.id),null,2));
 assert.equal(status,'review');
 assert.deepEqual(sawTools,['edit','read','write']);
 assert.equal(readFileSync(join(w.path,'result.txt'),'utf8'),'from-real-pi\n');
 assert.match(rt.review(w.id).diff,/\+from-real-pi/);
 assert.equal(calls,2);
 const again=await stream(initial);
 const payload=JSON.parse(/event: catchup\nid: \d+\ndata: ([^\n]+)/.exec(again)?.[1]??'null');
 assert.ok(payload);assert.equal(payload.workspace.status,'review');
 assert.match(payload.events.filter(e=>e.kind==='assistant').map(e=>e.text).join(''),/File saved/);
 assert.equal(payload.events.filter(e=>e.kind==='user').length,1);
 assert.doesNotMatch(await stream(payload.events.at(-1).seq),/event: catchup/);
 const handoff=await rt.handoff(w.id);
 assert.equal(handoff.workspace.handedOff,true);assert(handoff.session.endsWith('.jsonl'));
 rt.returnControl(w.id);rt.prompt(w.id,'Continue the same session.');
 for(let i=0;i<120;i++){status=rt.detail(w.id).workspace.status;if(['review','failed','interrupted'].includes(status))break;await new Promise(r=>setTimeout(r,75));}
 assert.equal(status,'review');assert.equal(calls,3);
 console.log('PASS: official Pi RPC, local model fixture, write, review, SSE reconnect, and handoff/resume.');
}finally{rt.close();server.closeAllConnections();server.close();model.closeAllConnections();model.close();setTimeout(()=>rmSync(t,{force:true,recursive:true}),300).unref();}
