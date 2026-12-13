import {spawn, execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import {userInfo} from 'node:os';
import {StringDecoder} from 'node:string_decoder';

const bash='/bin/bash', script='/usr/bin/script';
const workspaceId=/^[a-f0-9]{16}$/, sessionId=/^[a-f0-9]{32}$/;
const stopGrace=350;
function fail(message,status=400){throw Object.assign(new Error(message),{status});}

function readGitPointer(file,prefix=''){
 const info=lstatSync(file);
 if(!info.isFile()||info.size>4096)throw Error('Invalid Git pointer.');
 const text=readFileSync(file,'utf8').trim();
 if(!text.startsWith(prefix)||!text.slice(prefix.length).trim()||/[\r\n\0]/.test(text))throw Error('Invalid Git pointer.');
 return resolve(dirname(file),text.slice(prefix.length).trim());
}
function commonGitDir(root){
 const dotgit=join(realpathSync(root),'.git');
 if(lstatSync(dotgit).isDirectory())return realpathSync(dotgit);
 const gitDir=realpathSync(readGitPointer(dotgit,'gitdir:'));
 return realpathSync(readGitPointer(join(gitDir,'commondir')));
}
function checkedCwd(runtime,id){
 if(typeof id!=='string'||!workspaceId.test(id))fail('Workspace not found.',404);
 const context=runtime.workspaceContext?.(id)??{
  root:runtime.root,worktreeRoot:runtime.worktreeRoot,path:runtime.detail(id).workspace.path
 };
 try{
  const {root,worktreeRoot,path}=context;
  if(!isAbsolute(path)||basename(path)!==id||realpathSync(path)!==path||!statSync(path).isDirectory())throw Error();
  if(worktreeRoot&&(realpathSync(worktreeRoot)!==worktreeRoot||path!==join(worktreeRoot,id)))throw Error();
  const dotgit=join(path,'.git'),gitDir=realpathSync(readGitPointer(dotgit,'gitdir:')),common=commonGitDir(root);
  if(dirname(gitDir)!==join(common,'worktrees')||
     realpathSync(readGitPointer(join(gitDir,'commondir')))!==common||
     readGitPointer(join(gitDir,'gitdir'))!==dotgit)throw Error();
  return path;
 }catch{fail('Workspace is no longer a registered local Git worktree.',409);}
}
function terminalEnv(){
 const {username,homedir}=userInfo();
 // In particular, do not inherit credentials, BASH_ENV, exported functions, or loader variables.
 return {
  HOME:homedir,USER:username,LOGNAME:username,SHELL:bash,TERM:'dumb',HISTFILE:'/dev/null',INPUTRC:'/dev/null',
  PATH:process.env.PATH||'/usr/local/bin:/usr/bin:/bin',
  LANG:process.env.LANG||'en_US.UTF-8',
 };
}
function hasUtilLinuxScript(){
 if(process.platform!=='linux')return false;
 try{return /script from util-linux/i.test(execFileSync(script,['--version'],{
  env:{LC_ALL:'C'},encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:1000,maxBuffer:4096
 }));}catch{return false;}
}
function presentation(){
 const decoder=new StringDecoder('utf8');let phase='';
 return (data,last=false)=>{
  let out='';
  for(const ch of (last?decoder.end():decoder.write(data))){
   if(phase==='return'){phase=ch==='\\'?'':'string';continue;}
   if(phase==='string'){if(ch==='\x07'||ch==='\x9c')phase='';else if(ch==='\x1b')phase='return';continue;}
   if(ch==='\x1b'){phase='esc';continue;}
   if(phase==='esc'){
    phase=ch==='['?'csi':']PX^_'.includes(ch)?'string':ch>=' '&&ch<='/'?'esc':'';
    continue;
   }
   if(phase==='csi'){if(ch>='@'&&ch<='~')phase='';continue;}
   if(ch==='\x9b'){phase='csi';continue;}
   if('\x90\x98\x9d\x9e\x9f'.includes(ch)){phase='string';continue;}
   if(ch==='\n'||ch==='\t'||(ch>=' '&&(ch<'\x7f'||ch>'\x9f')&&!/[\u202a-\u202e\u2066-\u2069]/.test(ch)))out+=ch;
  }
  return out;
 };
}

export function createTerminals({
 runtime,maxSessions=4,maxOutputChars=60_000,maxTotalBytes=8*1024*1024,
 leaseMs=150_000,idleMs=30*60_000,retentionMs=60_000,pty='auto'
}){
 const sessions=new Map(),byWorkspace=new Map();
 let enabled=true,canPty;
 const now=()=>Date.now(),live=s=>s.status==='running'||s.status==='starting';
 const view=s=>({session:s.id,mode:s.mode,status:s.status,reason:s.reason,exitCode:s.exitCode});
 function append(s,text){
  if(!text)return;
  const bytes=text.length;
  // Split oversized decoded chunks without splitting an emoji's surrogate pair sooner than necessary.
  let cut=Math.max(0,bytes-maxOutputChars);
  if(cut&&(text.charCodeAt(cut)&0xfc00)===0xdc00)cut++;
  if(cut){text=text.slice(cut);s.output=[];s.size=0;s.seq++;}
  s.output.push({seq:++s.seq,text});
  s.size+=text.length;
  while(s.size>maxOutputChars||s.output.length>128)s.size-=s.output.shift().text.length;
 }
 function signal(group,sig){
  if(!Number.isSafeInteger(group)||group<2||group===process.pid)return;
  try{process.kill(-group,sig);}catch{/* The process group may already be gone. */}
 }
 function terminate(s,reason=null){
  if(s.status==='closed')return;
  if(reason&&s.reason===null)s.reason=reason;
  s.status='stopping';
  if(s.killTimer)return;
  clearTimeout(s.bootTimer);
  s.child.stdin.destroy();
  signal(s.shellGroup,'SIGTERM');
  signal(s.child.pid,'SIGTERM');
  s.killTimer=setTimeout(()=>{
   signal(s.shellGroup,'SIGKILL');signal(s.child.pid,'SIGKILL');
  },stopGrace);
  s.killTimer.unref();
 }
 function expire(){
  for(const [id,s] of sessions){
   if(s.status==='closed'){
    if(now()-s.lastSeen>retentionMs)sessions.delete(id);
   }else if(live(s)){
    if(now()-s.lastSeen>leaseMs)terminate(s,'disconnected');
    else if(now()-s.lastInput>idleMs)terminate(s,'idle');
   }
  }
 }
 function get(id,{session}={}){
  expire();
  const s=typeof session==='string'&&sessionId.test(session)?sessions.get(session):null;
  if(!s||s.workspace!==id)fail('Terminal session not found.',404);
  return s;
 }
 const sweep=setInterval(expire,Math.max(10,Math.min(1000,Math.floor(leaseMs/2),Math.floor(idleMs/2),Math.floor(retentionMs/2))));
 sweep.unref();
 function open(id,body={}){
  if(Object.keys(body).length)fail('Opening a terminal does not accept a command or directory.');
  if(!enabled)fail('Terminals are shutting down.',503);
  expire();
  if(byWorkspace.has(id))fail('A terminal for this workspace is already open.',409);
  if(byWorkspace.size>=maxSessions)fail('All terminal slots are in use.',409);
  const cwd=checkedCwd(runtime,id);
  canPty??=pty!=='off'&&hasUtilLinuxScript();
  const mode=canPty?'pty':'pipe';
  // util-linux creates a separate session for its shell. Report its group over a
  // private inherited pipe, then close that descriptor before reading user input.
  // This is fixed transport setup. No request data is included in argv or the env.
  const entry='printf "%s\\n" "$$" >&3 || exit 1; exec 3>&-; exec /bin/bash --noprofile --norc -s';
  const env=terminalEnv();
  const child=spawn(mode==='pty'?script:bash,mode==='pty'
   ?['-q','-f','-e','-c',entry,'/dev/null']:['--noprofile','--norc','-s'],
   {cwd,env,shell:false,detached:true,stdio:mode==='pty'?['pipe','pipe','pipe','pipe']:['pipe','pipe','pipe']});
  const s={id:randomBytes(16).toString('hex'),workspace:id,mode,status:'starting',child,
   lastSeen:now(),lastInput:now(),reason:null,exitCode:null,seq:0,output:[],size:0,total:0,
   shellGroup:null,killTimer:null,bootTimer:null,rate:{at:now(),count:0}};
  byWorkspace.set(id,s);sessions.set(s.id,s);
  for(const [key,previous] of sessions){
   if(sessions.size<=maxSessions*3)break;
   if(previous.status==='closed')sessions.delete(key);
  }
  s.bootTimer=setTimeout(()=>{if(s.status==='starting')terminate(s,'startup-timeout');},5000);
  s.bootTimer.unref();
  function started(){
   if(s.status!=='starting')return;
   clearTimeout(s.bootTimer);s.status='running';
  }
  if(mode==='pty'){
   let handshake='';
   child.stdio[3].on('error',()=>{if(s.status==='starting')terminate(s,'startup-failed');});
   child.stdio[3].on('data',data=>{
    handshake+=data.toString('ascii');
    if(handshake.length>24){terminate(s,'startup-failed');return;}
    if(!handshake.endsWith('\n'))return;
    const pg=Number(handshake.trim());
    if(!/^[1-9]\d*\n$/.test(handshake)||!Number.isSafeInteger(pg)||pg<2||pg===child.pid||pg===process.pid){terminate(s,'startup-failed');return;}
    s.shellGroup=pg;
    if(s.status==='stopping')signal(pg,'SIGTERM');else started();
   });
  }else child.on('spawn',started);
  const decoders=[presentation(),presentation()];
  [child.stdout,child.stderr].forEach((stream,i)=>{
   stream.on('error',()=>{if(live(s))terminate(s,'output-failed');});
   stream.on('data',chunk=>{
    if(s.total>=maxTotalBytes)return;
    const take=Math.min(maxTotalBytes-s.total,chunk.length);
    s.total+=take;
    append(s,decoders[i](chunk.subarray(0,take)));
    if(s.total>=maxTotalBytes)terminate(s,'output-limit');
   });
  });
  child.stdin.on('error',()=>{if(live(s))terminate(s,'input-closed');});
  child.on('error',()=>{terminate(s,'startup-failed');});
  // Shells that exit while leaving a child with inherited stdout otherwise keep Node's pipes open.
  child.once('exit',()=>{if(s.status!=='stopping')terminate(s);});
  child.once('close',(code,sig)=>{
   clearTimeout(s.bootTimer);
   for(const decode of decoders)append(s,decode(null,true));
   s.exitCode=Number.isInteger(code)?code:null;
   if(s.reason===null)s.reason=sig?'signal':'exited';
   s.status='closed';s.lastSeen=now();
   if(byWorkspace.get(id)===s)byWorkspace.delete(id);
  });
  return view(s);
 }
 function read(id,body={}){
  const s=get(id,body),after=body.after??0;
  if(!Number.isSafeInteger(after)||after<0||after>s.seq)fail('Invalid terminal output cursor.');
  if(s.status!=='closed')s.lastSeen=now();
  return {...view(s),cursor:s.seq,truncated:after<(s.output[0]?.seq??s.seq+1)-1,
   output:s.output.filter(item=>item.seq>after).map(item=>item.text).join('')};
 }
 function input(id,body={}){
  const s=get(id,body);
  if(s.status!=='running')fail('Terminal is not accepting input.',409);
  let bytes;
  if(body.interrupt===true&&body.line===undefined){
   if(s.mode!=='pty')fail('This terminal does not support Ctrl+C. Stop the terminal instead.',409);
   bytes='\x03';
  }else if(body.interrupt===undefined&&typeof body.line==='string'&&Buffer.byteLength(body.line)<=4000&&
    !/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/.test(body.line)){
   bytes=body.line+'\n';
  }else fail('Enter one line of input (max 4,000 UTF-8 bytes, without control characters).');
  if(now()-s.rate.at>=1000)s.rate={at:now(),count:0};
  if(s.rate.count>=12||s.child.stdin.writableLength>16_384)fail('Terminal input is backed up. Wait before typing more.',429);
  if(!s.child.stdin.writable)fail('Terminal input is no longer open.',409);
  s.rate.count++;s.lastInput=s.lastSeen=now();s.child.stdin.write(bytes);
  return view(s);
 }
 function stop(id,body={}){
  const s=get(id,body);
  if(live(s))terminate(s,'stopped');
  return view(s);
 }
 function close(){
  enabled=false;clearInterval(sweep);
  for(const s of byWorkspace.values())terminate(s,'shutdown');
 }
 return {open,read,input,stop,close,hasOpen:id=>byWorkspace.has(id)};
}
