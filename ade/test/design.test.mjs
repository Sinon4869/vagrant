import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const base=new URL('../design-extension/',import.meta.url);
const source=readFileSync(new URL('popup.js',base),'utf8');
const manifest=JSON.parse(readFileSync(new URL('manifest.json',base),'utf8'));
test('design capture requests temporary active-tab access only and rejects non-loopback',async()=>{
 assert.deepEqual(manifest.permissions,['activeTab','scripting']);
 assert.equal(manifest.host_permissions,undefined);
 assert.equal(manifest.content_scripts,undefined);
 const items={},calls=[];let url='https://localhost.example.invalid/';
 const ctx={document:{getElementById(id){return items[id]??={focus(){},select(){}};}},chrome:{
  tabs:{async query(){return [{id:1,url}];}},
  scripting:{async executeScript(o){calls.push(o);return [{result:{selector:'#demo',style:{display:'grid'}}}];}}
 },URL,window:{close(){}}};
 vm.runInNewContext(source,ctx);
 await items.pick.onclick();
 assert.equal(calls.length,0);assert.match(items.status.textContent,/只支持/);
 url='http://127.0.0.1:3000/';
 await items.capture.onclick();
 assert.equal(calls.length,1);assert.equal(calls[0].target.tabId,1);assert.equal(calls[0].target.frameIds[0],0);
 assert.equal(JSON.parse(items.result.value).selector,'#demo');
});
