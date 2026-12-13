import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
import {createRuntime,git,validateArchiveBatch} from './runtime.mjs';

export function describeRepos(paths){
 const all=new Map();
 for(const path of paths){
  const root=realpathSync(git(realpathSync(path),['rev-parse','--show-toplevel']).trim());
  const key=createHash('sha256').update(root).digest('hex').slice(0,12);
  all.set(key,root);
 }
 return all;
}
export function createPortfolio({paths,home,pi,piArgs,model}){
 const instances=new Map();
 const repos=describeRepos(paths),legacy=existsSync(join(home,'state.json'));
 if(legacy&&repos.size!==1)throw Error('The selected state directory is a legacy single-repository directory. Start it with one repository or use a new portfolio directory.');
 for(const [id,root] of repos){
  const runtime=createRuntime({root,home:legacy?home:join(home,id),pi,piArgs,model});instances.set(id,runtime);
 }
 if(!instances.size)throw Error('At least one trusted repository is needed.');
 const choices=()=>[...instances].map(([id,r])=>({id,name:r.name,root:r.root}));
 const list=()=>[...instances].flatMap(([repo,r])=>r.list().map(w=>({...w,repo}))).sort((a,b)=>b.updated.localeCompare(a.updated));
 function resolve(key){
  for(const [repo,r] of instances)if(r.list().some(w=>w.id===key))return {repo,r};
  throw Object.assign(new Error('Workspace not found.'),{status:404});
 }
 function pick(id){
  const key=id??instances.keys().next().value, r=instances.get(key);
  if(!r)throw Object.assign(new Error('Repository not configured.'),{status:404});
  return {key,r};
 }
 const bind=(mode,k,...args)=>resolve(k).r[mode](k,...args);
 return {
  name:instances.size===1?instances.values().next().value.name:'Vagrant',
  home,choices,list,
  create(title,ref,repo){const {key,r}=pick(repo);return {...r.create(title,ref),repo:key};},
  detail(k){const {r,repo}=resolve(k),data=r.detail(k);data.workspace.repo=repo;return data;},
  workspaceContext:(k)=>bind('workspaceContext',k),
  review:(k)=>bind('review',k),
  commit:(k,b,verify)=>bind('commit',k,b,verify),
  prompt:(k,message)=>({...bind('prompt',k,message),repo:resolve(k).repo}),
  abort:(k)=>({...bind('abort',k),repo:resolve(k).repo}),
  handoff:async k=>{const {r,repo}=resolve(k),d=await r.handoff(k);return {...d,workspace:{...d.workspace,repo}};},
  archive:(k,a)=>({...bind('archive',k,a),repo:resolve(k).repo}),
  archiveMany(keys,value){
   validateArchiveBatch(keys,value);
   const owners=keys.map(resolve),first=owners[0];
   if(owners.some(owner=>owner.repo!==first.repo))
    throw Object.assign(Error('批量操作只能在同一仓库内完成；没有工作区被改动。'),{status:409});
   return first.r.archiveMany(keys,value).map(w=>({...w,repo:first.repo}));
  },
  updateCard(k,b){const {r,repo}=resolve(k);return {...r.updateCard(k,b),repo};},
  returnControl:k=>({...bind('returnControl',k),repo:resolve(k).repo}),
  watch(k,fn){const {r,repo}=resolve(k);return r.watch(k,(e,w)=>fn(e,{...w,repo}));},
  watchAll(fn){const stop=[...instances.values()].map(r=>r.watchAll(fn));return ()=>stop.forEach(close=>close());},
  close(){for(const r of instances.values())r.close();}
 };
}
