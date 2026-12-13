import {useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity,Archive,ArrowRight,Braces,ChevronRight,CircleStop,Copy,FolderGit2,GitBranch,Layers3,MessageSquare,Monitor,Pin,Plus,RotateCcw,Search,Send,Terminal} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {ScrollArea} from '@/components/ui/scroll-area';
import {Separator} from '@/components/ui/separator';
import {Tabs,TabsContent,TabsList,TabsTrigger} from '@/components/ui/tabs';
import {Textarea} from '@/components/ui/textarea';
import {api,appendEvents,busy,label,parseTasks,readonly,workspacePath} from './client.js';
import {FilePane,ReviewPane,TerminalPane} from './tool-panes.jsx';
import {CompareDialog} from './compare.jsx';
import {WorkspaceCard,cardOf,newerCard,stageOf,stages} from './work-card.jsx';
import './index.css';
import '../../web/editor.css';

const storage={get(k){try{return localStorage.getItem(k);}catch{return null;}},set(k,v){try{localStorage.setItem(k,v);}catch{}}};
const quote=s=>"'"+String(s).replaceAll("'","'\"'\"'")+"'";
const kind={assistant:'Pi',user:'你',tool:'工具',state:'状态',diagnostic:'诊断'};
const appearance=w=>w.status==='failed'?'destructive':busy(w.status)||w.status==='review'?'secondary':'outline';
function RunBadge({w}){return <Badge variant={appearance(w)} className={busy(w.status)?'live-badge':''}>{label(w)}</Badge>;}
function DraftDialog({open,setOpen,repos,onCreate}){
 const [ title,setTitle ]=useState(''),[ref,setRef]=useState('HEAD'),[repo,setRepo]=useState(''),[batch,setBatch]=useState(''),[useBatch,setBatchMode]=useState(false),[wait,setWait]=useState(false),[error,setError]=useState('');
 async function submit(e){
  e.preventDefault();setError('');setWait(true);
  try{
   const ids=await onCreate(parseTasks(title,useBatch?batch:''),ref.trim(),repo||repos[0]?.id);
   setTitle('');setBatch('');setOpen(false);return ids;
  }catch(e){setError(e.message);if(e.remaining)setBatch(e.remaining.join('\n'));}
  finally{setWait(false);}
 }
 return <Dialog open={open} onOpenChange={x=>{if(!wait){setOpen(x);setError('');}}}><DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle>新建工作区</DialogTitle><DialogDescription>从 Git 分支、标签或提交开始。每项任务使用独立 worktree。</DialogDescription></DialogHeader>
 <form onSubmit={submit} className="space-y-4">
  {repos.length>1&&<label className="field">Git 仓库<select value={repo||repos[0]?.id} onChange={e=>setRepo(e.target.value)}>{repos.map(r=><option key={r.id} value={r.id}>{r.name} · {r.root}</option>)}</select></label>}
  {useBatch?<label className="field">任务列表（每行一个）<Textarea autoFocus value={batch} onChange={e=>setBatch(e.target.value)} rows={4} maxLength={650}/></label>:<label className="field">工作区名称<Input autoFocus value={title} onChange={e=>setTitle(e.target.value)} placeholder="例如：优化项目配置" maxLength={100}/></label>}
  <label className="field">基础引用<Input value={ref} onChange={e=>setRef(e.target.value)} required maxLength={180}/></label>
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  <DialogFooter><Button type="button" variant="ghost" onClick={()=>setBatchMode(x=>!x)} disabled={wait}>{useBatch?'切到单任务':'批量创建'}</Button><Button type="submit" disabled={wait}>{wait?'创建中…':'创建工作区'}<ArrowRight/></Button></DialogFooter>
 </form></DialogContent></Dialog>;
}
function Conversation({w,events,promptRef,onSend,onError,onAction,pending,follow,linkState,historyGap,piProblem}){
 const end=useRef(null);
 const groups=events.reduce((a,e)=>{
  if(e.kind==='assistant'&&a.at(-1)?.kind==='assistant')a.at(-1).text+=e.text;else a.push({...e});return a;
 },[]);
 useEffect(()=>{if(follow.current)end.current?.scrollIntoView({block:'nearest',behavior:'instant'});},[events]);
 async function send(e){
  e.preventDefault();const input=promptRef.current;
  if(piProblem||linkState!=='connected'||!input.value.trim()||readonly(w)||pending)return;
  try{await onSend(input.value);input.value='';}catch(e){onError(e);}
 }
 return <Card className="m-0 min-w-0 shadow-none">
 <CardHeader className="gap-2"><div className="flex flex-wrap items-center justify-between gap-2"><CardTitle className="flex items-center gap-2 text-sm"><MessageSquare size={16}/>Pi 会话</CardTitle>
 <div className="flex flex-wrap gap-1"><Button type="button" variant="ghost" size="sm" disabled={(!w.handedOff&&!!piProblem)||linkState!=='connected'||busy(w.status)||w.archived} onClick={()=>onAction(w.handedOff?'return':'handoff')}><Terminal/>{w.handedOff?'接回会话':'交给终端'}</Button><Button type="button" variant="outline" size="sm" disabled={linkState!=='connected'||!['starting','running'].includes(w.status)} onClick={()=>onAction('abort')}><CircleStop/>停止</Button></div></div></CardHeader>
 <CardContent className="space-y-3">
 <p aria-label="会话连接" role="status" className="text-xs text-muted-foreground">{linkState==='connected'?'会话已连接':linkState==='reconnecting'?'会话已断开，正在重连…':'正在连接会话…'}</p>
 {historyGap&&<p className="text-xs text-muted-foreground" role="status">部分旧输出已超出保留范围，当前显示最近的会话记录。</p>}
 <ScrollArea className="message-scroll" onWheel={e=>{const v=e.currentTarget.querySelector('[data-slot=scroll-area-viewport]')??e.currentTarget.firstElementChild;follow.current=v?v.scrollHeight-v.scrollTop-v.clientHeight<96:true;}}>
  <div className="space-y-3 pr-2" aria-live="polite">{groups.length?groups.map(e=><article key={e.seq} className={'message message-'+e.kind}><span>{kind[e.kind]??e.kind}</span><div>{e.text}</div></article>):<div className="conversation-empty"><Braces size={25}/><p>会话尚未开始</p><small>输入要交给 Pi 的开发任务。</small></div>}<div ref={end}/></div>
 </ScrollArea>
 <form onSubmit={send} className="space-y-2"><label htmlFor="prompt-input" className="text-xs font-medium">给 Pi 的任务</label>
 <Textarea id="prompt-input" ref={promptRef} rows={4} maxLength={24000} required disabled={readonly(w)} placeholder={w.handedOff?'Pi 会话已交给终端。':w.archived?'恢复工作区后可以继续。':'描述你要做的改动…'} onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form.requestSubmit();}}}/>
 <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>模型使用你配置的 Pi 账号</span><Button size="sm" type="submit" disabled={!!piProblem||linkState!=='connected'||pending||readonly(w)}><Send/>{pending?'发送中…':'发送给 Pi'}</Button></div></form></CardContent></Card>;
}
function App(){
 const [repos,setRepos]=useState([]),[rows,setRows]=useState([]),[workspace,setWorkspace]=useState(null),[events,setEvents]=useState([]),[patch,setPatch]=useState(null),[filter,setFilter]=useState(''),[archived,showArchived]=useState(false),[stageFilter,filterStage]=useState('');
 const [current,setCurrent]=useState('conversation'),[modal,setModal]=useState(false),[rail,showRail]=useState(true),[light,setLight]=useState(()=>storage.get('vagrant.theme')==='light'),[status,setStatus]=useState(null),[loading,setLoading]=useState(true),[busyPrompt,posting]=useState(false),[returnDialog,askReturn]=useState(false),[compareDialog,setCompareDialog]=useState(false);
 const [batchMode,setBatchMode]=useState(false),[picked,pick]=useState([]),[batchPlan,reviewBatch]=useState(null);
 const [batchBusy,batchStarting]=useState(false),[batchError,batchReport]=useState('');
 const [linkState,setLinkState]=useState('connecting'),[historyGap,setHistoryGap]=useState(false),[piProblem,setPiProblem]=useState(''),[terminalProblem,setTerminalProblem]=useState('');
 const selectedRef=useRef(null), promptRef=useRef(null),drafts=useRef(new Map()),generation=useRef(0),patchGeneration=useRef(0),stream=useRef(null),follow=useRef(true);
 const err=useCallback(e=>setStatus({type:'error',value:e.message??String(e)}),[]);
 const success=useCallback(value=>setStatus({type:'success',value}),[]);
 const update=useCallback(w=>{
  setRows(r=>{
   const prev=r.find(x=>x.id===w.id);if(prev&&prev.updated>w.updated)return r;
   return [newerCard(w,prev),...r.filter(x=>x.id!==w.id)].sort((a,b)=>b.updated.localeCompare(a.updated));
  });
  if(selectedRef.current?.id===w.id&&selectedRef.current.updated<=w.updated){const next=newerCard(w,selectedRef.current);selectedRef.current=next;setWorkspace(next);}
 },[]);
 const loadPatch=useCallback(async()=>{
  const id=selectedRef.current?.id,version=++patchGeneration.current;if(!id)return;
  const result=await api(workspacePath(id,'diff'));
  if(version===patchGeneration.current&&selectedRef.current?.id===id)setPatch(result);
 },[]);
 const choose=useCallback(async(id)=>{
  if(selectedRef.current?.id===id)return;
  const old=selectedRef.current?.id;if(old&&promptRef.current)drafts.current.set(old,promptRef.current.value);
  const ticket=++generation.current;patchGeneration.current++;stream.current?.close();stream.current=null;setStatus(null);setLinkState('connecting');setHistoryGap(false);
  try{
   const state=await api(workspacePath(id));if(ticket!==generation.current)return;
   selectedRef.current=state.workspace;storage.set('vagrant.workspace',id);setWorkspace(state.workspace);setEvents(state.events);setPatch(null);follow.current=true;setCurrent('conversation');
   let cursor=state.events.at(-1)?.seq??0,connection,retry,watchdog,wait=350,reconnecting=false,closed=false;
   const isLive=c=>!closed&&generation.current===ticket&&connection===c;
   stream.current={close(){closed=true;clearTimeout(retry);clearTimeout(watchdog);connection?.close();}};
   function connect(){
    if(closed||generation.current!==ticket)return;
    const c=new EventSource(workspacePath(id,'events')+'?after='+cursor);connection=c;
    function touch(){clearTimeout(watchdog);watchdog=setTimeout(()=>c.onerror?.(),45000);}
    touch();c.addEventListener('heartbeat',()=>{if(isLive(c))touch();});
    c.onmessage=e=>{
     if(!isLive(c))return;touch();
     const d=JSON.parse(e.data),was=selectedRef.current?.status;
     if(d.event.seq<=cursor)return;
     cursor=d.event.seq;setEvents(es=>appendEvents(es,[d.event]));update(d.workspace);
     if((busy(was)||d.event.kind==='state')&&!busy(d.workspace.status))loadPatch().catch(err);
    };
    for(const kind of ['catchup','reset'])c.addEventListener(kind,e=>{
     if(!isLive(c))return;touch();
     const d=JSON.parse(e.data);
     if(kind==='reset'){cursor=d.events.at(-1)?.seq??0;setEvents(d.events);}
     else{cursor=Math.max(cursor,d.events.at(-1)?.seq??0);setEvents(es=>appendEvents(es,d.events));}
     update(d.workspace);if(!busy(d.workspace.status))loadPatch().catch(err);
    });
    c.addEventListener('synced',async e=>{
     if(!isLive(c))return;touch();
     const d=JSON.parse(e.data);setHistoryGap(d.historyGap);update(d.workspace);
     const recovered=reconnecting;
     if(recovered){
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
      try{await api('/api/state',undefined,{signal:controller.signal});}
      catch{if(isLive(c))c.onerror?.();return;}
      finally{clearTimeout(timeout);}
     }
     if(!isLive(c))return;
     wait=350;reconnecting=false;setLinkState('connected');
     if(recovered&&!busy(selectedRef.current?.status))loadPatch().catch(err);
    });
    c.onerror=()=>{
     if(!isLive(c))return;
     clearTimeout(watchdog);c.close();connection=null;reconnecting=true;setLinkState('reconnecting');
     retry=setTimeout(connect,wait);wait=Math.min(wait*2,8000);
    };
   }
   connect();
   await loadPatch();
  }catch(e){if(generation.current===ticket)err(e);}
 },[update,loadPatch,err]);
 useEffect(()=>{
  let live=true,connection;
  api('/api/state').then(s=>{
   if(!live)return;
   setRows(s.workspaces);setRepos(s.repositories??[]);setPiProblem(s.piProblem??'');setTerminalProblem(s.terminalProblem??'');setLoading(false);
   connection=new EventSource('/api/activity');connection.onmessage=e=>{
    if(!live)return;const incoming=JSON.parse(e.data);
    setRows(previous=>{const seen=new Map(previous.map(row=>[row.id,row]));return incoming.map(row=>newerCard(row,seen.get(row.id)));});
    const selected=selectedRef.current,fresh=incoming.find(row=>row.id===selected?.id);
    if(fresh&&cardOf(fresh).revision>cardOf(selected).revision){
     const next={...selected,card:fresh.card};selectedRef.current=next;setWorkspace(next);
    }
   };
   const recent=storage.get('vagrant.workspace'),item=s.workspaces.find(x=>x.id===recent&&!x.archived)??s.workspaces.find(x=>!x.archived);
   if(item)void choose(item.id);
  }).catch(e=>{if(live){setLoading(false);err(e);}});
  return ()=>{live=false;connection?.close();stream.current?.close();generation.current++;};
 },[choose,err]);
 useEffect(()=>{document.documentElement.classList.toggle('dark',!light);storage.set('vagrant.theme',light?'light':'dark');},[light]);
 useEffect(()=>{if(workspace&&promptRef.current)promptRef.current.value=drafts.current.get(workspace.id)??'';},[workspace?.id]);
 async function create(titles,ref,repo){
  let first=null,count=0;
  try{for(const title of titles){const w=await api('/api/workspaces',{title,ref,repo});update(w);first??=w.id;count++;}}
  catch(e){if(first)await choose(first);throw Object.assign(Error((count?'已创建 '+count+' 项。':'')+e.message),{remaining:titles.slice(count)});}
  if(first)await choose(first);if(window.matchMedia('(max-width: 760px)').matches)showRail(false);
 }
 async function send(message){
  const w=selectedRef.current;if(piProblem||linkState!=='connected'||readonly(w))return;
  posting(true);
  try{update(await api(workspacePath(w.id,'prompt'),{message}));drafts.current.delete(w.id);}
  finally{posting(false);}
 }
 const onTerminalChange=useCallback(()=>loadPatch().catch(err),[loadPatch,err]);
 async function copy(value,fallback){
  try{await navigator.clipboard.writeText(value);success(fallback);}catch{success(value);}
 }
 async function action(op,confirmed=false){
  const w=selectedRef.current;if(!w)return;
  if(op==='return'&&!confirmed){askReturn(true);return;}
  setStatus(null);
  try{
   const b=op==='archive'?{archived:!w.archived}:{};
   const result=await api(workspacePath(w.id,op),b);
   if(op==='handoff'){
    update(result.workspace);
    const cmd='cd '+quote(result.cwd)+' && pi --session '+quote(result.session)+' --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --tools read,edit,write';
    await copy(cmd,'已复制 Pi 交接命令。请在运行工作台的机器上执行。');
   }else update(result);
  }catch(e){err(e);}
 }
 const lastActivity=w=>[w.updated,cardOf(w).updatedAt??''].sort().at(-1);
 const visible=rows.filter(w=>(archived||!w.archived||w.id===workspace?.id)&&
  (!stageFilter||cardOf(w).stage===stageFilter)&&
  [w.title,w.branch,label(w),stageOf(w),cardOf(w).note,repos.find(r=>r.id===w.repo)?.name].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  .sort((a,b)=>Number(cardOf(b).pinned)-Number(cardOf(a).pinned)||lastActivity(b).localeCompare(lastActivity(a)));

 const selectedBatch=visible.filter(w=>picked.includes(w.id)),firstBatch=selectedBatch[0];
 const batchable=w=>!busy(w.status)&&!w.handedOff;
 const sameBatch=(a,b)=>a.repo===b.repo&&Boolean(a.archived)===Boolean(b.archived);
 const batchValid=Boolean(firstBatch)&&selectedBatch.every(w=>batchable(w)&&sameBatch(firstBatch,w));
 function toggleBatchRow(w){
  if(picked.includes(w.id)){pick(previous=>previous.filter(id=>id!==w.id));return;}
  if(!batchable(w)||(firstBatch&&!sameBatch(firstBatch,w))||selectedBatch.length>=30)return;
  pick([...selectedBatch.map(row=>row.id),w.id]);
 }
 function startBatch(){
  if(!batchValid)return;
  batchReport('');reviewBatch({archive:!firstBatch.archived,items:selectedBatch.map(({id,title})=>({id,title}))});
 }
 async function submitBatch(){
  if(!batchPlan||batchBusy)return;
  batchStarting(true);batchReport('');
  try{
   const {workspaces}=await api('/api/workspaces/archive-batch',{ids:batchPlan.items.map(w=>w.id),archived:batchPlan.archive});
   for(const w of workspaces)update(w);
   success((batchPlan.archive?'已归档 ':'已恢复 ')+workspaces.length+' 个工作区');reviewBatch(null);pick([]);
  }catch(error){batchReport(error.message);}
  finally{batchStarting(false);}
 }
 return <div className="workbench">
 <header className="topbar">
  <div className="identity"><Button onClick={()=>showRail(x=>!x)} variant="ghost" size="icon" aria-label="切换工作区侧栏" aria-expanded={rail}><Layers3/></Button><div className="brand-mark"><Braces size={18}/></div><strong>Vagrant</strong><span>Pi 工作台</span></div>
  <div className="top-actions"><Badge variant="outline"><span className="app-dot"/>本机运行</Badge><Button size="icon" variant="ghost" aria-label={light?'切换深色':'切换浅色'} onClick={()=>setLight(x=>!x)}><Monitor/></Button></div>
 </header>
 <div className={rail?'layout':'layout rail-collapsed'}>
  {rail&&<aside className="sidebar"><div className="sidebar-title"><div><h2>工作区</h2><p>{repos.length||1} 个仓库 · {rows.filter(w=>busy(w.status)).length} 个正在运行</p></div><Button variant="outline" size="icon" aria-label="新建工作区" onClick={()=>setModal(true)}><Plus/></Button></div>
   <div className="search-wrap"><Search size={14}/><Input value={filter} onChange={e=>{setFilter(e.target.value);pick([]);}} placeholder="按任务、分支或状态查找" aria-label="筛选工作区"/></div>
   <label className="sidebar-work-stage">任务阶段<select aria-label="按任务阶段筛选" value={stageFilter} onChange={event=>{filterStage(event.target.value);pick([]);}}>
    <option value="">全部阶段</option>{Object.entries(stages).map(([value,label])=><option value={value} key={value}>{label}</option>)}
   </select></label>
   <div className="workspace-batch">
    <Button variant={batchMode?'secondary':'ghost'} size="sm" aria-pressed={batchMode} onClick={()=>{setBatchMode(!batchMode);pick([]);}}>{batchMode?'退出批量管理':'批量管理'}</Button>
    {batchMode&&<><Button size="sm" variant="outline" disabled={!batchValid} onClick={startBatch}>{firstBatch?.archived?'批量恢复':'批量归档'}{selectedBatch.length?'（'+selectedBatch.length+'）':''}</Button>
     <p>一次选择同一仓库、同一归档状态的工作区。</p></>}
   </div>
   <ScrollArea className="repo-scroll"><div className="space-y-1 pr-2">{visible.map(w=>{
    const checked=picked.includes(w.id);
    return <div className="workspace-batch-row" key={w.id}>
     {batchMode&&<input type="checkbox" aria-label={'选择工作区 '+w.title} checked={checked}
      disabled={!checked&&(!batchable(w)||(firstBatch&&!sameBatch(firstBatch,w))||selectedBatch.length>=30)}
      onChange={()=>toggleBatchRow(w)}/>}
     <Button variant={workspace?.id===w.id?'secondary':'ghost'} className="workspace-row" type="button" aria-pressed={w.id===workspace?.id} onClick={()=>{void choose(w.id);if(window.matchMedia('(max-width: 760px)').matches)showRail(false);}}>
      {cardOf(w).pinned?<Pin className="muted-icon" aria-label="已置顶"/>:<FolderGit2 className="muted-icon"/>}<span className="workspace-id"><strong>{w.title}</strong><small>{repos.find(r=>r.id===w.repo)?.name||w.branch} · {stageOf(w)}</small></span><RunBadge w={w}/>
     </Button></div>;
    })}
    {!visible.length&&<p className="p-3 text-sm text-muted-foreground">{loading?'读取工作区…':(filter||stageFilter)?'没有匹配的工作区':'暂无工作区'}</p>}</div></ScrollArea>
   <Separator/><label className="archive-switch"><input type="checkbox" checked={archived} onChange={e=>{showArchived(e.target.checked);pick([]);}}/> 显示已归档</label>
  </aside>}
  <main className="main-area">
  {piProblem&&<div className="notice notice-error" role="status">{piProblem} 文件、终端和 Git 审阅仍可使用。</div>
  }
  {status&&<div className={'notice notice-'+status.type} role={status.type==='error'?'alert':'status'}><span>{status.value}</span><Button variant="ghost" size="sm" onClick={()=>setStatus(null)} aria-label="关闭提示">关闭</Button></div>}
  {!workspace?<Card className="landing shadow-none"><CardContent className="space-y-5"><Badge variant="outline"><Activity size={13}/> 本地开发环境</Badge><h1>一个任务，<br/>一个工作区。</h1><p>让 Pi 在独立分支里工作。查看改动、留下批注，再决定提交什么。</p><Button disabled={loading} onClick={()=>setModal(true)}><Plus/>新建工作区<ArrowRight/></Button></CardContent></Card>:<>
   <div className="workspace-head"><div><div className="breadcrumb"><Layers3 size={14}/> 工作区 <ChevronRight size={13}/> {repos.find(r=>r.id===workspace.repo)?.name??'Git'}</div><h1>{workspace.title}</h1><div className="branch-line"><GitBranch size={14}/><code>{workspace.branch}</code><RunBadge w={workspace}/></div></div>
    <div className="head-actions"><Button size="sm" variant="outline" onClick={()=>setCompareDialog(true)}>对照候选</Button><Button size="sm" variant="outline" onClick={()=>copy(workspace.path,'工作目录已复制')}><Copy/>复制目录</Button><Button size="sm" variant="outline" disabled={busy(workspace.status)||workspace.handedOff} onClick={()=>action('archive')}>{workspace.archived?<RotateCcw/>:<Archive/>}{workspace.archived?'恢复':'归档'}</Button></div></div>
   <WorkspaceCard key={workspace.id} workspace={workspace} onSave={async body=>update(await api(workspacePath(workspace.id,'card'),body))}
    onReload={async()=>update((await api(workspacePath(workspace.id))).workspace)}/>
   <Tabs value={current} onValueChange={setCurrent} className="workspace-tabs">
    <TabsList aria-label="工作区面板"><TabsTrigger value="conversation"><MessageSquare/>会话与审阅</TabsTrigger><TabsTrigger value="files"><Braces/>文件</TabsTrigger><TabsTrigger value="terminal"><Terminal/>人工终端</TabsTrigger></TabsList>
    <TabsContent value="conversation" forceMount className="panel-slot"><div className="work-grid">
     <Conversation key={workspace.id} w={workspace} events={events} promptRef={promptRef} onSend={send} onError={err} onAction={action} pending={busyPrompt} follow={follow} linkState={linkState} historyGap={historyGap} piProblem={piProblem}/>
     <ReviewPane key={workspace.id} w={workspace} patch={patch} loadPatch={loadPatch} promptRef={promptRef} onError={err} onSuccess={success}/>
    </div></TabsContent>
    <TabsContent value="files" forceMount className="panel-slot"><FilePane w={workspace} onChange={loadPatch} onError={err}/></TabsContent>
    <TabsContent value="terminal" forceMount className="panel-slot">{terminalProblem?<p role="status" className="text-sm text-muted-foreground">{terminalProblem}</p>:<TerminalPane w={workspace} onChange={onTerminalChange}/>}</TabsContent>
   </Tabs></>}
  </main>
 </div>
 {workspace&&<CompareDialog rows={rows} w={workspace} open={compareDialog} setOpen={setCompareDialog}/>}
 <Dialog open={!!batchPlan} onOpenChange={open=>{if(!open&&!batchBusy)reviewBatch(null);}}>
  <DialogContent><DialogHeader><DialogTitle>{batchPlan?.archive?'批量归档':'批量恢复'} {batchPlan?.items.length} 个工作区</DialogTitle>
   <DialogDescription>{batchPlan?.archive?'归档只改变列表状态，保留分支、文件、会话和进度卡。':'恢复后，工作区会回到正常列表。'}</DialogDescription></DialogHeader>
   <ul className="max-h-48 list-disc space-y-1 overflow-auto pl-5 text-sm">{batchPlan?.items.map(w=><li key={w.id}>{w.title}</li>)}</ul>
   {batchError&&<p role="alert" className="text-sm text-destructive">{batchError}</p>}
   <DialogFooter><Button variant="outline" disabled={batchBusy} onClick={()=>reviewBatch(null)}>取消</Button>
    <Button disabled={batchBusy} onClick={submitBatch}>{batchBusy?'处理中…':batchPlan?.archive?'确认归档':'确认恢复'}</Button></DialogFooter>
  </DialogContent>
 </Dialog>
 <DraftDialog open={modal} setOpen={setModal} repos={repos} onCreate={create}/>
 <Dialog open={returnDialog} onOpenChange={askReturn}><DialogContent><DialogHeader><DialogTitle>接回 Pi 会话</DialogTitle><DialogDescription>请先退出外部终端中的 Pi，避免两边同时写同一份会话。</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={()=>askReturn(false)}>取消</Button><Button onClick={()=>{askReturn(false);void action('return',true);}}>已退出，接回会话</Button></DialogFooter></DialogContent></Dialog>
 </div>;
}
createRoot(document.getElementById('root')).render(<App/>);
