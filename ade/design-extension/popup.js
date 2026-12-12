const ui=id=>document.getElementById(id);
async function run(fn){
 const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
 if(!tab?.url||!tab.id)throw Error('先打开你的本地预览。');
 const u=new URL(tab.url);
 if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password)throw Error('只支持本机预览地址。');
 const [entry]=await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},func:fn});
 return entry?.result;
}
function pickLocal(){
 if(!['127.0.0.1','localhost','[::1]'].includes(location.hostname))return;
 const slot='__vagrant_design_2026';
 globalThis[slot]?.cancel?.();
 const abort=new AbortController();
 globalThis[slot]={cancel:()=>abort.abort()};
 const done=(event)=>{
  if(!event.isTrusted)return;
  event.preventDefault();event.stopImmediatePropagation();abort.abort();
  const e=event.composedPath().find(x=>x instanceof Element);if(!e||e.getRootNode()!==document)return;
  if(e.closest('input,textarea,select,[contenteditable],[data-private]'))return;
  const selectorParts=[];
  for(let n=e;n&&selectorParts.length<6;n=n.parentElement){
   let label=n.localName;
   if(n.id&&/^[a-z_][a-z0-9_-]{0,80}$/i.test(n.id)){selectorParts.unshift('#'+CSS.escape(n.id));break;}
   if(n.parentElement){const siblings=[...n.parentElement.children].filter(c=>c.localName===n.localName);if(siblings.length>1)label+=':nth-of-type('+(siblings.indexOf(n)+1)+')';}
   selectorParts.unshift(label);
  }
  const dimensions=e.getBoundingClientRect(),style=getComputedStyle(e);
  const properties=['display','position','margin','padding','gap','font-family','font-size','line-height','color','background-color','border','border-radius','align-items','justify-content'];
  globalThis[slot]={data:{element:e.localName,selector:selectorParts.join(' > '),size:{width:Math.round(dimensions.width),height:Math.round(dimensions.height)},style:Object.fromEntries(properties.map(key=>[key,style.getPropertyValue(key)]))}};
 };
 document.addEventListener('click',done,{capture:true,signal:abort.signal});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')abort.abort();},{capture:true,signal:abort.signal});
 setTimeout(()=>abort.abort(),30_000);
}
ui('pick').onclick=async()=>{try{await run(pickLocal);window.close();}catch(e){ui('status').textContent=e.message;}};
ui('capture').onclick=async()=>{try{
 const data=await run(()=>['127.0.0.1','localhost','[::1]'].includes(location.hostname)?globalThis.__vagrant_design_2026?.data:null);
 if(!data)throw Error('先点击「到页面选元素」，选中元素后再打开扩展。');
 ui('result').value=JSON.stringify(data,null,2);ui('result').focus();ui('result').select();ui('status').textContent='已选中文本，可手动复制。';
}catch(e){ui('status').textContent=e.message;}};
