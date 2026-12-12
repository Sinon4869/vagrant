import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {serve} from '../../server.mjs';
import {createRuntime,git} from '../../runtime.mjs';

const wait=async(f,details=()=>null)=>{
 for(let i=0;i<140;i++){const x=f();if(x)return x;await new Promise(r=>setTimeout(r,30));}
 assert.fail('Timed out waiting for UI state: '+details());
};
test('production React/Shadcn bundle mounts and drives the real local service',async t=>{
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-ui-')),root=join(tmp,'repo'),home=join(tmp,'ade');mkdirSync(root);
 git(root,['init','-qb','main']);git(root,['config','user.name','UI Fixture']);git(root,['config','user.email','ui-fixture@example.invalid']);
 writeFileSync(join(root,'README.md'),'seed\n');git(root,['add','.']);git(root,['commit','-qm','Fixture']);
 const rt=createRuntime({root,home,pi:fileURLToPath(new URL('../../test/fake-pi.mjs',import.meta.url))});
 const server=serve(rt,0,{home});await new Promise(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+server.address().port,r=await fetch(base);
 assert.equal(r.status,200);const html=await r.text();assert.match(html,/id="root"/);
 const modulePath=html.match(/src="(\/ui-assets\/[^"]+\.js)"/)?.[1], stylePath=html.match(/href="(\/ui-assets\/[^"]+\.css)"/)?.[1];
 assert.ok(modulePath&&stylePath);
 assert.match((await fetch(base+stylePath)).headers.get('content-type'),/text\/css/);
 const module=await fetch(base+modulePath);
 assert.match(module.headers.get('content-type'),/text\/javascript/);
 const dom=new JSDOM(html,{url:base,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,errors=[],connections=new Set();w.addEventListener('error',e=>errors.push(e.error??e.message));
 const req=(url,options={})=>fetch(new URL(url,base),{...options,headers:{...options.headers,...(options.method==='POST'?{Origin:base}:{})}});
 w.fetch=req;w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 w.ResizeObserver=class{observe(){} unobserve(){} disconnect(){}};
 w.HTMLElement.prototype.scrollIntoView=function(){};
 w.EventSource=class extends w.EventTarget{
  constructor(path){super();const controller=new AbortController();this.controller=controller;connections.add(this);
   void this.read(path).catch(e=>{if(!controller.signal.aborted)errors.push(e);});
  }
  async read(path){
   let pending='';const response=await req(path,{signal:this.controller.signal}),decoder=new TextDecoder();
   for await(const bytes of response.body){pending+=decoder.decode(bytes,{stream:true});let at;
    while((at=pending.indexOf('\n\n'))>=0){const frame=pending.slice(0,at);pending=pending.slice(at+2);
     const data=frame.split('\n').filter(l=>l.startsWith('data: ')).map(l=>l.slice(6)).join('\n');if(!data)continue;
     const evt=frame.match(/^event: (.*)$/m)?.[1]??'message',event=new w.MessageEvent(evt,{data});this.dispatchEvent(event);if(evt==='message')this.onmessage?.(event);
    }
   }
  }
  close(){this.controller.abort();connections.delete(this);}
 };
 t.after(()=>{for(const client of connections)client.close();w.close();rt.close();server.closeAllConnections();server.close();rmSync(tmp,{recursive:true,force:true});});
 w.eval(await module.text());
 const doc=w.document,button=text=>[...doc.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);
 const detail=()=>doc.body.textContent.slice(0,800)+' '+errors.map(e=>e.stack??e).join(' ');
 (await wait(()=>button('新建工作区'),detail)).click();
 await wait(()=>doc.querySelector('[role="dialog"]'),detail);
 const title=doc.querySelector('[role="dialog"] input[placeholder]');
 w.Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(title,'重构回归');
 title.dispatchEvent(new w.Event('input',{bubbles:true}));
 (await wait(()=>button('创建工作区'),detail)).click();
 await wait(()=>doc.querySelector('h1')?.textContent==='重构回归',detail);
 const prompt=doc.querySelector('#prompt-input');
 prompt.value='fixture run';(await wait(()=>button('发送给 Pi'),detail)).click();
 await wait(()=>doc.body.textContent.includes('done fixture run'),detail);
 await wait(()=>doc.querySelector('.patch-preview')?.textContent.includes('+fixture run'),detail);
 assert.equal(doc.querySelector('[role=tablist]').getAttribute('aria-label'),'工作区面板');
 const tabs=[...doc.querySelectorAll('[role=tab]')];
 assert.equal(tabs.length,3);
 const switchTab=i=>tabs[i].dispatchEvent(new w.MouseEvent('mousedown',{bubbles:true,button:0}));
 switchTab(1);await wait(()=>tabs[1].getAttribute('aria-selected')==='true',detail);assert.ok(doc.querySelector('.ade-editor'));
 switchTab(2);await wait(()=>tabs[2].getAttribute('aria-selected')==='true',detail);assert.ok(doc.querySelector('.terminal-head'));
 switchTab(0);await wait(()=>tabs[0].getAttribute('aria-selected')==='true',detail);
 assert.ok(doc.querySelector('.review-tools'));assert.deepEqual(errors,[]);
});
