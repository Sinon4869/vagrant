import {mountWorkspaceEditor} from './editor.js';
import {mountReviewTools} from './review-tools.js';
import {createTerminalPane} from './terminal.js';
const $=s=>document.querySelector(s);
const words={ready:'就绪',starting:'启动中',running:'运行中',stopping:'正在停止',interrupted:'已停止',failed:'失败',review:'待审阅'};
const busy=s=>['starting','running','stopping'].includes(s);
let key='',selected=null,rows=[],source=null,last=0,patch=null,opening=0,fileIndex=-1,parts=[],repos=[];const drafts=new Map();
function node(tag,text='',cls=''){const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;}
function err(e){$('#error').hidden=!e;$('#error').textContent=e?.message??'';}
async function api(path,b){
 const res=await fetch(path,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(b)});
 const j=await res.json();if(!res.ok)throw Error(j.error??'请求失败');return j;
}
const editorMount=$('#editPane'),terminalMount=$('#terminalPane');
const reviewUI=mountReviewTools({api,patchElement:$('#patch'),commitMessage:$('#commitMessage'),promptMessage:$('#message')});
const terminal=createTerminalPane({mount:terminalMount,api,onChange:()=>diff().catch(err)});
let editorController=null;const fileDrafts=new Map();
function panes(which){
 for(const [name,tab,el] of [['chat','#chatTab','#talkPane'],['edit','#editTab','#editPane'],['terminal','#terminalTab','#terminalPane']]){
  $(el).hidden=name!==which;$(tab).setAttribute('aria-pressed',String(name===which));
 }
}
for(const [name,id] of [['chat','#chatTab'],['edit','#editTab'],['terminal','#terminalTab']])$(id).onclick=()=>panes(name);
function names(){const old=document.activeElement?.dataset?.id;const search=$('#workFilter').value.trim().toLowerCase();$('#list').replaceChildren(...rows.filter(w=>(!w.archived||$('#showArchived').checked||w.id===selected?.id)&&(!search||[w.title,w.branch,words[w.status],repos.find(r=>r.id===w.repo)?.name].join(' ').toLowerCase().includes(search))).map(w=>{
 const b=node('button','','work');b.dataset.id=w.id;b.type='button';b.setAttribute('aria-pressed',String(w.id===selected?.id));
 const title=node('span',w.title);if(repos.length>1)title.append(node('span',repos.find(r=>r.id===w.repo)?.name??'','repo-label'));b.append(title,node('small',w.archived?'已归档':words[w.status]??w.status));b.onclick=()=>choose(w.id);return b;
 }));if(old)Array.from($('#list').children).find(b=>b.dataset.id===old)?.focus({preventScroll:true});
}
function update(w){const at=rows.findIndex(x=>x.id===w.id);if(at<0)rows.unshift(w);else rows[at]=w;if(selected?.id===w.id){selected=w;$('#workspace').textContent=w.title;$('#branch').textContent=w.branch;$('#state').textContent=w.archived?'已归档':words[w.status]??w.status;$('#state').dataset.state=w.status;
 $('#stop').disabled=!['starting','running'].includes(w.status);$('#run').disabled=busy(w.status)||w.handedOff||w.archived;$('#archiveWorkspace').disabled=busy(w.status)||w.handedOff;$('#archiveWorkspace').textContent=w.archived?'恢复':'归档';$('#handoff').disabled=busy(w.status)||w.archived;$('#handoff').textContent=w.handedOff?'终端已退出，接回会话':'切到 Pi 终端';editorController?.setReadOnly?.(busy(w.status)||w.handedOff||w.archived);$('#commitButton').disabled=busy(w.status)||w.handedOff||w.archived||!patch?.summary||(patch.diff?.split('\n').length??0)>15000;reviewUI.update(w,patch);}names();}
function append(e){
 if(e.seq<=last)return;last=e.seq;const f=$('#feed'),follow=f.scrollHeight-f.scrollTop-f.clientHeight<95;
 if(e.kind==='assistant'&&f.lastElementChild?.dataset.kind==='assistant')f.lastElementChild.lastChild.append(document.createTextNode(e.text));
 else{const m=node('article','','event');m.dataset.kind=e.kind;m.append(node('strong',{assistant:'Pi',user:'你',tool:'工具',state:'状态',diagnostic:'诊断'}[e.kind]??e.kind),node('div',e.text));f.append(m);}
 if(follow)f.scrollTop=f.scrollHeight;
}
function colorPatch(){
 reviewUI.resetLines();
 const selectedText=fileIndex<0?patch?.diff??'':parts[fileIndex]??'';
 const out=$('#patch');const fragment=document.createDocumentFragment();
 const offset=fileIndex<0?0:parts.slice(0,fileIndex).reduce((n,part)=>n+part.split('\n').length-1,0);
 for(const [i,row] of selectedText.split('\n').slice(0,15000).entries()){
  const cls=row.startsWith('@@')||row.startsWith('diff --git')?'hunk':row.startsWith('+')?'plus':row.startsWith('-')?'minus':'';
  const line=node('span',row||' ',cls);reviewUI.decorateLine(line,offset+i);fragment.append(line);
 }
 if(selectedText.split('\n').length>15000)fragment.append(node('span','预览已截断，请将大改动拆小后审阅。','hunk'));
 out.replaceChildren(fragment);out.scrollTop=0;
 for(const [i,b] of Array.from($('#changedFiles').children).entries())b.setAttribute('aria-pressed',String(i===fileIndex+1));
}
function setPatch(d){
 const same=d?.stamp===patch?.stamp;patch=d;const names=(d?.summary||'').split('\n').filter(Boolean);
 parts=(d?.diff||'').split(/(?=^diff --git )/m).filter(Boolean);
 if(!same||fileIndex>=parts.length)fileIndex=-1;
 $('#summary').textContent=names.length?names.length+' 个变更文件':'没有待审阅的改动。';
 const full=d?.diff?.split('\n').length??0;
 $('#commitButton').disabled=!d?.summary||busy(selected?.status)||selected?.handedOff||selected?.archived||full>15000;
 if(full>15000)$('#summary').textContent+=' · 改动过大，请拆分后提交';
 const fileLabels=['全部差异',...names];
 $('#changedFiles').replaceChildren(...(names.length&&names.length===parts.length?fileLabels.map((name,i)=>{
  const b=node('button',name.replace('\t','  '));b.type='button';b.title=name;b.onclick=()=>{fileIndex=i-1;colorPatch();};return b;
 }):[]));reviewUI.update(selected,patch);colorPatch();
}
async function diff(){if(!selected)return;const id=selected.id;const d=await api('/api/workspaces/'+id+'/diff');if(selected?.id===id)setPatch(d);}
async function choose(id){
 const seq=++opening;if(selected)drafts.set(selected.id,$('#message').value);source?.close();source=null;err();
 try{
  const data=await api('/api/workspaces/'+id);if(seq!==opening)return;
  selected=data.workspace;try{localStorage.setItem('vagrant-workspace:'+$('#repo').textContent,id);}catch{}last=0;$('#feed').replaceChildren();$('#message').value=drafts.get(id)??'';$('#commitMessage').value='';setPatch(null);
  $('#welcome').hidden=true;$('#desk').hidden=false;update(selected);
  editorController?.dispose?.();editorController=null;
  editorMount.replaceChildren();if(!fileDrafts.has(id))fileDrafts.set(id,new Map());
  editorController=mountWorkspaceEditor(editorMount,{request:(action,payload)=>api('/api/workspaces/'+id+'/editor/'+action,payload??{}),drafts:fileDrafts.get(id),onSaved:()=>diff().catch(err)});
  editorController?.setReadOnly?.(busy(selected.status)||selected.handedOff||selected.archived);
  terminal.select(id);for(const e of data.events)append(e);
  const endpoint='/api/workspaces/'+id;const stream=new EventSource(endpoint+'/events?after='+last);source=stream;
  stream.onmessage=e=>{if(selected?.id!==id)return;const d=JSON.parse(e.data);const before=selected.status;append(d.event);update(d.workspace);if((busy(before)||d.event.kind==='state')&&!busy(d.workspace.status))diff().catch(err);};
  stream.addEventListener('catchup',e=>{if(seq!==opening)return;const d=JSON.parse(e.data);for(const event of d.events)append(event);update(d.workspace);diff().catch(err);});
  stream.addEventListener('reset',e=>{if(seq!==opening)return;const d=JSON.parse(e.data);last=0;$('#feed').replaceChildren();for(const event of d.events)append(event);update(d.workspace);diff().catch(err);});
  stream.addEventListener('synced',e=>{if(seq!==opening)return;const d=JSON.parse(e.data);update(d.workspace);});
  await diff();
 }catch(e){if(seq===opening)err(e);}
}
const show=()=>{$('#create').hidden=!$('#create').hidden;if(!$('#create').hidden)$('#title').focus();};
$('#new').onclick=show;$('#welcome-new').onclick=show;
$('#create').onsubmit=async e=>{
 e.preventDefault();err();const b=e.submitter;b.disabled=true;
 const raw=$('#batchItems').value.split('\n').map(s=>s.trim()).filter(Boolean);
 const titles=raw.length?[...new Set(raw)]:[$('#title').value.trim()].filter(Boolean),created=[];
 if(!titles.length||titles.length>6||titles.some(t=>t.length>100)){err(Error('输入 1 至 6 个任务名；每个不超过 100 字。'));b.disabled=false;return;}
 try{
  for(const title of titles){
   const w=await api('/api/workspaces',{title,ref:$('#ref').value,repo:$('#targetRepo').value||undefined});
   update(w);created.push(w);
  }
  $('#title').value='';$('#batchItems').value='';$('#create').hidden=true;await choose(created[0].id);
 }catch(x){
  if(created.length){$('#batchItems').value=titles.slice(created.length).join('\n');await choose(created[0].id);}
  err(Error((created.length?'已创建 '+created.length+' 个任务。':'')+x.message));
 }finally{b.disabled=false;}
};
$('#prompt').onsubmit=async e=>{e.preventDefault();if(!selected||busy(selected.status)||selected.handedOff||selected.archived)return;err();const id=selected.id,b=e.submitter;b.disabled=true;try{const w=await api('/api/workspaces/'+id+'/prompt',{message:$('#message').value});if(selected?.id===id){$('#message').value='';update(w);}}catch(x){err(x);if(selected?.id===id)b.disabled=busy(selected.status)||selected.handedOff;}};
$('#stop').onclick=async()=>{if(!selected)return;try{update(await api('/api/workspaces/'+selected.id+'/abort',{}));}catch(e){err(e);}};
const localQuote=s=>"'"+String(s).replaceAll("'","'\"'\"'")+"'";
$('#handoff').onclick=async()=>{
 if(!selected||busy(selected.status))return;
 const w=selected,base='/api/workspaces/'+w.id;
 try{
  if(w.handedOff){
   if(!window.confirm('请先退出外部的 Pi 会话，再把同一份会话交回工作台。已退出？'))return;
   update(await api(base+'/return',{}));return;
  }
  const result=await api(base+'/handoff',{});
  update(result.workspace);
  const command='cd '+localQuote(result.cwd)+' && pi --session '+localQuote(result.session)+' --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --tools read,edit,write';
  $('#toast').hidden=false;$('#toast').textContent='在同一台机器的终端运行：\n'+command;
  try{await navigator.clipboard.writeText(command);}catch{}
 }catch(e){err(e);}
};
$('#refresh').onclick=()=>diff().catch(err);
$('#workFilter').oninput=names;
$('#showArchived').onchange=names;
$('#archiveWorkspace').onclick=async()=>{if(!selected)return;try{update(await api('/api/workspaces/'+selected.id+'/archive',{archived:!selected.archived}));}catch(e){err(e);}};
$('#copyPath').onclick=async()=>{if(!selected)return;try{await navigator.clipboard.writeText(selected.path);$('#toast').hidden=false;$('#toast').textContent='已复制工作目录';}catch{$('#toast').hidden=false;$('#toast').textContent=selected.path;}};
$('#message').onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!$('#run').disabled){e.preventDefault();$('#prompt').requestSubmit($('#run'));}};
$('#commit').onsubmit=async e=>{e.preventDefault();if(!selected||!patch?.summary||busy(selected.status)||selected.handedOff||selected.archived)return;const id=selected.id;err();try{const x=await api('/api/workspaces/'+id+'/commit',{message:$('#commitMessage').value,stamp:patch.stamp});if(selected?.id===id){$('#commitMessage').value='';await diff();$('#summary').textContent='已提交 '+x.commit.slice(0,9);}}catch(x){err(x);await diff().catch(err);}};
try{
 const s=await api('/api/state');key=s.key;rows=s.workspaces;repos=s.repositories??[];$('#repo').textContent=repos.length>1?repos.length+' 个仓库':s.repo;
 $('#repoPicker').hidden=repos.length<2;$('#targetRepo').replaceChildren(...repos.map(r=>{const option=node('option',r.name+' · '+r.root);option.value=r.id;return option;}));names();
 const activity=new EventSource('/api/activity');activity.onmessage=e=>{rows=JSON.parse(e.data);names();};
 if(rows.length){let previous;try{previous=localStorage.getItem('vagrant-workspace:'+s.repo);}catch{}await choose(rows.find(w=>w.id===previous&&!w.archived)?.id??rows.find(w=>!w.archived)?.id??rows[0].id);}
}catch(e){err(e);}
