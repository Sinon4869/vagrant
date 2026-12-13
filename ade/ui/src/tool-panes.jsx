import {useEffect,useRef,useState} from 'react';
import {ArrowDownToLine, FileCode2, GitPullRequest, RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Input} from '@/components/ui/input';
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card';
import {api,busy,fileRows,readonly,workspacePath} from './client.js';
import {EvidencePane} from './evidence.jsx';
import {mountWorkspaceEditor} from '../../web/editor.js';
import {createTerminalPane} from '../../web/terminal.js';
import {mountReviewTools} from '../../web/review-tools.js';

const cachedDrafts=new Map();

export function FilePane({w,onChange,onError}){
 const el=useRef(null),controller=useRef(null);
 useEffect(()=>{
  const mount=el.current,id=w.id;
  if(!cachedDrafts.has(id))cachedDrafts.set(id,new Map());
  controller.current=mountWorkspaceEditor(mount,{drafts:cachedDrafts.get(id),request:(op,payload)=>api(workspacePath(id,'editor/'+op),payload??{}),onSaved:onChange});
  return ()=>{controller.current?.dispose?.();controller.current=null;mount.replaceChildren();};
 },[w.id,onChange]);
 useEffect(()=>{controller.current?.setReadOnly?.(readonly(w));},[w.status,w.archived,w.handedOff]);
 return <Card className="m-0 min-h-[34rem] shadow-none"><CardHeader className="flex-row items-center justify-between"><CardTitle className="flex items-center gap-2 text-sm"><FileCode2 size={16}/>工作区文件</CardTitle><Button onClick={()=>Promise.resolve(controller.current?.refresh()).catch(onError)} variant="outline" size="sm"><RefreshCw/>刷新</Button></CardHeader><CardContent><div ref={el} className="native-panel"/></CardContent></Card>;
}

export function TerminalPane({w,onChange}){
 const el=useRef(null),controller=useRef(null);
 useEffect(()=>{
  const mount=el.current;
  if(!controller.current)controller.current=createTerminalPane({mount,api,onChange});
  controller.current.select(w.archived?null:w.id);
  return ()=>controller.current?.select(null);
 },[w.id,w.archived,onChange]);
 return <Card className="m-0 min-h-80 shadow-none"><CardContent>
  {w.archived&&<p role="status" className="text-sm text-muted-foreground">恢复工作区后才能打开人工终端。</p>}
  <div ref={el} className="native-panel" hidden={w.archived}/>
 </CardContent></Card>;
}

export function ReviewPane({w,patch,loadPatch,promptRef,onError,onSuccess}){
 const patchRef=useRef(null), commitRef=useRef(null),review=useRef(null),[selected,choose]=useState(-1),[sending,setSending]=useState(false);
 const [override,setOverride]=useState(null),verify=!(patch?.stamp&&override?.id===w.id&&override?.stamp===patch.stamp);
 const sections=fileRows(patch?.diff), files=(patch?.summary??'').split('\n').filter(Boolean);
 const n=(patch?.diff??'').split('\n').length;
 useEffect(()=>{choose(-1);},[w.id,patch?.stamp]);
 useEffect(()=>{
  const target=patchRef.current, outer=target.parentElement;
  const before=new Set(outer.children);
  review.current=mountReviewTools({api,patchElement:target,commitMessage:commitRef.current,promptMessage:promptRef.current});
  return ()=>{for(const e of [...outer.children])if(!before.has(e))e.remove();review.current=null;};
 },[promptRef]);
 useEffect(()=>{
  const tool=review.current;if(!tool)return;
  tool.update(w,patch);
  tool.resetLines();
  const index=selected<sections.length?selected:-1,text=index<0?(patch?.diff??''):sections[index];
  const offset=index<0?0:sections.slice(0,index).reduce((sum,p)=>sum+p.split('\n').length-1,0);
  const fragment=document.createDocumentFragment();
  if(text)for(const [i,line] of text.split('\n').slice(0,15000).entries()){
   const row=document.createElement('span');
   row.className=line.startsWith('@@')||line.startsWith('diff --git')?'hunk':line.startsWith('+')?'plus':line.startsWith('-')?'minus':'';
   row.textContent=line||' ';
   tool.decorateLine(row,offset+i);
   fragment.append(row);
  }
  patchRef.current.replaceChildren(fragment);patchRef.current.scrollTop=0;
 },[w.id,w.status,w.archived,w.handedOff,patch?.stamp,selected]);
 async function commit(e){
  e.preventDefault();if(readonly(w)||!patch?.summary||n>15000||sending)return;
  setSending(true);
  try{
   const result=await api(workspacePath(w.id,'commit'),{message:commitRef.current.value,stamp:patch.stamp,verification:verify?'required':'skip'});
   commitRef.current.value='';onSuccess('已提交 '+result.commit.slice(0,9));await loadPatch();
  }catch(x){onError(x);await loadPatch().catch(onError);}
  finally{setSending(false);}
 }
 return <Card className="m-0 min-w-0 shadow-none">
  <CardHeader className="gap-2">
   <div className="flex items-center justify-between gap-2"><CardTitle className="flex items-center gap-2 text-sm"><GitPullRequest size={16}/>变更审阅</CardTitle><Button variant="outline" size="sm" onClick={()=>loadPatch().catch(onError)}><RefreshCw/>刷新</Button></div>
   <div className="flex items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">{files.length} 个变更文件</Badge>{n>15000?'改动超过预览上限，请拆小后审阅。':patch?.summary?'核对后提交到当前分支':'暂时没有待审阅的改动'}</div>
  </CardHeader>
  <CardContent className="space-y-3">
   {files.length>0&&files.length===sections.length&&<div className="file-switch" aria-label="变更文件">{['全部差异',...files].map((f,i)=><Button key={i} type="button" size="sm" variant={selected===i-1?'secondary':'ghost'} aria-pressed={selected===i-1} onClick={()=>choose(i-1)} title={f}>{f.replace('\t',' · ')}</Button>)}</div>}
   <EvidencePane w={w} tree={patch?.tree} loadPatch={loadPatch}/>
   <div className="native-panel review-content"><pre ref={patchRef} className="patch-preview" aria-label="Git 差异" tabIndex={0}/></div>
   <form onSubmit={commit} className="space-y-2 border-t pt-3">
    <label htmlFor="commit-message" className="text-xs font-medium">提交消息</label>
    <Input ref={commitRef} id="commit-message" placeholder="docs: explain local setup" maxLength={160} required/>
    <label className="flex items-start gap-2 text-xs text-muted-foreground">
     <input type="checkbox" checked={verify} disabled={sending||readonly(w)||!patch?.stamp}
      onChange={e=>setOverride(e.currentTarget.checked?null:{id:w.id,stamp:patch.stamp})}/>
     仅在当前快照的 Git 检查和本机项目测试都通过时提交
    </label>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>不推送、不创建 PR</span><Button variant="outline" size="sm" type="submit" disabled={readonly(w)||!patch?.summary||sending||n>15000}><ArrowDownToLine/>{verify?'验证后提交':'仅提交，跳过验证'}</Button></div>
   </form>
  </CardContent>
 </Card>;
}
