import {parsePatchLines} from './review-patch.mjs';

const MAX_NOTE=1200;
const active=new Set(['starting','running','stopping']);
function node(tag,text='',className=''){
 const el=document.createElement(tag);
 if(text)el.textContent=text;
 if(className)el.className=className;
 return el;
}
function button(text){
 const el=node('button',text);el.type='button';return el;
}
function label(text,field){
 const el=node('label',text);el.append(field);return el;
}
function status(){
 const el=node('p','','review-tool-status');el.role='status';return el;
}
function section(title){
 const el=node('details','','review-tool-section');el.append(node('summary',title));return el;
}
function lineName(anchor){
 const lines=anchor.oldLine!==null&&anchor.newLine!==null?'L'+anchor.oldLine+' → L'+anchor.newLine:
  (anchor.oldLine!==null?'−L'+anchor.oldLine:'+L'+anchor.newLine);
 return displayPath(anchor.path)+' · '+lines;
}
const displayPath=p=>String(p??'').replace(/[\p{Cc}\p{Cf}]/gu,c=>'\\u'+c.codePointAt(0).toString(16).padStart(4,'0'));

const ciLabels={queued:'排队中',in_progress:'运行中',requested:'已请求',waiting:'等待中',pending:'待完成',success:'通过',
 failure:'失败',error:'错误',neutral:'中性',cancelled:'已取消',skipped:'已跳过',timed_out:'超时',
 action_required:'需处理',stale:'已过期',startup_failure:'启动失败',unknown:'未知'};
function showCI(panel,result){
 const detail=node('div','','review-ci');detail.setAttribute('aria-label','远端 CI 结果');
 const label={same:'PR 提交与本地提交一致，查询时没有未提交差异。',
  dirty:'PR 提交与本地提交一致，但远端 CI 不覆盖本地未提交改动。',
  different:'PR 提交与本地 HEAD 不同，这些结果不能用于当前工作区。',
  unknown:'无法核对本地快照，这些结果仅属于远端 PR 提交。'}[result.relation];
 detail.append(node('p','CI 对应 PR 提交 '+result.head.slice(0,12)+(result.localHead?' · 本地 '+result.localHead.slice(0,12):'')),
  node('p',label),node('p','查看时间：'+new Date(result.checkedAt).toLocaleString()));
 if(result.fork!==false)detail.append(node('p','源分支可能在 fork 中；这里只显示目标仓库可见的检查。'));
 for(const [name,source] of [['Checks',result.checks],['提交状态',result.statuses]]){
  detail.append(node('strong',name));
  if(source.availability!=='available'){
   detail.append(node('p',source.availability==='invalid'?'暂未显示：GitHub 响应与本次提交不符或格式无法核实。':'查询不可用，不能视为通过。'));
   continue;
  }
  if(source.limited)detail.append(node('p','报告 '+source.total+' 条，展示 '+source.rows.length+' 条；列表不完整。'));
  if(!source.rows.length){
   detail.append(node('p',source.total?'没有可核实的记录。':'没有返回记录。'));continue;
  }
  const rows=node('ul','','review-note-list');
  for(const row of source.rows){
   const value=row.conclusion??row.status,status=ciLabels[value]??ciLabels.unknown;
   const item=node('li');item.dataset.ci=value;
   item.append(node('span',row.name+(row.app?' ('+row.app+')':'')+' · '),node('strong',status));
   rows.append(item);
  }
  detail.append(rows);
 }
 detail.append(node('p','远端 CI 与本机项目测试独立，也不代表满足合并规则。'));
 panel.append(detail);
}

export function mountReviewTools({api,patchElement,commitMessage,promptMessage=document.getElementById('message')}){
 const root=node('div','','review-tools');patchElement.after(root);
 const notesPanel=section('行内批注'),draftPanel=section('提交与 PR 草稿'),githubPanel=section('GitHub 查询');
 root.append(notesPanel,draftPanel,githubPanel);

 const notesInfo=status(),notesList=node('ul','','review-note-list'),older=node('details'),olderList=node('ul','','review-note-list');
 const olderHeading=node('summary','历史差异的批注');older.append(olderHeading,olderList);
 const reloadNotes=button('刷新批注'),sendToInput=button('填入 Pi 输入框');
 const noteForm=node('form'),noteAnchor=node('div','点击差异行左侧的行号。'),noteText=node('textarea');
 noteText.required=true;noteText.rows=2;noteText.maxLength=MAX_NOTE;
 const noteSave=node('button','保存批注');noteSave.type='submit';
 noteForm.append(noteAnchor,label('批注内容',noteText),noteSave);noteForm.hidden=true;
 const notesControls=node('div','','review-tool-controls');
 notesControls.append(reloadNotes);if(promptMessage)notesControls.append(sendToInput);
 notesPanel.append(node('p','批注只保存在本机，并锁定到当前差异。'),notesControls,noteForm,notesInfo,notesList,older);

 const draftButton=button('生成本地草稿'),draftInfo=status(),draftOutput=node('div','','review-draft-output');
 const draftCommit=node('input'),draftTitle=node('input'),draftBody=node('textarea'),fillCommit=button('填入下方提交消息'),copyPR=button('复制 PR 文案');
 draftCommit.maxLength=160;draftTitle.maxLength=160;draftBody.rows=7;draftOutput.hidden=true;
 const fillLabel=label('提交消息',draftCommit);
 const draftButtons=node('div','','review-tool-controls');draftButtons.append(fillCommit,copyPR);
 draftOutput.append(fillLabel,label('PR 标题',draftTitle),label('PR 正文',draftBody),draftButtons);
 draftPanel.append(node('p','从当前本地差异生成可编辑的文案。复制和填入均不会提交、推送或创建 PR。'),draftButton,draftInfo,draftOutput);

 const ghForm=node('form'),ghKind=node('select'),ghNumber=node('input'),ghInfo=status(),ghRemote=node('p','正在读取本地 origin…'),ghResult=node('div');
 for(const [value,title] of [['issue','Issue'],['pr','PR']]){const option=node('option',title);option.value=value;ghKind.append(option);}
 ghNumber.required=true;ghNumber.inputMode='numeric';ghNumber.pattern='[1-9][0-9]{0,9}';ghNumber.maxLength=10;ghNumber.placeholder='例如 42';
 const ghSubmit=node('button','查询');ghSubmit.type='submit';
 const ghChecks=button('查询 CI');ghChecks.hidden=true;
 ghForm.append(label('类型',ghKind),label('编号',ghNumber),ghSubmit,ghChecks);
 githubPanel.append(node('p','只读 origin 对应仓库；CI 在点击查询后读取。需要运行工作台的主机已登录 gh。'),ghRemote,ghForm,ghInfo,ghResult);

 let generation=0,workspace=null,patch=null,anchors=[],localNotes=[],remote=null,picked=null,marked=0,counts=new Map();
 let saving=false,drafting=false,looking=false,listing=0,context='';
 const endpoint=()=>'/api/workspaces/'+workspace.id+'/review-tools';
 const report=(el,message)=>{el.textContent=message;};
 const current=()=>localNotes.filter(n=>n.stamp===patch?.stamp);
 const since=gen=>gen===generation;
 const reviewing=()=>Boolean(patch?.stamp)&&!active.has(workspace?.status)&&!workspace?.handedOff;
 function controls(){
  noteSave.disabled=!reviewing()||saving;
  draftButton.disabled=!reviewing()||drafting;
  sendToInput.disabled=!reviewing()||!current().length;
  reloadNotes.disabled=!workspace;
  ghSubmit.disabled=!remote||looking;
  ghChecks.hidden=ghKind.value!=='pr';ghChecks.disabled=ghSubmit.disabled;
  ghKind.disabled=ghNumber.disabled=looking;
  fillCommit.disabled=!commitMessage||!draftCommit.value.trim()||!reviewing()||draftOutput.hidden;
 }
 function syncMarkers(){
  for(const marker of patchElement.querySelectorAll('button.review-line-marker')){
   const row=Number(marker.dataset.reviewRow),num=counts.get(row)??0;
   const a=anchors[row];
   if(!a){marker.disabled=true;continue;}
   marker.disabled=!reviewing();
   marker.dataset.noteCount=String(num);
   marker.setAttribute('aria-label','为 '+lineName(a)+' 添加批注'+(num?'（已有 '+num+' 条）':''));
   marker.textContent=(a.newLine??a.oldLine)+(num?' · '+num:'');
  }
 }
 function renderNotes(){
  function item(note){
   const li=node('li'),del=button('删除');
   del.setAttribute('aria-label','删除 '+lineName(note.anchor)+' 的批注');
   li.append(node('strong',lineName(note.anchor)),node('p',note.message),del);
   del.onclick=async()=>{
    if(!workspace||del.disabled)return;const gen=generation;del.disabled=true;
    try{
     await api(endpoint(),{action:'remove',noteId:note.id,stamp:note.stamp});
    if(since(gen)){void list();localNotes=localNotes.filter(n=>n.id!==note.id);renderNotes();report(notesInfo,'批注已删除。');}
    }catch(e){if(since(gen)){report(notesInfo,e.message);del.disabled=false;}}
   };
   return li;
  }
  const now=current(),past=localNotes.filter(n=>n.stamp!==patch?.stamp);
  counts=new Map();for(const n of now)counts.set(n.anchor.row,(counts.get(n.anchor.row)??0)+1);
  notesList.replaceChildren(...now.map(item));
  olderList.replaceChildren(...past.reverse().map(item));
  olderHeading.textContent='历史差异的批注（'+past.length+'）';
  older.hidden=past.length===0;
  controls();syncMarkers();
 }
 async function list(){
  if(!workspace)return;
  const gen=generation,request=++listing;
  try{
   const result=await api(endpoint(),{action:'list'});
   if(!since(gen)||request!==listing)return;
   localNotes=result.notes;remote=result.github;
   ghRemote.textContent=remote?.slug??'当前 origin 未配置为单一的 GitHub.com 仓库。';
   renderNotes();
  }catch(e){if(since(gen)&&request===listing)report(notesInfo,e.message);}
 }
 reloadNotes.onclick=()=>{report(notesInfo,'');void list();};
 noteForm.onsubmit=async ev=>{
  ev.preventDefault();if(!reviewing()||!picked||saving)return;
  const gen=generation;saving=true;controls();report(notesInfo,'');
  try{
   const {note}=await api(endpoint(),{action:'add',stamp:patch.stamp,row:picked.row,message:noteText.value});
   if(since(gen)){
    void list();
    if(!localNotes.some(n=>n.id===note.id))localNotes.push(note);
    renderNotes();noteText.value='';noteForm.hidden=true;report(notesInfo,'批注已保存在本机。');
   }
  }catch(e){if(since(gen))report(notesInfo,e.message);}
  finally{if(since(gen)){saving=false;controls();}}
 };
 sendToInput.onclick=()=>{
  if(!promptMessage||!reviewing())return;
  const notes=current();if(!notes.length)return;
  const text='请逐条处理以下人工审阅批注（差异快照 '+patch.stamp.slice(0,12)+'）：\n\n'+
   notes.map(n=>'- '+lineName(n.anchor)+'\n  '+n.message.replaceAll('\n','\n  ')).join('\n\n');
  const next=[promptMessage.value.trimEnd(),text].filter(Boolean).join('\n\n');
  if(promptMessage.maxLength>=0&&next.length>promptMessage.maxLength){
   report(notesInfo,'批注和当前任务合计过长，请先缩短输入内容。');return;
  }
  promptMessage.value=next;promptMessage.dispatchEvent(new Event('input',{bubbles:true}));
  promptMessage.focus();report(notesInfo,'已填入输入框，检查后可运行 Pi。');
 };
 draftButton.onclick=async()=>{
  if(!reviewing()||drafting)return;const gen=generation;drafting=true;controls();report(draftInfo,'');
  try{
   const d=await api(endpoint(),{action:'draft',stamp:patch.stamp});
   if(since(gen)){
    draftCommit.value=d.commitMessage;draftTitle.value=d.prTitle;draftBody.value=d.prBody;
    fillLabel.hidden=!d.commitMessage;fillCommit.hidden=!d.commitMessage;draftOutput.hidden=false;
    report(draftInfo,'范围：工作区起点以来的 '+d.changedFiles+' 个文件'+(d.includesUncommitted?'，包含当前未提交差异。':'。'));
   }
  }catch(e){if(since(gen))report(draftInfo,e.message);}
  finally{if(since(gen)){drafting=false;controls();}}
 };
 draftCommit.oninput=controls;
 fillCommit.onclick=()=>{
  if(fillCommit.disabled)return;
  commitMessage.value=draftCommit.value.trim();commitMessage.dispatchEvent(new Event('input',{bubbles:true}));commitMessage.focus();
  report(draftInfo,'已填入提交消息，仍需审阅并手动提交。');
 };
 copyPR.onclick=async()=>{
  if(draftOutput.hidden||!workspace)return;
  const gen=generation;
  try{
   await navigator.clipboard.writeText(draftTitle.value+'\n\n'+draftBody.value);
   if(since(gen))report(draftInfo,'已复制 PR 标题和正文。');
  }catch{if(since(gen))report(draftInfo,'无法访问剪贴板，可以直接选择并复制输入框内容。');}
 };
 ghKind.onchange=()=>{ghResult.replaceChildren();report(ghInfo,'');controls();};
 ghNumber.oninput=()=>{ghResult.replaceChildren();report(ghInfo,'');};
 async function lookupGitHub(withChecks){
  if(!remote||looking||!ghForm.reportValidity()||(withChecks&&ghKind.value!=='pr'))return;
  const gen=generation;looking=true;controls();
  ghResult.replaceChildren();report(ghInfo,'查询中…');
  try{
   const result=await api(endpoint(),{action:withChecks?'github-checks':'github',kind:ghKind.value,number:Number(ghNumber.value)});
   if(since(gen)){
    const item=withChecks?result.item:result;
    const link=node('a',(item.kind==='pr'?'PR':'Issue')+' #'+item.number+' · '+item.title);
    link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';
    const description=[{open:'打开',closed:'关闭',merged:'已合并'}[item.state],item.draft?'草稿':'',item.author,item.head&&item.base?item.head+' → '+item.base:''].filter(Boolean).join(' · ');
    ghResult.append(link,node('p',description));
    if(withChecks)showCI(ghResult,result);
    report(ghInfo,'');
   }
  }catch(e){if(since(gen))report(ghInfo,e.message);}
  finally{if(since(gen)){looking=false;controls();}}
 }
 ghForm.onsubmit=ev=>{ev.preventDefault();void lookupGitHub(false);};
 ghChecks.onclick=()=>void lookupGitHub(true);
 function resetLines(){marked=0;}
 return {
  update(nextWorkspace,nextPatch){
   const wasReviewing=reviewing();
   workspace=nextWorkspace;patch=nextPatch;
   const contextKey=(workspace?.id??'')+':'+(patch?.stamp??'');
   if(contextKey!==context){
    const switched=context.split(':',1)[0]!==workspace?.id;
    context=contextKey;generation++;picked=null;noteForm.hidden=true;noteText.value='';saving=drafting=looking=false;
    anchors=parsePatchLines(patch?.diff);draftOutput.hidden=true;
    report(notesInfo,'');report(draftInfo,'');report(ghInfo,'');ghResult.replaceChildren();
    if(switched){remote=null;localNotes=[];ghNumber.value='';ghRemote.textContent='正在读取本地 origin…';}
    void list();renderNotes();
   }else if(wasReviewing!==reviewing())syncMarkers();
   root.hidden=!workspace;controls();
  },
  resetLines,
  decorateLine(el,index){
   const anchor=anchors[index];if(!anchor)return;
   const marker=button(String(anchor.newLine??anchor.oldLine));marker.className='review-line-marker';
   marker.dataset.reviewRow=String(index);marker.disabled=!reviewing();marker.tabIndex=marked++===0?0:-1;
   const count=counts.get(index)??0;marker.dataset.noteCount=String(count);
   if(count)marker.textContent+=' · '+count;
   marker.setAttribute('aria-label','为 '+lineName(anchor)+' 添加批注'+(count?'（已有 '+count+' 条）':''));
   marker.onclick=()=>{
    if(!reviewing())return;
    patchElement.querySelector('.review-line-marker[tabindex="0"]')?.setAttribute('tabindex','-1');marker.tabIndex=0;
    picked=anchor;noteAnchor.textContent=lineName(anchor);noteForm.hidden=false;notesPanel.open=true;
    noteText.focus();report(notesInfo,'');
   };
   marker.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown'].includes(e.key))return;
    const markers=Array.from(patchElement.querySelectorAll('.review-line-marker')),i=markers.indexOf(marker);
    const next=markers[i+(e.key==='ArrowUp'?-1:1)];if(!next)return;
    e.preventDefault();marker.tabIndex=-1;next.tabIndex=0;next.focus();
   };
   el.prepend(marker);
  }
 };
}
