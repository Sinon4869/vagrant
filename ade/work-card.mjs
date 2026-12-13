import {randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const stages=new Set(['todo','in-progress','blocked','in-review','completed']);
const initial=Object.freeze({revision:0,stage:'todo',note:'',pinned:false,updatedAt:null});
const allowed=new Set(['revision','stage','note','pinned']);
const fields=['stage','note','pinned'];
const validRevision=x=>Number.isSafeInteger(x)&&x>=0;
function fail(message,status=400){throw Object.assign(Error(message),{status});}

export function createWorkCards(home){
 const dir=join(home,'work-cards');
 const pathFor=id=>{
  if(!/^[a-f0-9]{16}$/.test(id))fail('Invalid workspace card ID.');
  return join(dir,id+'.json');
 };
 function readPath(path){
  try{
   const stored=JSON.parse(readFileSync(path,'utf8'));
   if(!stored||!validRevision(stored.revision)||stored.revision===0||!stages.has(stored.stage)||
    typeof stored.note!=='string'||stored.note.length>1000||typeof stored.pinned!=='boolean'||
    typeof stored.updatedAt!=='string'||!Number.isFinite(Date.parse(stored.updatedAt)))
    fail('Workspace card could not be read.',500);
   return {revision:stored.revision,stage:stored.stage,note:stored.note,pinned:stored.pinned,updatedAt:stored.updatedAt};
  }catch(error){
   if(error.code==='ENOENT')return {...initial};
   fail('Workspace card could not be read.',500);
  }
 }
 function update(id,body){
  if(!body||Array.isArray(body)||!validRevision(body.revision)||Object.keys(body).some(key=>!allowed.has(key))||
    !fields.some(key=>Object.hasOwn(body,key)))fail('Send the current card revision and at least one card field.');
  if(Object.hasOwn(body,'stage')&&!stages.has(body.stage))fail('Choose a supported workspace stage.');
  if(Object.hasOwn(body,'note')&&(typeof body.note!=='string'||body.note.length>1000||
    /[\p{Cc}\p{Cf}]/u.test(body.note.replace(/[\r\n\t]/g,''))))fail('Write a plain-text note of up to 1000 characters.');
  if(Object.hasOwn(body,'pinned')&&typeof body.pinned!=='boolean')fail('Choose whether to pin this workspace.');
  // The running workbench is the sole writer; UI and CLI both use its API.
  // Synchronous read/compare/rename cannot interleave inside that server.
  const path=pathFor(id);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=path+'.'+randomBytes(8).toString('hex')+'.tmp';
  try{
   const current=readPath(path);
   if(current.revision!==body.revision)fail('This workspace card changed. Reload it before saving.',409);
   const next={...current};
   for(const key of fields)if(Object.hasOwn(body,key))next[key]=key==='note'?body.note.replace(/\r\n?/g,'\n').trim():body[key];
   const changed=fields.some(key=>next[key]!==current[key]);
   if(!changed)return {card:current,changed:false};
   next.revision++;next.updatedAt=new Date().toISOString();
   writeFileSync(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});
   renameSync(tmp,path);
   return {card:next,changed:true};
  }finally{
   rmSync(tmp,{force:true});
  }
 }
 return {get:id=>readPath(pathFor(id)),update};
}
