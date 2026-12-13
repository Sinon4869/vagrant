import {createHash, randomBytes} from 'node:crypto';
import {closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const MAX_FILE = 256 * 1024;
const MAX_LIST = 420;
const MAX_RESULTS = 100;
const O_DIRECTORY = constants.O_DIRECTORY ?? 0;
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = constants.O_NONBLOCK ?? 0;
const directoryFlags = constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK;
const pinned = process.platform === 'linux' && (() => {try{return realpathSync('/proc/self/fd').startsWith('/proc/');}catch{return false;}})();
const approvedDotFiles = new Set(['.editorconfig','.gitattributes','.gitignore','.gitkeep','.dockerignore','.npmignore','.prettierignore','.eslintignore']);
const hiddenDirs = new Set(['node_modules','__pycache__']);
const binaryControl = /[\x00-\x08\x0B\x0E-\x1F\x7F]/;
const decode = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const st = p => lstatSync(p,{bigint:true});
const fdStat = fd => fstatSync(fd,{bigint:true});
const sameEntry = (a,b) => a.dev===b.dev && a.ino===b.ino;
const unchanged = (a,b) => sameEntry(a,b) && a.size===b.size && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs;
function fail(message,status=400){throw Object.assign(Error(message),{status,statusCode:status});}
function conflict(){fail('File changed outside this editor. Reload before saving.',409);}
function fsResult(fn){
 try{return fn();}catch(e){
  if(e.status)throw e;
  if(['ENOENT','ENOTDIR'].includes(e.code))fail('Workspace item not found.',404);
  if(['ELOOP','EACCES','EPERM','EROFS'].includes(e.code))fail('This workspace item cannot be accessed.',403);
  fail('Workspace file operation failed.',500);
 }
}
function hidden(name){
 const n=name.toLowerCase();
 if(n.startsWith('.'))return !approvedDotFiles.has(n);
 return hiddenDirs.has(n) || /(?:^|[_.-])(?:credentials?|secrets?|private[-_]?keys?|service[-_]?account|client[-_]?secret)(?:$|[_.-])|^(?:id_(?:ed25519|ecdsa|dsa|rsa)(?:\.pub)?|kubeconfig|known_hosts|authorized_keys|passwd|shadow)$|\.(?:pem|key|pfx|p12|jks|kdbx|keystore|gpg|age|tfstate|tfvars)(?:$|\.)/i.test(n);
}
function usable(name){return !!name&&name!=='.'&&name!=='..'&&!/[\\/:\x00-\x1f\x7f]/.test(name);}
function partsOf(input='',rootOk=false){
 if(input===''&&rootOk)return [];
 if(typeof input!=='string'||input.length>1024||!input.isWellFormed())fail('Expected a relative workspace path.');
 const parts=input.split('/');
 if(parts.length>32||parts.some(part=>!usable(part)))fail('Expected a relative workspace path.');
 if(parts.some(hidden))fail('Hidden and credential paths are excluded.',403);
 return parts;
}
function openDir(workspace,parts){
 const before=st(workspace);
 if(!before.isDirectory()||before.isSymbolicLink())fail('Invalid workspace directory.',403);
 const absolute=realpathSync(workspace);
 const handles=[];
 let real=absolute;
 const append=(path,expected)=>{
  if(!expected.isDirectory()||expected.isSymbolicLink())fail('Symbolic links and special files are excluded.',403);
  const fd=openSync(path,directoryFlags);
  handles.push({fd,real,expected});
  if(!sameEntry(expected,fdStat(fd)))conflict();
 };
 const close=()=>{for(const {fd} of handles.reverse())closeSync(fd);};
 const address=(name='')=>{
  const last=handles.at(-1);
  const base=pinned?'/proc/self/fd/'+last.fd:last.real;
  return name?join(base,name):base;
 };
 const verify=()=>{
  if(!sameEntry(before,st(workspace)))conflict();
  for(const {real,expected} of handles){
   const current=st(real);
   if(!current.isDirectory()||!sameEntry(expected,current))conflict();
  }
 };
 try{
  append(real,before);
  for(const part of parts){const path=address(part);real=join(real,part);append(path,st(path));}
  verify();
  return {address,verify,close};
 }catch(e){close();throw e;}
}
function inDir(workspace,parts,fn){
 const dir=openDir(workspace,parts);
 try{return fn(dir);}finally{dir.close();}
}
function entriesOf(dir,scanLimit){
 const found=[];let count=0, truncated=false;
 const cursor=opendirSync(dir.address());
 try{
  for(let item;(item=cursor.readSync());){
   if(++count>scanLimit){truncated=true;break;}
   if(!usable(item.name)||hidden(item.name)||(!item.isDirectory()&&!item.isFile()))continue;
   found.push({name:item.name,kind:item.isDirectory()?'directory':'file'});
  }
 }finally{cursor.closeSync();}
 dir.verify();
 found.sort((a,b)=>(a.kind==='directory'?0:1)-(b.kind==='directory'?0:1)||a.name.localeCompare(b.name)||Number(a.name>b.name)-Number(a.name<b.name));
 return {found,truncated,count};
}
export function listWorkspaceFiles(workspace,{path=''}={}){
 return fsResult(()=>{
  const parts=partsOf(path,true);
  return inDir(workspace,parts,dir=>{
   const {found,truncated}=entriesOf(dir,2400);
   return {path,entries:found.slice(0,MAX_LIST).map(x=>({...x,path:(path?path+'/':'')+x.name})),truncated:truncated||found.length>MAX_LIST};
  });
 });
}
function fileType(path){
 if(/\.(?:md|mdx|mkd|markdown)$/i.test(path))return 'markdown';
 if(/\.json$/i.test(path))return 'json';
 return 'text';
}
function encodeRevision(bytes,state){
 return createHash('sha256').update([state.dev,state.ino,state.size,state.mtimeNs,state.ctimeNs].join(':')+':').update(bytes).digest('hex');
}
function snapshot(dir,name){
 const path=dir.address(name);
 const before=st(path);
 if(!before.isFile()||before.nlink!==1n)fail('Symbolic links, hard links and special files are excluded.',403);
 if(before.size>BigInt(MAX_FILE))fail('Text files are limited to 256 KiB.',413);
 const fd=openSync(path,constants.O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
 try{
  const current=fdStat(fd);
  if(!current.isFile()||current.nlink!==1n||!unchanged(before,current))conflict();
  const buffer=Buffer.allocUnsafe(Number(current.size)+1);
  let length=0;
  while(length<buffer.length){
   const n=readSync(fd,buffer,length,buffer.length-length,null);
   if(!n)break;
   length+=n;
  }
  const after=fdStat(fd);
  if(length!==Number(current.size)||!unchanged(current,after)||!unchanged(after,st(path)))conflict();
  dir.verify();
  const bytes=buffer.subarray(0,length);
  let content;
  try{content=decode.decode(bytes);}catch{fail('Only UTF-8 text files can be opened.',415);}
  if(binaryControl.test(content))fail('Only UTF-8 text files can be opened.',415);
  return {content,bytes,state:after,revision:encodeRevision(bytes,after)};
 }finally{closeSync(fd);}
}
function fileView(path,data){
 return {path,content:data.content,revision:data.revision,bytes:data.bytes.length,preview:fileType(path)};
}
export function readWorkspaceFile(workspace,{path}={}){
 return fsResult(()=>{
  const parts=partsOf(path);
  const name=parts.pop();
  return inDir(workspace,parts,dir=>fileView(path,snapshot(dir,name)));
 });
}
export function writeWorkspaceFile(workspace,{path,content,revision}={}){
 return fsResult(()=>{
  const parts=partsOf(path);
  if(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision))fail('A valid file revision is required.');
  if(typeof content!=='string'||binaryControl.test(content)||!content.isWellFormed())fail('Expected UTF-8 text.');
  if(Buffer.byteLength(content)>MAX_FILE)fail('Text files are limited to 256 KiB.',413);
  const bytes=Buffer.from(content);
  const name=parts.pop();
  return inDir(workspace,parts,dir=>{
   const current=snapshot(dir,name);
   if(current.revision!==revision)conflict();
   if(current.bytes.equals(bytes))return fileView(path,current);
   if(!(current.state.mode&0o222n))fail('This workspace file is read-only.',403);
   const temp=dir.address('.vagrant-edit-'+randomBytes(12).toString('hex'));
   const fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600);
   let renamed=false;
   try{
    writeFileSync(fd,bytes);
    fchmodSync(fd,Number(current.state.mode&0o777n));
    if(snapshot(dir,name).revision!==revision)conflict();
    dir.verify();
    renameSync(temp,dir.address(name));
    renamed=true;
    const saved=snapshot(dir,name);
    if(!sameEntry(saved.state,fdStat(fd))||!saved.bytes.equals(bytes))conflict();
    return fileView(path,saved);
   }finally{
    closeSync(fd);
    if(!renamed)try{unlinkSync(temp);}catch{}
   }
  });
 });
}
export function searchWorkspaceFiles(workspace,{query,path=''}={}){
 return fsResult(()=>{
  const root=partsOf(path,true);
  if(typeof query!=='string'||!(query=query.trim())||query.length>160||/[\x00-\x1f\x7f]/.test(query))fail('Enter a search query of 1–160 characters.');
  const needle=new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'),'iu');
  const results=[];
  let scanned=0, files=0, bytes=0, truncated=false;
  const until=performance.now()+900;
  const atLimit=()=>results.length>=MAX_RESULTS||scanned>=6200||files>=1200||bytes>=8*1024*1024||performance.now()>until;
  function walk(parts){
   if(parts.length>30){truncated=true;return;}
   inDir(workspace,parts,dir=>{
    const batch=entriesOf(dir,Math.min(900,Math.max(1,6200-scanned)));
    scanned+=batch.count;
    truncated||=batch.truncated;
    for(const entry of batch.found){
     if(atLimit()){truncated=true;return;}
     if(entry.kind!=='file')continue;
     const path=[...parts,entry.name].join('/');
     if(needle.test(path))results.push({path,kind:'name'});
     if(atLimit()){truncated=true;return;}
     let data;
     try{files++;data=snapshot(dir,entry.name);}catch(e){
      if(e.status&&e.status!==500||['ENOENT','ENOTDIR','ELOOP','EACCES','EPERM'].includes(e.code))continue;
      throw e;
     }
     bytes+=data.bytes.length;
     if(!needle.test(data.content))continue;
     let line=0;
     for(const row of data.content.split(/\r\n|\r|\n/)){
      line++;
      const match=needle.exec(row);
      if(!match)continue;
      const start=Math.max(0,match.index-44);
      const preview=(start?'…':'')+row.slice(start,start+210)+(row.length>start+210?'…':'');
      results.push({path,kind:'content',line,column:match.index+1,preview});
      if(atLimit()){truncated=true;return;}
     }
    }
    for(const entry of batch.found){
     if(atLimit()){truncated=true;return;}
     if(entry.kind!=='directory')continue;
     try{walk([...parts,entry.name]);}catch(e){
      if([403,404,409].includes(e.status)||['ENOENT','ENOTDIR','ELOOP','EACCES','EPERM'].includes(e.code)){truncated=true;continue;}
      throw e;
     }
    }
   });
  }
  walk(root);
  return {query,path,results,truncated};
 });
}
