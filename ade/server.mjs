import {createServer} from 'node:http';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {resolve,join} from 'node:path';
import {createRuntime,git} from './runtime.mjs';

export function serve(runtime,port=4312){
 const key=randomBytes(32).toString('hex');
 const assets={
  '/':['index.html','text/html; charset=utf-8'],
  '/app.js':['app.js','text/javascript; charset=utf-8'],
  '/style.css':['style.css','text/css; charset=utf-8']
 };
 const json=(r,code,value)=>{r.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});r.end(JSON.stringify(value));};
 const body=async q=>{
  let n=0, parts=[];
  for await(const c of q){n+=c.length;if(n>55_000)throw Object.assign(new Error('Request too large.'),{status:413});parts.push(c);}
  try{const v=JSON.parse(Buffer.concat(parts));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}
  catch{throw Object.assign(new Error('Expected a JSON object.'),{status:400});}
 };
 const server=createServer(async(q,r)=>{
  r.setHeader('Cache-Control','no-store');
  r.setHeader('X-Content-Type-Options','nosniff');
  r.setHeader('Referrer-Policy','no-referrer');
  r.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
  const host='127.0.0.1:'+server.address().port,origin='http://'+host;
  if(q.headers.host!==host||(q.headers.origin&&q.headers.origin!==origin)||q.headers['sec-fetch-site']==='cross-site')return json(r,403,{error:'Loopback origin required.'});
  try{
   const {pathname:p,searchParams}=new URL(q.url,origin);
   if(q.method==='GET'&&assets[p]){
    const [file,type]=assets[p];r.writeHead(200,{'Content-Type':type});return r.end(readFileSync(new URL('./web/'+file,import.meta.url)));
   }
   if(q.method==='GET'&&p==='/api/state')return json(r,200,{repo:runtime.name,workspaces:runtime.list(),key});
   if(q.method==='GET'&&p==='/api/activity'){
    r.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
    const forward=()=>{if(!r.write('data: '+JSON.stringify(runtime.list())+'\n\n'))r.destroy();};
    const stop=runtime.watchAll(forward);forward();
    const keep=setInterval(()=>r.write(': heartbeat\n\n'),15000);r.on('close',()=>{stop();clearInterval(keep);});return;
   }
   const m=p.match(/^\/api\/workspaces\/([a-f0-9]{16})(?:\/(diff|events|prompt|abort|commit))?$/);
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
    const b=await body(q);
    if(p==='/api/workspaces')return json(r,201,runtime.create(b.title,b.ref));
    if(m?.[2]==='prompt')return json(r,202,runtime.prompt(m[1],b.message));
    if(m?.[2]==='abort')return json(r,202,runtime.abort(m[1]));
    if(m?.[2]==='commit')return json(r,201,{commit:runtime.commit(m[1],b)});
   }
   return json(r,404,{error:'Not found.'});
  }catch(e){if(!r.headersSent)json(r,e.status>=400&&e.status<=599?e.status:500,{error:e.stderr?.trim().slice(0,450)||e.message.slice(0,450)});else r.destroy();}
 });
 return server.listen(port,'127.0.0.1');
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const root=git(resolve(process.argv[2]??'.'),['rev-parse','--show-toplevel']).trim();
 const key=createHash('sha256').update(root).digest('hex').slice(0,12);
 const home=process.env.VAGRANT_ADE_HOME??join(homedir(),'.vagrant-ade',key);
 const port=Number(process.env.PORT??4312);
 const runtime=createRuntime({root,home,pi:process.env.VAGRANT_PI_BIN??'pi',model:process.env.VAGRANT_PI_MODEL});
 const server=serve(runtime,port);
 server.once('listening',()=>console.log('Vagrant ADE  http://127.0.0.1:'+server.address().port));
 function close(){runtime.close();server.closeAllConnections();server.close();setTimeout(()=>process.exit(0),750).unref();}
 process.once('SIGINT',close);process.once('SIGTERM',close);
}
