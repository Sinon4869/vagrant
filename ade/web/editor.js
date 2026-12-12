const element=(tag,text='',className='')=>{
 const e=document.createElement(tag);
 if(text)e.textContent=text;
 if(className)e.className=className;
 return e;
};
const button=(text,action,className='')=>{
 const b=element('button',text,className);
 b.type='button';
 b.addEventListener('click',action);
 return b;
};
const leaf=path=>path.split('/').at(-1);
const parent=path=>path.split('/').slice(0,-1).join('/');
const normal=s=>s.replace(/\r\n?/g,'\n');

export function mountWorkspaceEditor(container,{request,onSaved,drafts=new Map()}={}){
 let directory='',file=null,mode='edit',listing=null,query='',searchResult=null,saving=false,readOnly=false,disposed=false;
 let navRequest=0,fileRequest=0;
 const root=element('section','','ade-editor');
 const header=element('header','','ade-editor-head');
 const title=element('h2','工作区文件');
 const summary=element('small','','ade-editor-summary');
 const refreshButton=button('刷新列表',()=>void refresh());
 header.append(title,summary,refreshButton);
 const grid=element('div','','ade-editor-grid');
 const sidebar=element('aside','','ade-editor-sidebar');
 const searchForm=element('form','','ade-editor-search');
 const searchField=element('input');
 searchField.type='search';
 searchField.maxLength=160;
 searchField.placeholder='搜索文件名或内容';
 searchField.setAttribute('aria-label','搜索当前工作区文件名或内容');
 const searchButton=element('button','搜索');
 searchButton.type='submit';
 searchForm.append(searchField,searchButton);
 const crumbs=element('nav','','ade-editor-crumbs');
 crumbs.setAttribute('aria-label','文件夹路径');
 const items=element('div','','ade-editor-items');
 sidebar.append(searchForm,crumbs,items);
 const documentPane=element('div','','ade-editor-document');
 const tools=element('div','','ade-editor-tools');
 const location=element('div','','ade-editor-file-label');
 const fileTitle=element('strong','未打开文件');
 const filePath=element('small');
 location.append(fileTitle,filePath);
 const edit=button('编辑',()=>setMode('edit'));
 const preview=button('预览',()=>setMode('preview'));
 const reload=button('重载',()=>void reloadFile());
 const saveButton=button('保存',()=>void save(),'primary');
 tools.append(location,edit,preview,reload,saveButton);
 const notice=element('p','','ade-editor-notice');
 notice.setAttribute('role','status');
 notice.setAttribute('aria-live','polite');
 const empty=element('p','从左侧打开文件。支持编辑 UTF-8 文本，预览 Markdown 和 JSON。','ade-editor-empty');
 const input=element('textarea','','ade-editor-input');
 input.spellcheck=false;
 input.setAttribute('aria-label','文件内容');
 const output=element('div','','ade-editor-preview');
 documentPane.append(tools,notice,empty,input,output);
 grid.append(sidebar,documentPane);
 root.append(header,grid);
 container.replaceChildren(root);

 function say(text='',error=false){
  notice.textContent=text;
  notice.hidden=!text;
  notice.dataset.error=String(error);
 }
 function currentDraft(){
  if(!file)return undefined;
  return drafts.get(file.path);
 }
 function updateControls(){
  const draft=currentDraft();
  const active=!!file;
  const editable=active&&!saving&&!readOnly;
  input.hidden=!active||mode!=='edit';
  input.readOnly=!editable;
  output.hidden=!active||mode!=='preview';
  empty.hidden=active;
  edit.disabled=preview.disabled=!active;
  edit.setAttribute('aria-pressed',String(mode==='edit'));
  preview.setAttribute('aria-pressed',String(mode==='preview'));
  reload.disabled=!active||saving;
  saveButton.disabled=!editable||!draft;
  saveButton.textContent=saving?'保存中…':'保存';
  fileTitle.textContent=active?leaf(file.path)+(draft?' · 未保存':''):'未打开文件';
  filePath.textContent=file?.path??'';
  summary.textContent=drafts.size?drafts.size+' 个未保存文件':readOnly?'当前工作区只读':'';
 }
 function renderItems(){
  const buttons=[];
  crumbs.replaceChildren();
  if(searchResult){
   crumbs.append(button('返回文件',()=>{searchField.value='';void browse(directory);}),element('span','“'+query+'”'));
   for(const result of searchResult.results){
    const label=result.kind==='content'?result.path+':'+result.line:result.path;
    const b=button('',()=>void open(result.path,result.line),'ade-editor-entry');
    const name=element('span',label);
    b.append(name);
    if(result.preview)b.append(element('small',result.preview));
    b.title=label;
    b.setAttribute('aria-pressed',String(file?.path===result.path));
    buttons.push(b);
   }
   if(!buttons.length)buttons.push(element('p','没有找到匹配的文件或内容。','ade-editor-muted'));
   if(searchResult.truncated)buttons.push(element('p','已到搜索上限。试试更具体的关键词。','ade-editor-muted'));
  }else{
   crumbs.append(button('根目录',()=>void browse('')));
   let path='';
   for(const segment of directory.split('/').filter(Boolean)){
    path=path?path+'/'+segment:segment;
    const to=path;
    crumbs.append(element('span','/'),button(segment,()=>void browse(to)));
   }
   for(const entry of listing?.entries??[]){
    const isDir=entry.kind==='directory';
    const label=entry.name+(drafts.has(entry.path)?' ·':'');
    const b=button('',()=>{if(isDir){searchField.value='';void browse(entry.path);}else void open(entry.path);},'ade-editor-entry');
    const glyph=element('span',isDir?'▸':'·','ade-editor-glyph');
    glyph.setAttribute('aria-hidden','true');
    b.append(glyph,element('span',label));
    b.title=entry.path;
    if(!isDir)b.setAttribute('aria-pressed',String(file?.path===entry.path));
    buttons.push(b);
   }
   if(listing&&!buttons.length)buttons.push(element('p','此文件夹没有可浏览的文件。','ade-editor-muted'));
   if(listing?.truncated)buttons.push(element('p','列表已截断。可以用上方的搜索定位。','ade-editor-muted'));
  }
  items.replaceChildren(...buttons);
 }
 async function browse(path=''){
  const id=++navRequest;
  query='';searchResult=null;
  items.setAttribute('aria-busy','true');
  try{
   const data=await request('list',{path});
   if(disposed||id!==navRequest)return;
   directory=data.path;
   listing=data;
   renderItems();
  }catch(e){
   if(!disposed&&id===navRequest)say(e.message,true);
  }finally{
   if(!disposed&&id===navRequest)items.removeAttribute('aria-busy');
  }
 }
 async function search(q){
  const id=++navRequest;
  items.setAttribute('aria-busy','true');
  try{
   const result=await request('search',{query:q});
   if(disposed||id!==navRequest)return;
   query=result.query;
   searchResult=result;
   renderItems();
  }catch(e){
   if(!disposed&&id===navRequest)say(e.message,true);
  }finally{
   if(!disposed&&id===navRequest)items.removeAttribute('aria-busy');
  }
 }
 function setMode(next){
  mode=next;
  updateControls();
  if(mode==='preview'&&file)renderPreview(output,file.preview,input.value);
 }
 function populate(data,draft,line){
  file=data;
  input.value=draft?.content??data.content;
  setMode('edit');
  renderItems();
  if(Number.isInteger(line)&&line>0){
   const start=input.value.split('\n').slice(0,line-1).reduce((n,row)=>n+row.length+1,0);
   const end=input.value.indexOf('\n',start);
   input.focus();
   input.setSelectionRange(start,end<0?input.value.length:end);
  }
 }
 async function open(path,line,{discard=false}={}){
  if(disposed||saving)return false;
  const id=++fileRequest;
  say('正在打开 '+path+'…');
  try{
   const data=await request('read',{path});
   if(disposed||id!==fileRequest)return false;
   if(discard)drafts.delete(path);
   const draft=drafts.get(path);
   populate(data,draft,line);
   if(draft&&draft.revision!==data.revision)say('磁盘上的文件已更新。草稿仍在，重载前可先复制草稿。',true);
   else say('');
   return true;
  }catch(e){
   if(!disposed&&id===fileRequest)say(e.message,true);
   return false;
  }
 }
 async function reloadFile(){
  if(!file)return;
  if(currentDraft()&&!window.confirm('放弃这个文件里的未保存编辑，并从磁盘重载？'))return;
  await open(file.path,undefined,{discard:true});
 }
 async function refresh(){
  if(query)return search(query);
  return browse(directory);
 }
 async function save(){
  const draft=currentDraft();
  if(!file||!draft||saving||readOnly)return;
  saving=true;
  const path=file.path;
  say('正在保存…');
  updateControls();
  try{
   const newline=draft.endings;
   const content=newline==='\n'?draft.content:draft.content.replace(/\n/g,newline);
   const data=await request('write',{path,content,revision:draft.revision});
   drafts.delete(path);
   if(disposed)return;
   file=data;
   input.value=data.content;
   if(mode==='preview')renderPreview(output,file.preview,input.value);
   say('已保存到工作区。');
   renderItems();
   try{await onSaved?.(data);}catch{}
  }catch(e){
   if(!disposed)say(e.message,true);
  }finally{
   saving=false;
   if(!disposed)updateControls();
  }
 }
 searchForm.addEventListener('submit',event=>{
  event.preventDefault();
  const q=searchField.value.trim();
  say('');
  if(q)void search(q);
  else void browse(directory);
 });
 searchField.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&searchField.value){searchField.value='';void browse(directory);}
 });
 input.addEventListener('input',()=>{
  if(!file||readOnly||saving)return;
  const draft=currentDraft();
  const base=draft?.base??normal(file.content);
  if(input.value===base&&(!draft||draft.revision===file.revision))drafts.delete(file.path);
  else{
   const endings=draft?.endings??(file.content.includes('\r\n')&&!file.content.replace(/\r\n/g,'').match(/[\r\n]/)?'\r\n':file.content.includes('\r')&&!file.content.includes('\n')?'\r':'\n');
   drafts.set(file.path,{content:input.value,base,endings,revision:draft?.revision??file.revision});
  }
  updateControls();
 });
 root.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
   event.preventDefault();
   void save();
  }
 });
 say('');
 updateControls();
 void browse();
 return {
  open,refresh,hasUnsavedChanges:()=>drafts.size>0,
  setReadOnly(value){readOnly=!!value;updateControls();},
  dispose(){disposed=true;root.remove();}
 };
}

function renderPreview(out,type,content){
 out.replaceChildren();
 if(type==='json'){
  try{out.append(element('pre',JSON.stringify(JSON.parse(content),null,2)));return;}
  catch{out.append(element('p','JSON 格式无效，以下为原文。','ade-editor-muted'));}
 }
 if(type!=='markdown'){
  out.append(element('pre',content||'此文件为空。'));
  return;
 }
 const lines=normal(content).split('\n');
 let fence=null, block=[], list=null, paragraph=[];
 const inline=(parent,text)=>{
  const parts=text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g);
  for(const part of parts){
   if(!part)continue;
   if(part.startsWith('`')&&part.endsWith('`')&&part.length>2)parent.append(element('code',part.slice(1,-1)));
   else if(part.startsWith('**')&&part.endsWith('**')&&part.length>4)parent.append(element('strong',part.slice(2,-2)));
   else if(part.startsWith('*')&&part.endsWith('*')&&part.length>2)parent.append(element('em',part.slice(1,-1)));
   else parent.append(document.createTextNode(part));
  }
 };
 const flush=()=>{
  if(!paragraph.length)return;
  const p=element('p');
  inline(p,paragraph.join(' '));
  out.append(p);
  paragraph=[];
 };
 for(const line of lines.slice(0,1500)){
  const marker=line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if(fence){
   if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim()){
    out.append(element('pre',block.join('\n')));fence=null;block=[];
   }else block.push(line);
   continue;
  }
  if(marker){flush();list=null;fence=marker[1];continue;}
  if(!line.trim()){flush();list=null;continue;}
  const heading=line.match(/^\s{0,3}(#{1,6})\s+(.+)/);
  if(heading){flush();list=null;const h=element('h'+heading[1].length);inline(h,heading[2]);out.append(h);continue;}
  if(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)){flush();list=null;out.append(element('hr'));continue;}
  const item=line.match(/^\s{0,3}(?:([-+*])|(\d+)[.)])\s+(.+)/);
  if(item){
   flush();
   const tag=item[2]?'ol':'ul';
   if(!list||list.localName!==tag){list=element(tag);out.append(list);}
   const li=element('li');inline(li,item[3]);list.append(li);
   continue;
  }
  list=null;
  const quote=line.match(/^\s{0,3}> ?(.*)$/);
  if(quote){flush();const q=element('blockquote');inline(q,quote[1]);out.append(q);continue;}
  paragraph.push(line);
 }
 flush();
 if(fence)out.append(element('pre',block.join('\n')));
 if(lines.length>1500)out.append(element('p','Markdown 预览显示前 1,500 行。','ade-editor-muted'));
 if(!out.childElementCount)out.append(element('p','此文件为空。','ade-editor-muted'));
}
