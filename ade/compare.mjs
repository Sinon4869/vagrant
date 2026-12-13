import {git} from './runtime.mjs';

const shaOk=s=>typeof s==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const idOk=s=>typeof s==='string'&&/^[a-f0-9]{16}$/.test(s);
const busy=w=>w.handedOff||['starting','running','stopping'].includes(w.status);
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const MAX_FILES=300, MAX_DELTA=220_000;
function numstat(path,base,tree){
 const rows=git(path,['diff','--no-ext-diff','--no-textconv','--no-renames','--numstat','-z',base,tree,'--']).split('\0').filter(Boolean);
 if(rows.length>MAX_FILES)fail('The candidate has too many changed files to compare safely.',413);
 return rows.map(row=>{
  const m=/^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(row);
  if(!m)fail('Git returned an unreadable file summary.',500);
  const [,a,d,file]=m;
  return {file,added:a==='-'?null:Number(a),deleted:d==='-'?null:Number(d),binary:a==='-'||d==='-'};
 });
}
export function compareWorkspaces(runtime,{left,right}){
 if(!idOk(left)||!idOk(right)||left===right)fail('Choose two different workspaces.');
 const a=runtime.detail(left).workspace,b=runtime.detail(right).workspace;
 const ac=runtime.workspaceContext(left),bc=runtime.workspaceContext(right);
 if(ac.root!==bc.root)fail('Choose two workspaces from the same repository.',409);
 if(a.base!==b.base||!shaOk(a.base))fail('Choose workspaces created from the same Git commit.',409);
 if(busy(a)||busy(b))fail('Stop Pi and take back terminal sessions before comparing.',409);
 const ap=runtime.review(left),bp=runtime.review(right);
 if(!shaOk(ap.tree)||!shaOk(bp.tree))fail('Unable to capture the snapshots.',500);
 const side=(w,p,c)=>{
  const files=numstat(c.path,w.base,p.tree);
  return {id:w.id,title:w.title,branch:w.branch,head:p.head,tree:p.tree,files,added:files.reduce((n,f)=>n+(f.added??0),0),deleted:files.reduce((n,f)=>n+(f.deleted??0),0),binary:files.filter(x=>x.binary).length};
 };
 const la=side(a,ap,ac),rb=side(b,bp,bc),names=new Set(rb.files.map(x=>x.file));
 let diff='';
 if(ap.tree!==bp.tree)diff=git(ac.path,['diff','--no-ext-diff','--no-textconv','--no-renames','--src-prefix=left/','--dst-prefix=right/',ap.tree,bp.tree,'--']);
 return {base:a.base,left:la,right:rb,overlap:la.files.filter(x=>names.has(x.file)).map(x=>x.file),
  diff:diff.slice(0,MAX_DELTA),truncated:diff.length>MAX_DELTA,identical:ap.tree===bp.tree};
}
