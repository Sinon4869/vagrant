function node(tag,text='',cls=''){
 const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;
}
const labels={starting:'正在启动',running:'运行中',stopping:'正在停止',closed:'已关闭'};
const reasons={
 stopped:'你已停止终端。',exited:'Shell 已退出。',signal:'Shell 已被中断。',
 disconnected:'页面长时间未连接，终端已关闭。',idle:'终端长时间未使用，已关闭。',
 shutdown:'本机工作台停止，终端已关闭。','startup-timeout':'启动超时。',
 'startup-failed':'本机 Shell 启动失败。','input-closed':'Shell 已停止接收输入。',
 'output-failed':'读取终端输出失败。','output-limit':'输出量超过上限，已停止终端。'
};

/** An owner-operated, line-oriented view. Nothing opens on mount or workspace restore. */
export function createTerminalPane({mount,api,onChange=()=>{}}){
 if(!mount)return {select(){}};
 const head=node('div','','bar terminal-head'),title=node('h2','本地终端'),actions=node('div','','terminal-actions');
 const open=node('button','打开终端'),interrupt=node('button','Ctrl+C'),stop=node('button','停止终端');
 open.type=interrupt.type=stop.type='button';
 interrupt.title='向本机终端发送中断信号';
 actions.append(open,interrupt,stop);head.append(title,actions);
 const notice=node('p','在当前工作区以本机用户身份手动运行命令。输出只在本机界面显示，不会传给 Pi。','terminal-notice');
 const output=node('pre','','terminal-output'),form=node('form','','terminal-form'),row=node('div','','composer');
 const label=node('label','终端输入'),line=node('input'),send=node('button','发送');
 output.tabIndex=0;output.setAttribute('aria-label','终端输出');
 line.type='text';line.autocomplete='off';line.spellcheck=false;line.maxLength=4000;
 line.setAttribute('autocapitalize','off');line.setAttribute('aria-label','终端输入，回车发送一行');
 line.placeholder='键入命令，按回车发送';
 send.type='submit';label.append(line);row.append(label,send);form.append(row);
 const status=node('p','','terminal-status');status.setAttribute('role','status');
 mount.replaceChildren(head,notice,output,form,status);
 let workspace=null,session=null,mode=null,state=null,epoch=0,after=0,timer=null,sending=false,issue='',ended='',failures=0;
 const path=(id,op)=>'/api/workspaces/'+id+'/terminal/'+op;
 const call=(op,body)=>api(path(workspace,op),body);
 function render(){
  head.hidden=notice.hidden=!workspace;
  const running=state==='running',openSession=!!session&&state!=='closed';
  open.hidden=openSession;open.disabled=!workspace||state==='opening';
  interrupt.hidden=!openSession||mode!=='pty';interrupt.disabled=!running||sending;
  stop.hidden=!openSession;stop.disabled=state==='stopping';
  output.hidden=!session;form.hidden=!openSession;
  line.disabled=send.disabled=!running||sending;
  notice.textContent=mode==='pty'
   ?'本机 PTY · 按行输入 · 不支持全屏程序。请勿输入密码，输出不会传给 Pi。'
   :mode==='pipe'
    ?'本机 Bash · 管道模式 · 不支持全屏程序或依赖 TTY 的交互。输出不会传给 Pi。'
    :'在当前工作区以本机用户身份手动运行命令。不要在此输入密码；输出不会传给 Pi。';
  status.textContent=issue||ended||(state==='opening'?'正在打开终端…':labels[state]??'');
  status.hidden=!status.textContent;
 }
 function append(text){
  if(!text)return;
  const follow=output.scrollHeight-output.clientHeight-output.scrollTop<55;
  const combined=output.textContent+text;
  output.textContent=combined.length>72_000?'[较早的输出已省略]\n'+combined.slice(-65_000):combined;
  if(follow)output.scrollTop=output.scrollHeight;
 }
 function select(id){
  if(workspace===id)return;
  const oldWorkspace=workspace,oldSession=session,oldWasLive=session&&state!=='closed';
  epoch++;clearTimeout(timer);workspace=id;
  session=mode=state=null;after=0;sending=false;issue=ended='';failures=0;line.value='';output.textContent='';
  render();
  if(oldWasLive)void api(path(oldWorkspace,'stop'),{session:oldSession}).catch(()=>{});
 }
 async function poll(generation){
  if(generation!==epoch||!session)return;
  try{
   const d=await call('read',{session,after});
   if(generation!==epoch)return;
   if(failures){failures=0;issue='';}
   if(d.truncated)append('\n[部分终端输出已省略]\n');
   append(d.output);after=d.cursor;
   const before=state;
   if(!(state==='stopping'&&d.status==='running'))state=d.status;
   if(state==='closed'){
    ended=(reasons[d.reason]??'终端已关闭。')+(typeof d.exitCode==='number'?'（退出码 '+d.exitCode+'）':'');
    void onChange();render();return;
   }
   render();
   if(before==='starting'&&state==='running'&&document.activeElement===stop)line.focus();
   timer=setTimeout(()=>poll(generation),d.output?200:650);
  }catch(e){
   if(generation!==epoch)return;
   failures++;issue=e.message;
   if(e.message==='Terminal session not found.'){state='closed';issue='';ended='终端连接已断开。';}
   else timer=setTimeout(()=>poll(generation),Math.min(5000,1000*failures));
   render();
  }
 }
 open.onclick=async e=>{
  if(!e.isTrusted||!workspace||state==='opening'||(session&&state!=='closed'))return;
  const generation=++epoch,id=workspace;
  clearTimeout(timer);state='opening';issue=ended='';failures=0;session=null;mode=null;render();
  try{
   const d=await call('open',{});
   if(generation!==epoch){void api(path(id,'stop'),{session:d.session}).catch(()=>{});return;}
   session=d.session;mode=d.mode;state=d.status;after=0;output.textContent='';render();stop.focus();
   void poll(generation);
  }catch(x){
   if(generation!==epoch)return;
   state=null;issue=x.message;render();
  }
 };
 async function write(body){
  if(!session||state!=='running'||sending)return;
  const generation=epoch,value=line.value,thatSession=session;
  if(body.line!==undefined&&mode==='pipe')append('\n$ '+body.line+'\n');
  sending=true;issue='';render();
  try{
   await call('input',{session,...body});
   if(generation!==epoch||session!==thatSession)return;
   if(body.line!==undefined&&line.value===value)line.value='';
  }catch(e){
   if(generation===epoch)issue=e.message;
  }finally{
   if(generation===epoch){sending=false;render();if(state==='running')line.focus();}
  }
 }
 form.onsubmit=e=>{e.preventDefault();if(e.isTrusted)void write({line:line.value});};
 interrupt.onclick=e=>{if(e.isTrusted)void write({interrupt:true});};
 line.onkeydown=e=>{
  if(!e.isTrusted||mode!=='pty'||e.isComposing||!e.ctrlKey||e.metaKey||e.altKey||e.key.toLowerCase()!=='c')return;
  if(line.selectionStart!==line.selectionEnd)return;
  e.preventDefault();void write({interrupt:true});
 };
 stop.onclick=async e=>{
  if(!e.isTrusted||!session||state==='closed'||state==='stopping')return;
  const previous=state,generation=epoch;
  state='stopping';issue='';render();
  try{await call('stop',{session});}
  catch(x){if(generation===epoch&&state!=='closed'){state=previous;issue=x.message;render();}}
 };
 window.addEventListener('pagehide',()=>{
  if(session&&state!=='closed')void call('stop',{session}).catch(()=>{});
 });
 render();
 return {select};
}
