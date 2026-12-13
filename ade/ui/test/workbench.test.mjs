import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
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
for(const piProblem of ['', '未找到 Pi。请配置 VAGRANT_PI_BIN 后重启。'])
test(piProblem?'desktop missing Pi preserves drafts and leaves Git usable':'production React/Shadcn bundle mounts and drives the real local service',async t=>{
 const tmp=mkdtempSync(join(tmpdir(),'vagrant-ui-')),root=join(tmp,'repo'),home=join(tmp,'ade');mkdirSync(root);
 git(root,['init','-qb','main']);git(root,['config','user.name','UI Fixture']);git(root,['config','user.email','ui-fixture@example.invalid']);
 writeFileSync(join(root,'README.md'),'seed\n');git(root,['add','.']);git(root,['commit','-qm','Fixture']);
 const ghCalls=join(tmp,'github.log');
 if(!piProblem){
  const head=git(root,['rev-parse','HEAD']).trim(),bin=join(tmp,'bin'),previous=process.env.PATH;
  git(root,['remote','add','origin','https://github.com/UI-Fixture/example.git']);
  mkdirSync(bin);
  const responses={
   '/repos/UI-Fixture/example/pulls/9':{number:9,title:'UI fixture CI',state:'open',
    head:{sha:head,ref:'fixture',repo:{full_name:'UI-Fixture/example'}},base:{ref:'main'}},
   ['/repos/UI-Fixture/example/commits/'+head+'/check-runs?filter=latest&per_page=30']:{total_count:2,
    check_runs:[{name:'Main build',host_url:'javascript:ignored()',head_sha:head,status:'completed',conclusion:'success'},
    {name:'CI integration',head_sha:head,status:'completed',conclusion:'failure'}]},
   ['/repos/UI-Fixture/example/commits/'+head+'/status?per_page=30']:{sha:head,total_count:1,statuses:[{context:'Legacy review',state:'pending'}]},
  };
  const script='#!'+process.execPath+'\n'+
   'const fs=require("node:fs");const responses='+JSON.stringify(responses)+';'+
   'const args=process.argv.slice(2),path=args.at(-1);'+
   'if(JSON.stringify(args.slice(0,5))!==JSON.stringify(["api","--hostname","github.com","--method","GET"])||!responses[path])process.exit(92);'+
   'fs.appendFileSync('+JSON.stringify(ghCalls)+',path+"\\n");console.log(JSON.stringify(responses[path]));';
  writeFileSync(join(bin,'gh'),script,{mode:0o700});
  process.env.PATH=bin+':'+(previous??'');
  t.after(()=>{if(previous===undefined)delete process.env.PATH;else process.env.PATH=previous;});
 }
 const rt=createRuntime({root,home,pi:fileURLToPath(new URL('../../test/fake-pi.mjs',import.meta.url))});
 const server=serve(rt,0,{home,piProblem});await new Promise(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+server.address().port,r=await fetch(base);
 assert.equal(r.status,200);const html=await r.text();assert.match(html,/id="root"/);
 const modulePath=html.match(/src="(\/ui-assets\/[^"]+\.js)"/)?.[1], stylePath=html.match(/href="(\/ui-assets\/[^"]+\.css)"/)?.[1];
 assert.ok(modulePath&&stylePath);
 assert.match((await fetch(base+stylePath)).headers.get('content-type'),/text\/css/);
 const module=await fetch(base+modulePath);
 assert.match(module.headers.get('content-type'),/text\/javascript/);
 const dom=new JSDOM(html,{url:base,runScripts:'outside-only',pretendToBeVisual:true});
 let paused=false,replayRequests=[],promptRequests=0;
 const w=dom.window,errors=[],connections=new Set();w.addEventListener('error',e=>errors.push(e.error??e.message));
 const req=(url,options={})=>fetch(new URL(url,base),{...options,headers:{...options.headers,...(options.method==='POST'?{Origin:base}:{})}});
 // The harness forwards fetch to Node, so the abort signal must come from that same realm.
 w.AbortController=AbortController;
 w.fetch=(url,options)=>{
  if(String(url).endsWith('/prompt'))promptRequests++;
  return req(url,options);
 };w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 w.ResizeObserver=class{observe(){} unobserve(){} disconnect(){}};
 w.HTMLElement.prototype.scrollIntoView=function(){};
 w.EventSource=class extends w.EventTarget{
  constructor(path){super();const controller=new AbortController();this.controller=controller;this.path=path;connections.add(this);
   if(path.includes('/events'))replayRequests.push(path);
   if(paused&&path.includes('/events'))queueMicrotask(()=>this.cut());
   else void this.read(path).catch(e=>{if(!controller.signal.aborted)errors.push(e);});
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
  cut(){this.controller.abort();this.onerror?.(new w.Event('error'));}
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
 prompt.value='fixture run';
 if(piProblem){
  await wait(()=>doc.body.textContent.includes(piProblem),detail);
  await wait(()=>doc.querySelector('[aria-label="会话连接"]')?.textContent==='会话已连接',detail);
  assert.equal(button('发送给 Pi'),undefined);
  prompt.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
  assert.equal(prompt.value,'fixture run');
  assert.equal(promptRequests,0);
  assert.ok(doc.querySelector('.review-tools'));
  assert.deepEqual(errors,[]);
  return;
 }
 const editProgress=()=>button('编辑进度');
 await wait(()=>!doc.querySelector('[role="dialog"]'),detail);
 (await wait(editProgress,detail)).click();
 const findCardDialog=()=>[...doc.querySelectorAll('[role="dialog"]')].find(el=>el.textContent.includes('编辑任务进度'));
 const cardDialog=await wait(findCardDialog,detail);
 const stage=cardDialog.querySelector('select'),note=cardDialog.querySelector('textarea'),pin=cardDialog.querySelector('input[type=checkbox]');
 const writeNote=text=>{
  w.Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set.call(note,text);
  note.dispatchEvent(new w.Event('input',{bubbles:true}));
 };
 stage.value='blocked';stage.dispatchEvent(new w.Event('change',{bubbles:true}));writeNote('等待合成测试');
 pin.click();
 (await wait(()=>button('保存进度'),detail)).click();
 const cardData=()=>doc.querySelector('[aria-label="任务进度卡"]')?.textContent??'';
 await wait(()=>cardData().includes('等待合成测试')&&!doc.querySelector('[role="dialog"]'),detail);
 assert.match(cardData(),/受阻/);assert.match(cardData(),/已置顶/);
 (await wait(editProgress,detail)).click();
 const conflictDialog=await wait(findCardDialog,detail);
 const conflictNote=conflictDialog.querySelector('textarea');
 w.Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set.call(conflictNote,'不要丢掉我的草稿');
 conflictNote.dispatchEvent(new w.Event('input',{bubbles:true}));
 const openTask=rt.list().find(x=>x.title==='重构回归');
 const token=(await req('/api/state').then(r=>r.json())).key;
 const external=await req('/api/workspaces/'+openTask.id+'/card',{method:'POST',headers:{'Content-Type':'application/json','X-ADE-Token':token},
  body:JSON.stringify({revision:1,note:'另一端已更新'})});
 assert.equal(external.status,200);
 await wait(()=>conflictDialog.textContent.includes('另一处已更新进度'),detail);
 assert.equal(conflictNote.value,'不要丢掉我的草稿');assert.equal(button('保存进度'),undefined);
 (await wait(()=>button('载入最新进度'),detail)).click();
 await wait(()=>conflictNote.value==='另一端已更新',detail);
 (await wait(()=>button('取消'),detail)).click();
 await wait(()=>!doc.querySelector('[role="dialog"]'),detail);
 const send=await wait(()=>button('发送给 Pi'),detail);
 const offline=[...connections].find(x=>x.path.includes('/events'));
 assert.ok(offline);
 const task=rt.list().find(x=>x.title==='重构回归');
 paused=true;
 send.click();offline.cut();
 await wait(()=>doc.querySelector('[aria-label="会话连接"]')?.textContent.includes('正在重连'),detail);
 assert.equal(button('发送给 Pi'),undefined);
 await wait(()=>rt.detail(task.id).workspace.status==='review',detail);
 assert.equal(doc.querySelectorAll('.message-assistant').length,0);
 paused=false;
 await wait(()=>doc.querySelector('[aria-label="会话连接"]')?.textContent==='会话已连接',detail);
 await wait(()=>doc.body.textContent.includes('done fixture run'),detail);
 assert.equal(doc.querySelectorAll('.message-assistant').length,1);
 assert.equal(promptRequests,1);
 assert.ok(replayRequests.length>=2);
 assert.equal(readFileSync(join(home,'sessions',task.id,'fixture.jsonl'),'utf8'),'fixture run\n');
 await wait(()=>doc.querySelector('.patch-preview')?.textContent.includes('+fixture run'),detail);
 assert.equal(doc.querySelector('[role=tablist]').getAttribute('aria-label'),'工作区面板');
 const tabs=[...doc.querySelectorAll('[role=tab]')];
 assert.equal(tabs.length,3);
 const switchTab=i=>tabs[i].dispatchEvent(new w.MouseEvent('mousedown',{bubbles:true,button:0}));
 switchTab(1);await wait(()=>tabs[1].getAttribute('aria-selected')==='true',detail);assert.ok(doc.querySelector('.ade-editor'));
 switchTab(2);await wait(()=>tabs[2].getAttribute('aria-selected')==='true',detail);assert.ok(doc.querySelector('.terminal-head'));
 switchTab(0);await wait(()=>tabs[0].getAttribute('aria-selected')==='true',detail);
 assert.ok(doc.querySelector('.review-tools'));assert.deepEqual(errors,[]);
 const github=await wait(()=>[...doc.querySelectorAll('.review-tools details')].find(e=>e.querySelector('summary')?.textContent==='GitHub 查询'&&e.textContent.includes('UI-Fixture/example')),detail);
 assert.equal(existsSync(ghCalls),false,'mounting the workbench must not call GitHub');
 github.open=true;
 const prKind=github.querySelector('select');prKind.value='pr';prKind.dispatchEvent(new w.Event('change',{bubbles:true}));
 const number=github.querySelector('input');number.value='9';number.dispatchEvent(new w.Event('input',{bubbles:true}));
 (await wait(()=>button('查询 CI'),detail)).click();
 const checked=await wait(()=>doc.querySelector('[aria-label="远端 CI 结果"]'),detail);
 assert.match(checked.textContent,/远端 CI 不覆盖本地未提交改动/);
 assert.match(checked.textContent,/Main build · 通过/);
 assert.match(checked.textContent,/CI integration · 失败/);
 assert.match(checked.textContent,/Legacy review · 待完成/);
 assert.equal(checked.querySelectorAll('a').length,0);
 assert.equal(readFileSync(ghCalls,'utf8').trim().split('\n').length,3);
 const fixtureWorkspace=rt.list().find(x=>x.title==='重构回归');
 const projectRoute='/api/workspaces/'+fixtureWorkspace.id+'/evidence';
 const {key}=await req('/api/state').then(r=>r.json());
 const post=async body=>{
  const r=await req(projectRoute,{method:'POST',headers:{'Content-Type':'application/json','X-ADE-Token':key},body:JSON.stringify(body)});
  assert.equal(r.status,200);return r.json();
 };
 const ticket=await post({action:'begin-project',tree:rt.review(fixtureWorkspace.id).tree,label:'Unit fixture'});
 await post({action:'finish-project',ticket:ticket.ticket,exitCode:0});
 (await wait(()=>button('刷新验证结果'),detail)).click();
 await wait(()=>doc.querySelector('[aria-label="快照验证"]')?.textContent.includes('本地项目测试：通过'),detail);
 (await wait(()=>button('运行 Git 检查'),detail)).click();
 await wait(()=>doc.querySelector('[aria-label="快照验证"]')?.textContent.includes('Git 补丁：通过'),detail);
 doc.querySelector('button[aria-label="新建工作区"]').click();
 const nextTitle=await wait(()=>doc.querySelector('[role=dialog] input[placeholder]'),detail);
 w.Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(nextTitle,'候选工作区');
 nextTitle.dispatchEvent(new w.Event('input',{bubbles:true}));
 (await wait(()=>button('创建工作区'),detail)).click();
 await wait(()=>doc.querySelector('h1')?.textContent==='候选工作区',detail);
 const sidebar=()=>[...doc.querySelectorAll('.workspace-row')].map(row=>row.querySelector('strong').textContent);
 assert.equal(sidebar()[0],'重构回归','pinned workspaces stay at the top');
 const stageFilter=doc.querySelector('select[aria-label="按任务阶段筛选"]');
 stageFilter.value='blocked';stageFilter.dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>sidebar().length===1,detail);assert.deepEqual(sidebar(),['重构回归']);
 stageFilter.value='';stageFilter.dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>sidebar().length===2,detail);

 (await wait(()=>button('对照候选'),detail)).click();
 await wait(()=>doc.querySelector('[role=dialog] select[aria-label="右侧候选"]')?.value,detail);
 (await wait(()=>button('生成对照'),detail)).click();
 await wait(()=>doc.querySelector('[aria-label="对照结果"]')?.textContent.includes('fixture run'),detail);
 assert.match(doc.querySelector('[aria-label="对照结果"]').textContent,/Git 补丁：通过/);
 assert.match(doc.querySelector('[aria-label="对照结果"]').textContent,/本地项目测试：通过/);
 const first=fixtureWorkspace;
 writeFileSync(join(first.path,'generated.txt'),'changed after test\n');
 doc.dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'Escape'}));
 await wait(()=>!doc.querySelector('[role=dialog]'),detail);
 [...doc.querySelectorAll('.workspace-row')].find(x=>x.textContent.includes('重构回归')).click();
 await wait(()=>doc.querySelector('[aria-label="快照验证"]')?.textContent.includes('旧快照已失效'),detail);
 assert.match(doc.querySelector('[aria-label="快照验证"]').textContent,/本地项目测试：旧快照已失效/);
 const commitMessage=doc.querySelector('#commit-message');
 w.Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(commitMessage,'docs: gated smoke test');
 (await wait(()=>button('验证后提交'),detail)).click();
 await wait(()=>doc.body.textContent.includes('当前快照无法验证提交'),detail);
 assert.equal(rt.detail(first.id).workspace.commit,null);
 const updated=await post({action:'begin-project',tree:rt.review(first.id).tree,label:'Updated unit fixture'});
 await post({action:'finish-project',ticket:updated.ticket,exitCode:0});
 (await wait(()=>button('运行 Git 检查'),detail)).click();
 await wait(()=>doc.querySelector('[aria-label="快照验证"]')?.textContent.includes('Git 补丁：通过'),detail);
 (await wait(()=>button('验证后提交'),detail)).click();
 await wait(()=>rt.detail(first.id).workspace.commit,detail);

 const second=rt.list().find(x=>x.title==='候选工作区');
 writeFileSync(join(second.path,'retained.txt'),'keep this unsigned change\n');
 const snapshots=[first,second].map(row=>rt.review(row.id).stamp);
 (await wait(()=>button('批量管理'),detail)).click();
 const chooseBatch=async()=>{
  for(const title of ['重构回归','候选工作区']){
   const field=await wait(()=>doc.querySelector('input[aria-label="选择工作区 '+title+'"]'),detail);
   assert.equal(field.disabled,false);field.click();
   await wait(()=>field.checked,detail);
  }
 };
 await chooseBatch();
 (await wait(()=>button('批量归档（2）'),detail)).click();
 const reviewBatch=await wait(()=>[...doc.querySelectorAll('[role="dialog"]')].find(el=>el.textContent.includes('批量归档 2 个工作区')),detail);
 assert.match(reviewBatch.textContent,/保留分支、文件、会话和进度卡/);
 assert.deepEqual([...reviewBatch.querySelectorAll('li')].map(x=>x.textContent),['重构回归','候选工作区']);
 (await wait(()=>button('取消'),detail)).click();
 await wait(()=>!doc.querySelector('[role="dialog"]'),detail);
 assert.deepEqual(rt.list().map(row=>row.archived),[false,false]);
 (await wait(()=>button('批量归档（2）'),detail)).click();
 (await wait(()=>button('确认归档'),detail)).click();
 await wait(()=>rt.list().every(row=>row.archived)&&!doc.querySelector('[role="dialog"]'),detail);
 const archiveToggle=await wait(()=>doc.querySelector('.archive-switch input'),detail);
 archiveToggle.click();await wait(()=>sidebar().length===2,detail);
 await chooseBatch();
 (await wait(()=>button('批量恢复（2）'),detail)).click();
 (await wait(()=>button('确认恢复'),detail)).click();
 await wait(()=>rt.list().every(row=>!row.archived)&&!doc.querySelector('[role="dialog"]'),detail);
 assert.deepEqual([first,second].map(row=>rt.review(row.id).stamp),snapshots);
 assert.equal(readFileSync(join(second.path,'retained.txt'),'utf8'),'keep this unsigned change\n');
 assert.equal(rt.detail(first.id).workspace.card.note,'另一端已更新');
 assert.deepEqual(errors,[]);
});
