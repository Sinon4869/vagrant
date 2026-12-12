import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listWorkspaceFiles,readWorkspaceFile,searchWorkspaceFiles,writeWorkspaceFile} from '../editor.mjs';

function fixture(t){
 const base=mkdtempSync(join(tmpdir(),'vagrant-editor-test-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const work=join(base,'work');
 mkdirSync(work);
 return {base,work};
}
const status=code=>({status:code,statusCode:code});

test('editor browses worktree paths and limits access to regular, visible files',t=>{
 const {base,work}=fixture(t);
 mkdirSync(join(work,'docs'));
 for(const [path,value] of Object.entries({
  'docs/笔记.md':'# 你好\n', '.gitignore': 'node_modules\n', '.git':'gitdir: ../private',
  '.env.local':'secret hidden', 'credentials.json':'secret plain', 'build-key.pem':'secret key',
  '.npmrc':'secret token', 'known_hosts':'secret ssh', 'binary.bin':Buffer.from([0,255]),
 }))writeFileSync(join(work,path),value);
 writeFileSync(join(base,'outside.txt'),'outside');
 symlinkSync(join(base,'outside.txt'),join(work,'symlink.txt'));
 symlinkSync(base,join(work,'outside'),'dir');
 linkSync(join(base,'outside.txt'),join(work,'hard.txt'));

 const root=listWorkspaceFiles(work);
 assert.equal(root.path,'');
 assert.equal(root.truncated,false);
 assert.deepEqual(root.entries.map(e=>e.name).sort(),['.gitignore','binary.bin','docs','hard.txt']);
 assert.deepEqual(listWorkspaceFiles(work,{path:'docs'}).entries,[{name:'笔记.md',path:'docs/笔记.md',kind:'file'}]);
 const note=readWorkspaceFile(work,{path:'docs/笔记.md'});
 assert.equal(note.content,'# 你好\n');
 assert.equal(note.preview,'markdown');
 assert.equal(note.bytes,9);
 assert.match(note.revision,/^[a-f0-9]{64}$/);
 for(const path of ['../outside.txt','docs/../../outside.txt','docs//x','./docs','/etc/passwd','C:\\secret','file.txt:stream','abc\u0000def']){
  assert.throws(()=>readWorkspaceFile(work,{path}),status(400),path);
 }
 for(const path of ['symlink.txt','outside/outside.txt','hard.txt','.git','.npmrc','.env.local','credentials.json','build-key.pem','known_hosts']){
  assert.throws(()=>readWorkspaceFile(work,{path}),status(403),path);
 }
 assert.throws(()=>readWorkspaceFile(work,{path:'binary.bin'}),status(415));
 assert.throws(()=>readWorkspaceFile(work,{path:'missing.txt'}),status(404));
 assert.throws(()=>listWorkspaceFiles(work,{path:'outside'}),status(403));
});

test('editor saves an exact version and preserves encoding, executable mode, and external edits',t=>{
 const {work}=fixture(t), path='run.sh';
 const absolute=join(work,path);
 writeFileSync(absolute,'\uFEFFa\r\nb\r\n',{mode:0o751});
 const original=readWorkspaceFile(work,{path});
 assert.equal(original.content,'\uFEFFa\r\nb\r\n');
 const same=writeWorkspaceFile(work,{path,revision:original.revision,content:original.content});
 assert.equal(same.revision,original.revision);
 const result=writeWorkspaceFile(work,{path,revision:original.revision,content:'\uFEFFc\r\n'});
 assert.notEqual(result.revision,original.revision);
 assert.equal(readWorkspaceFile(work,{path}).revision,result.revision);
 assert.equal(readFileSync(absolute,'utf8'),'\uFEFFc\r\n');
 if(process.platform!=='win32')assert.equal(statSync(absolute).mode&0o777,0o751);
 assert.throws(()=>writeWorkspaceFile(work,{path,revision:original.revision,content:'stale write'}),status(409));
 writeFileSync(absolute,'external edit');
 assert.throws(()=>writeWorkspaceFile(work,{path,revision:result.revision,content:'stale write'}),status(409));
 assert.equal(readFileSync(absolute,'utf8'),'external edit');
 assert.deepEqual(readdirSync(work),[path]);
 assert.throws(()=>writeWorkspaceFile(work,{path,content:'x'}),status(400));
 assert.throws(()=>writeWorkspaceFile(work,{path,revision:result.revision,content:'\uD800'}),status(400));
 assert.throws(()=>writeWorkspaceFile(work,{path,revision:result.revision,content:'中'.repeat(100_000)}),status(413));
 if(process.platform!=='win32'){
  chmodSync(absolute,0o444);
  const fresh=readWorkspaceFile(work,{path});
  assert.throws(()=>writeWorkspaceFile(work,{path,revision:fresh.revision,content:'no'}),status(403));
 }
});

test('editor searches filenames and literal content without scanning hidden material',t=>{
 const {base,work}=fixture(t);
 mkdirSync(join(work,'src'));
 const phrase='NEEDLE [x]';
 writeFileSync(join(work,'find.md'),'intro\r\nNEEDLE [x]\r\nnext needle [X]');
 writeFileSync(join(work,'src','Needle.js'),'unrelated');
 writeFileSync(join(work,'src','exact.txt'),'prefix needle [x]\nneedle X');
 writeFileSync(join(work,'.env'),phrase);
 writeFileSync(join(work,'secrets.json'),phrase);
 writeFileSync(join(base,'linked.txt'),phrase);
 symlinkSync(join(base,'linked.txt'),join(work,'symlink.txt'));
 linkSync(join(base,'linked.txt'),join(work,'hard.txt'));
 const all=searchWorkspaceFiles(work,{query:'needle [x]'});
 assert.deepEqual(all.results.map(({path,line,column})=>({path,line,column})),[
  {path:'find.md',line:2,column:1},{path:'find.md',line:3,column:6},{path:'src/exact.txt',line:1,column:8}
 ]);
 const scoped=searchWorkspaceFiles(work,{query:'needle',path:'src'});
 assert.ok(scoped.results.some(r=>r.kind==='name'&&r.path==='src/Needle.js'));
 assert.ok(scoped.results.every(r=>r.path.startsWith('src/')));
 assert.throws(()=>searchWorkspaceFiles(work,{query:'   '}),status(400));
 assert.throws(()=>searchWorkspaceFiles(work,{query:'a'.repeat(161)}),status(400));
});

test('editor caps response size, rejects oversized files, and truncates search output',t=>{
 const {work}=fixture(t);
 const path='big.txt';
 writeFileSync(join(work,path),'x'.repeat(256*1024+1));
 assert.throws(()=>readWorkspaceFile(work,{path}),status(413));
 writeFileSync(join(work,'many.txt'),'match\n'.repeat(300));
 for(let i=0;i<430;i++)writeFileSync(join(work,('file-'+i+'.txt')),'');
 const listing=listWorkspaceFiles(work);
 assert.equal(listing.entries.length,420);
 assert.equal(listing.truncated,true);
 const search=searchWorkspaceFiles(work,{query:'match'});
 assert.equal(search.results.length,100);
 assert.equal(search.truncated,true);
});
