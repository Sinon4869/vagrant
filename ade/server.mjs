import {createServer} from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {resolve,join} from 'node:path';
import {createPortfolio} from './portfolio.mjs';
import * as editor from './editor.mjs';
import {createReviewTools} from './review-tools.mjs';
import {createTerminals} from './terminal.mjs';

export function serve(runtime,port=4312,{home=runtime.home,enableTerminal=true,frontend='auto'}={}){
 const uiRoot=new URL('./ui/dist/',import.meta.url);
 const hasUI=frontend!=='legacy'&&existsSync(new URL('index.html',uiRoot));
 const terminals=enableTerminal?createTerminals({runtime}):null;
 const reviewTools=home?createReviewTools({runtime,home}):null;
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
  const host='127.0.0.1:'+server.address().port,origin='http://'+host;
  if(q.headers.host!==host||(q.headers.origin&&q.headers.origin!==origin)||q.headers['sec-fetch-site']==='cross-site')return json(r,403,{error:'Loopback origin required.'});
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
   if(q.method==='GET'&&p==='/api/state')return json(r,200,{repo:runtime.name,repositories:runtime.choices?.()??[],workspaces:runtime.list(),key});
   if(q.method==='GET'&&p==='/api/activity'){
    r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
    const forward=()=>{if(!r.write('data: '+JSON.stringify(runtime.list())+'\n\n'))r.destroy();};
    const stop=runtime.watchAll(forward);forward();
    const keep=setInterval(()=>r.write(': heartbeat\n\n'),15000);r.on('close',()=>{stop();clearInterval(keep);});return;
   }
   const m=p.match(/^\/api\/workspaces\/([a-f0-9]{16})(?:\/(diff|events|prompt|abort|commit|handoff|return|archive))?$/);
   if(q.method==='GET'&&m){
    const [,id,op]=m;
    if(!op)return json(r,200,runtime.detail(id));
    if(op==='diff')return json(r,200,runtime.review(id));
    if(op==='events'){
     const snapshot=runtime.detail(id),after=Number(q.headers['last-event-id']??searchParams.get('after')??0);
     r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});r.write(': connected\n\n');
     const forward=(event,workspace)=>{if(!r.write('id: '+event.seq+'\ndata: '+JSON.stringify({event,workspace})+'\n\n'))r.destroy();};
     const stop=runtime.watch(id,forward);
     const missed=snapshot.events.filter(e=>e.seq>after);
     if(missed.length)r.write('event: catchup\nid: '+missed.at(-1).seq+'\ndata: '+JSON.stringify({events:missed,workspace:snapshot.workspace})+'\n\n');
     const keep=setInterval(()=>r.write(': heartbeat\n\n'),15000);r.on('close',()=>{stop();clearInterval(keep);});return;
    }
   }
   if(q.method==='POST'){
    const h=q.headers['x-ade-token'];
    if(q.headers['content-type']?.split(';')[0]!=='application/json'||typeof h!=='string'||Buffer.byteLength(h)!==Buffer.byteLength(key)||!timingSafeEqual(Buffer.from(h),Buffer.from(key)))return json(r,403,{error:'Invalid request token.'});
    const file=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/editor\/(list|read|search|write)$/);
    const term=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/terminal\/(open|read|input|stop)$/);
    const review=p.match(/^\/api\/workspaces\/([a-f0-9]{16})\/review-tools$/);
    const b=await body(q,file?.[2]==='write'?1_600_000:55_000);
    if(file){
     const [,id,mode]=file,w=runtime.detail(id).workspace;
     if(mode==='write'&&(w.archived||w.handedOff||['starting','running','stopping'].includes(w.status)))return json(r,409,{error:'Stop Pi, return its session, or restore this workspace before saving.'});
     const handler={list:editor.listWorkspaceFiles,read:editor.readWorkspaceFile,search:editor.searchWorkspaceFiles,write:editor.writeWorkspaceFile}[mode];
     return json(r,200,await handler(runtime.workspaceContext(id).path,b));
    }
    if(term&&terminals)return json(r,term[2]==='open'?201:200,await terminals[term[2]](term[1],b));
    if(review&&reviewTools)return json(r,200,await reviewTools.action(review[1],b));
    if(p==='/api/workspaces')return json(r,201,runtime.create(b.title,b.ref,b.repo));
    if(m?.[2]==='prompt')return json(r,202,runtime.prompt(m[1],b.message));
    if(m?.[2]==='abort')return json(r,202,runtime.abort(m[1]));
    if(m?.[2]==='handoff')return json(r,200,await runtime.handoff(m[1]));
    if(m?.[2]==='archive')return json(r,200,runtime.archive(m[1],b.archived));
    if(m?.[2]==='return')return json(r,200,runtime.returnControl(m[1]));
    if(m?.[2]==='commit')return json(r,201,{commit:runtime.commit(m[1],b)});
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
 const runtime=createPortfolio({paths,home,pi:process.env.VAGRANT_PI_BIN??'pi',model:process.env.VAGRANT_PI_MODEL});
 const server=serve(runtime,port,{home,enableTerminal:process.env.VAGRANT_DISABLE_TERMINAL!=='1'});
 server.once('listening',()=>console.log('Vagrant ADE  http://127.0.0.1:'+server.address().port));
 function close(){runtime.close();server.closeAllConnections();server.close();setTimeout(()=>process.exit(0),750).unref();}
 process.once('SIGINT',close);process.once('SIGTERM',close);
}
