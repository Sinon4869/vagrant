import {useEffect,useRef,useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {api,readonly,workspacePath} from './client.js';

const names={pass:'通过',fail:'未通过',stale:'旧快照已失效',untested:'未检查'};
export function EvidenceBadge({value}){
 if(!value)return null;
 return <Badge variant={value.status==='fail'?'destructive':value.status==='pass'?'secondary':'outline'}>Git 补丁：{names[value.status]??'未检查'}</Badge>;
}
export function ProjectEvidenceBadge({value}){
 if(!value)return null;
 return <Badge variant={value.status==='fail'?'destructive':value.status==='pass'?'secondary':'outline'}
  title={value.label??undefined}>本地项目测试：{value.status==='untested'?'未运行':names[value.status]??'未运行'}</Badge>;
}
export function EvidencePane({w,tree,loadPatch}){
 const [data,setData]=useState(null),[problem,setProblem]=useState(''),[pending,setPending]=useState(false);
 const [refresh,setRefresh]=useState(0);
 const req=useRef(0),route=workspacePath(w.id,'evidence'),locked=readonly(w);
 useEffect(()=>{
  const id=++req.current;setData(null);setProblem('');setPending(false);
  if(!tree||locked)return;
  api(route,{action:'list'}).then(x=>{if(id===req.current)setData(x);}).catch(e=>{if(id===req.current)setProblem(e.message);});
  return ()=>{req.current++;};
 },[w.id,tree,locked,route,refresh]);
 async function check(){
  if(locked||!tree||pending||data?.tree&&data.tree!==tree)return;
  const id=++req.current;setPending(true);setProblem('');
  try{const d=await api(route,{action:'run-git-check',tree});if(id===req.current)setData(d);}
  catch(e){if(id===req.current)setProblem(e.message);}
  finally{if(id===req.current)setPending(false);}
 }
 const changed=data?.tree&&data.tree!==tree;
 const evidence=data?.history?.find(x=>x.kind==='git-patch');
 const project=data?.project;
 return <section aria-label="快照验证" className="rounded-lg border bg-muted/30 p-3 space-y-2">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16}/>快照验证</h3>
   <Button variant="outline" size="sm" type="button" disabled={locked||!tree||pending||changed} onClick={check}>{pending?'检查中…':'运行 Git 检查'}</Button>
  </div>
  <p className="text-xs text-muted-foreground">Git 检查只检查补丁空白。项目测试由本机 CLI 运行，前后快照一致才记录。</p>
  {tree&&!locked&&<div className="flex items-center gap-2 flex-wrap"><EvidenceBadge value={changed?{status:'stale'}:data?.git}/><ProjectEvidenceBadge value={changed&&project?.status!=='untested'&&project?{status:'stale'}:project}/><code className="text-xs text-muted-foreground">{tree.slice(0,9)}</code></div>}
  {locked&&<p className="text-xs text-muted-foreground">先停止 Pi、接回会话，或恢复工作区，再验证当前改动。</p>}
  {tree&&!locked&&<Button variant="ghost" size="sm" type="button" disabled={pending} onClick={()=>loadPatch().then(()=>setRefresh(x=>x+1)).catch(e=>setProblem(e.message))}>刷新验证结果</Button>}
  {!changed&&!locked&&project?.label&&<p className="text-xs text-muted-foreground break-all">{project.label} · 退出码 {project.exitCode} · {(project.durationMs/1000).toFixed(1)} s</p>}
  {tree&&!locked&&<code className="block break-all text-xs text-muted-foreground">node ade/cli.mjs test {w.id} "单元测试" -- npm test</code>}
  {problem&&<p role="status" className="text-xs text-destructive">{problem}</p>}
  {!changed&&evidence?.tree===tree&&evidence?.output&&<pre className="whitespace-pre-wrap break-all text-xs max-h-32 overflow-auto">{evidence.output}</pre>}
 </section>;
}
