import {createServer} from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {resolve,join} from 'node:path';
import {createPortfolio} from './portfolio.mjs';
import {validateArchiveBatch} from './runtime.mjs';
import * as editor from './editor.mjs';
import {createReviewTools} from './review-tools.mjs';
import {createTerminals} from './terminal.mjs';
import {compareWorkspaces} from './compare.mjs';
import {createEvidence} from './evidence.mjs';

export function serve(runtime,port=4312,{home=runtime.home,enableTerminal=true,frontend='auto',piProblem='',terminalProblem='',sshLocalPort}={}){
 if(sshLocalPort!==undefined&&(!Number.isInteger(sshLocalPort)||sshLocalPort<1||sshLocalPort>65535))throw Error('VAGRANT_SSH_LOCAL_PORT must be a TCP port (1–65535).');
 const loopbackHost=port=>port===80?'127.0.0.1':'127.0.0.1:'+port;
 const sshHost=sshLocalPort===undefined?null:loopbackHost(sshLocalPort);
 const uiRoot=new URL('./ui/dist/',import.meta.url);
 const hasUI=frontend!=='legacy'&&existsSync(new URL('index.html',uiRoot));
 const terminals=enableTerminal?createTerminals({runtime}):null;
 const reviewTools=home?createReviewTools({runtime,home}):null;
 const evidence=home?createEvidence({runtime,home}):null;
 const key=randomBytes(32).toString('hex');
 const assets={
  '/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8'],
  '/editor.css':['editor.css','text/css; charset=utf-8'],
  '/review-patch.mjs':['review-patch.mjs','text/javascript; charset=utf-8'],
  ...Object.fromEntries(['editor','review-tools','terminal'].map(name=>['/'+name+'.js',[name+'.js','text/javascript; charset=utf-8']]))
 };
 const json=(r,code,value)=>{r.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});r.end(JSON.stringify(value));};
 const body=async(q,limit=55_000)=>{
  let n=0, parts=[];
  for await(const c of q){n+=c.length;if(n>limit)throw Object.assign(new Error('Request too large.'),{status:413});parts.push(c);}
  try{const v=JSON.parse(Buffer.concat(parts));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}
  catch{throw Object.assign(new Error('Expected a JSON object.'),{status:400});}
 };
 const server=createServer(async(q,r)=>{
  r.setHeader('Cache-Control','no-store');
  r.setHeader('X-Content-Type-Options','nosniff');
  r.setHeader('Referrer-Policy','no-referrer');
  r.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
  const host=q.headers.host==='127.0.0.1:80'?'127.0.0.1':q.headers.host,nativeHost=loopbackHost(server.address().port),origin='http://'+host;
  if((host!==nativeHost&&host!==sshHost)||(q.headers.origin&&q.headers.origin!==origin)||q.headers['sec-fetch-site']==='cross-site')return json(r,403,{error:'Loopback origin required.'});
  try{
   const {pathname:p,searchParams}=new URL(q.url,origin);
   if(q.method==='GET'&&hasUI&&(p==='/'||/^\/ui-assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(p))){
    const name=p==='/'?'index.html':p.slice(1);
    const type=p==='/'?'text/html':p.endsWith('.js')?'text/javascript':'text/css';
    const bytes=readFileSync(new URL(name,uiRoot));
    r.writeHead(200,{'Content-Type':type+'; charset=utf-8'});return r.end(bytes);
   }
   if(q.method==='GET'&&Object.hasOwn(assets,p)){
    const [file,type]=assets[p];r.writeHead(200,{'Content-Type':type});return r.end(readFileSync(new URL('./web/'+file,import.meta.url)));
   }
   if(q.method==='GET'&&p==='/api/health')return json(r,200,{protocol:'vagrant-ade',version:1});
   if(q.method==='GET'&&p==='/api/state')return json(r,200,{repo:runtime.name,repositories:runtime.choices?.()??[],workspaces:runtime.list(),key,...(piProblem&&{piProblem}),...(terminalProblem&&{terminalProblem})});
   if(q.method==='GET'&&p==='/api/activity'){
    r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
    const forward=()=>{if(!r.write('data: '+JSON.stringify(runtime.list())+'\n\n'))r.destroy();};
    const stop=runtime.watchAll(forward);forward();
    const keep=setInterval(()=>r.write(': heartbeat\n\n'),15000);r.on('close',()=>{stop();clearInterval(keep);});return;
   }
   const m=p.match(/^\/api\/workspaces\/([a-f0-9]{16})(?:\/(diff|events|prompt|abort|commit|handoff|return|archive|card))?$/);
   if(q.method==='GET'&&m){
    const [,id,op]=m;
    if(!op)return json(r,200,runtime.detail(id));
    if(op==='card')return json(r,200,runtime.detail(id).workspace.card);
    if(op==='diff')return json(r,200,runtime.review(id));
    if(op==='events'){
     const snapshot=runtime.detail(id),cursor=q.headers['last-event-id']??searchParams.get('after')??'0';
     const after=/^(0|[1-9][0-9]{0,15})$/.test(cursor)?Number(cursor):NaN;
     const first=snapshot.events[0]?.seq??1,last=snapshot.events.at(-1)?.seq??0;
     const reset=!Number.isSafeInteger(after)||after<first-1||after>last;
     r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive','X-Accel-Buffering':'no'});
     r.write(': connected\n\n');
     const forward=(event,workspace)=>{if(!r.write('id: '+event.seq+'\ndata: '+JSON.stringify({event,workspace})+'\n\n'))r.destroy();};
     const stop=runtime.watch(id,forward);
     const replay=reset?snapshot.events:snapshot.events.filter(e=>e.seq>after);
     if(reset||replay.length)r.write('event: '+(reset?'reset':'catchup')+'\nid: '+last+'\ndata: '+JSON.stringify({
      events:replay,workspace:snapshot.workspace,historyGap:reset&&first>1
     })+'\n\n');
     r.write('event: synced\nid: '+last+'\ndata: '+JSON.stringify({workspace:snapshot.workspace,historyGap:first>1})+'\n\n');
     const keep=setInterval(()=>r.write('event: heartbeat\ndata: {}\n\n'),15000);r.on('close',()=>{stop();clearInterval(keep);});return;
    }
   }
   if(q.method==='POST'){
    const h=q.headers['x-ade-token'];
    if(q.headers['content-type']?.split(';')[0]!=='application/json'||typeof h!=='string'||Buffer.byteLength(h)!==Buffer.byteLength(key)||!timingSafeEqual(Buffer.from(h),Buffer.from(key)))return json(r,403,{error:'Invalid request token.'});
    const file=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/editor\/(list|read|search|write)$/);
    const term=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/terminal\/(open|read|input|stop)$/);
    const verification=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/evidence$/);
    const review=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/review-tools$/);
    const b=await body(q,file?.[2]==='write'?1_600_000:55_000);
    if(file){
     const [,id,mode]=file,w=runtime.detail(id).workspace;
     if(mode==='write'&&(w.archived||w.handedOff||['starting','running','stopping'].includes(w.status)))return json(r,409,{error:'Stop Pi, return its session, or restore this workspace before saving.'});
     const handler={list:editor.listWorkspaceFiles,read:editor.readWorkspaceFile,search:editor.searchWorkspaceFiles,write:editor.writeWorkspaceFile}[mode];
     return json(r,200,await handler(runtime.workspaceContext(id).path,b));
    }
    if(term&&terminals){
     if(term[2]==='open'&&runtime.detail(term[1]).workspace.archived)
      return json(r,409,{error:'恢复工作区后才能打开人工终端。'});
     return json(r,term[2]==='open'?201:200,await terminals[term[2]](term[1],b));
    }
    if(review&&reviewTools)return json(r,200,await reviewTools.action(review[1],b));
    if(verification&&evidence)return json(r,200,evidence.action(verification[1],b));
    if(p==='/api/compare'){
     const compare=compareWorkspaces(runtime,b);
     if(evidence)for(const side of [compare.left,compare.right]){
      side.evidence=evidence.snapshot(side.id,side.tree);side.projectEvidence=evidence.project(side.id,side.tree);
     }
     return json(r,200,compare);
    }
    if(p==='/api/workspaces/archive-batch'){
     validateArchiveBatch(b.ids,b.archived);
     if(b.ids.some(id=>terminals?.hasOpen(id)))return json(r,409,{error:'所选工作区仍有人工终端打开。请先关闭终端；没有工作区被改动。'});
     return json(r,200,{workspaces:runtime.archiveMany(b.ids,b.archived)});
    }
    if(p==='/api/workspaces')return json(r,201,runtime.create(b.title,b.ref,b.repo));
    if(m?.[2]==='prompt'){
     if(piProblem)return json(r,503,{error:piProblem});
     return json(r,202,runtime.prompt(m[1],b.message));
    }
    if(m?.[2]==='abort')return json(r,202,runtime.abort(m[1]));
    if(m?.[2]==='handoff')return json(r,200,await runtime.handoff(m[1]));
    if(m?.[2]==='card')return json(r,200,runtime.updateCard(m[1],b));
    if(m?.[2]==='archive'){
     if(terminals?.hasOpen(m[1]))return json(r,409,{error:'请先关闭该工作区的人工终端。'});
     return json(r,200,runtime.archive(m[1],b.archived));
    }
    if(m?.[2]==='return')return json(r,200,runtime.returnControl(m[1]));
    if(m?.[2]==='commit'){
     if(b.verification!==undefined&&!['required','skip'].includes(b.verification))return json(r,400,{error:'Invalid verification mode.'});
     if(b.verification==='required'&&!evidence)return json(r,503,{error:'快照验证不可用，未提交。'});
     const verify=b.verification==='required'?tree=>evidence.requirePassed(m[1],tree):undefined;
     return json(r,201,{commit:runtime.commit(m[1],b,verify)});
    }
   }
   return json(r,404,{error:'Not found.'});
  }catch(e){if(!r.headersSent)json(r,e.status>=400&&e.status<=599?e.status:500,{error:e.stderr?.trim().slice(0,450)||e.message.slice(0,450)});else r.destroy();}
 });
 server.once('close',()=>terminals?.close());
 return server.listen(port,'127.0.0.1');
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const paths=(process.argv.length>2?process.argv.slice(2):['.']).map(p=>resolve(p));
 const home=process.env.VAGRANT_ADE_HOME??join(homedir(),'.vagrant-ade');
 const port=Number(process.env.PORT??4312);
 const sshPort=process.env.VAGRANT_SSH_LOCAL_PORT;
 const sshLocalPort=sshPort===undefined?undefined:/^[1-9][0-9]{0,4}$/.test(sshPort)?Number(sshPort):NaN;
 if(sshLocalPort!==undefined&&(!Number.isInteger(sshLocalPort)||sshLocalPort>65535))throw Error('VAGRANT_SSH_LOCAL_PORT must be a TCP port (1–65535).');
 const runtime=createPortfolio({paths,home,pi:process.env.VAGRANT_PI_BIN??'pi',model:process.env.VAGRANT_PI_MODEL});
 const server=serve(runtime,port,{home,enableTerminal:process.env.VAGRANT_DISABLE_TERMINAL!=='1',sshLocalPort});
 server.once('listening',()=>console.log('Vagrant ADE  http://127.0.0.1:'+server.address().port));
 function close(){runtime.close();server.closeAllConnections();server.close();setTimeout(()=>process.exit(0),750).unref();}
 process.once('SIGINT',close);process.once('SIGTERM',close);
}
