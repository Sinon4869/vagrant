import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createPortfolio} from '../portfolio.mjs';
import {createRuntime,git} from '../runtime.mjs';
import {createReviewTools,parseGitHubRemote} from '../review-tools.mjs';
import {parsePatchLines} from '../web/review-patch.mjs';

function init(root){
 mkdirSync(root);
 git(root,['init','-q','-b','main']);git(root,['config','user.name','Test']);
 git(root,['config','user.email','test@example.invalid']);git(root,['config','commit.gpgsign','false']);
 writeFileSync(join(root,'base.txt'),'first\nsecond\nthird\n');
 git(root,['add','.']);git(root,['commit','-qm','Initial synthetic fixture']);
}
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'ade-review-test-'));
 const root=join(dir,'repo'),home=join(dir,'state');init(root);
 let runtime=createRuntime({root,home});t.after(()=>{runtime.close();rmSync(dir,{recursive:true,force:true});});
 return {runtime,root,home};
}

test('real Git hunks anchor context, additions and deletions with decoded paths and stable left/right numbering',t=>{
 const {runtime}=fixture(t),w=runtime.create('Localized change');
 writeFileSync(join(w.path,'base.txt'),'first\n++ second\nthird\n');
 writeFileSync(join(w.path,'中文 file\tname.txt'),'one line');
 writeFileSync(join(w.path,'binary.bin'),Buffer.from([0,1,2,3,4]));
 const patch=runtime.review(w.id),rows=patch.diff.split('\n'),anchors=parsePatchLines(patch.diff);
 const row=text=>rows.indexOf(text);
 assert.deepEqual(anchors[row('-second')],{row:row('-second'),path:'base.txt',oldLine:2,newLine:null,kind:'removed'});
 assert.deepEqual(anchors[row('+++ second')],{row:row('+++ second'),path:'base.txt',oldLine:null,newLine:2,kind:'added'});
 assert.deepEqual(anchors[row(' third')],{row:row(' third'),path:'base.txt',oldLine:3,newLine:3,kind:'context'});
 assert.deepEqual(anchors[row('+one line')],{row:row('+one line'),path:'中文 file\tname.txt',oldLine:null,newLine:1,kind:'added'});
 assert.equal(anchors[row('GIT binary patch')],null);
 assert.equal(anchors[row('\\ No newline at end of file')],null);
 assert.equal(anchors[rows.findIndex(line=>line.startsWith('@@'))],null);
 const next=parsePatchLines('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -33 +44 @@ method\n-old\n+new\n@@ -100 +105 @@\n context\n');
 assert.deepEqual(next[7],{row:7,path:'a',oldLine:100,newLine:105,kind:'context'});
});

test('notes persist by workspace and snapshot, stale notes cannot be added, and draft generation never commits or pushes',async t=>{
 const {runtime,home}=fixture(t),w=runtime.create('Explain retry handling');
 const other=runtime.create('Unrelated workspace');
 const service=createReviewTools({runtime,home}),action=b=>service.action(w.id,b);
 writeFileSync(join(w.path,'base.txt'),'first\nupdated\nthird\n');
 writeFileSync(join(w.path,'`file`.md'),'docs\n');
 const patch=runtime.review(w.id),row=patch.diff.split('\n').indexOf('+updated');
 const {note}=await action({action:'add',stamp:patch.stamp,row,message:' Explain this behavior. '});
 assert.equal(note.message,'Explain this behavior.');
 assert.equal(note.anchor.path,'base.txt');assert.equal(note.anchor.newLine,2);
 assert.ok(!('diff' in note));assert.equal(note.stamp,patch.stamp);
 assert.equal(statSync(join(home,'review-notes.json')).mode&0o777,0o600);
 const reopened=createReviewTools({runtime,home});
 assert.deepEqual((await reopened.action(w.id,{action:'list'})).notes,[note]);
 assert.deepEqual((await service.action(other.id,{action:'list'})).notes,[]);
 await assert.rejects(service.action(other.id,{action:'remove',noteId:note.id,stamp:patch.stamp}),{status:404});
 await assert.rejects(action({action:'add',stamp:patch.stamp,row:0,message:'not a line'}),{status:400});
 await assert.rejects(action({action:'add',stamp:patch.stamp,row,message:'a'.repeat(1201)}),{status:400});
 const draft=await action({action:'draft',stamp:patch.stamp});
 assert.deepEqual(await action({action:'draft',stamp:patch.stamp}),draft);
 assert.equal(draft.commitMessage,'Explain retry handling');
 assert.equal(draft.prTitle,'Explain retry handling');
 assert.equal(draft.includesUncommitted,true);
 assert.doesNotMatch(draft.prBody,/Explain this behavior/);
 assert.match(draft.prBody,/M  base\.txt/);
 assert.ok(draft.prBody.includes('A  "\\u0060file\\u0060.md"'));
 assert.equal(git(w.path,['rev-parse','HEAD']).trim(),w.base);
 assert.equal(runtime.review(w.id).stamp,patch.stamp);
 writeFileSync(join(w.path,'base.txt'),'first\nrewritten\nthird\n');
 await assert.rejects(action({action:'add',stamp:patch.stamp,row,message:'stale'}),{status:409});
 await assert.rejects(action({action:'draft',stamp:patch.stamp}),{status:409});
 assert.deepEqual((await action({action:'list'})).notes,[note]);
 assert.deepEqual(await action({action:'remove',stamp:patch.stamp,noteId:note.id}),{removed:note.id});
 assert.deepEqual((await createReviewTools({runtime,home}).action(w.id,{action:'list'})).notes,[]);
 const current=runtime.review(w.id);
 runtime.commit(w.id,{stamp:current.stamp,message:'Make a fixture commit for the post-commit draft'});
 const committed=await action({action:'draft',stamp:runtime.review(w.id).stamp});
 assert.equal(committed.commitMessage,'');assert.equal(committed.includesUncommitted,false);
 assert.equal(committed.changedFiles,2);assert.match(committed.prBody,/M  base\.txt/);
});

test('explicit gh lookup accepts fixed GET and validated numbers from that workspace origin; no live network',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'ade-review-gh-test-')),one=join(dir,'one'),two=join(dir,'two'),home=join(dir,'state');
 init(one);init(two);
 git(one,['remote','add','origin','https://github.com/Owner-One/Repository.one.git']);
 git(two,['remote','add','origin','git@github.com:Owner-Two/repo-two.git']);
 const runtime=createPortfolio({paths:[one,two],home});
 t.after(()=>{runtime.close();rmSync(dir,{recursive:true,force:true});});
 const id=runtime.create('Review release','HEAD',runtime.choices().find(x=>x.root===two).id).id;
 const calls=[];
 const execute=async(bin,args,options)=>{
  calls.push({bin,args,options});
  if(args.at(-1).endsWith('/issues/23'))return {stdout:JSON.stringify({number:23,title:'Separate \\u0000 <title>',state:'open',user:{login:'reviewer'},html_url:'javascript:thisIsUntrusted()'})};
  if(args.at(-1).endsWith('/issues/42'))return {stdout:JSON.stringify({number:42,title:'A PR',state:'open',pull_request:{}})};
  if(args.at(-1).endsWith('/pulls/42'))return {stdout:JSON.stringify({number:42,title:'A PR',state:'closed',merged:true,base:{ref:'main'},head:{ref:'review'}})};
  throw Object.assign(Error('fixture error'),{stderr:'gh: Not Found (HTTP 404) redacted'});
 };
 const api=createReviewTools({runtime,home,execute}),action=b=>api.action(id,b);
 const known=await action({action:'list'});
 assert.equal(known.github.slug,'Owner-Two/repo-two');assert.equal(calls.length,0);
 for(const number of [0,-1,'23',2.3,2_147_483_648,Number.NaN])
  await assert.rejects(action({action:'github',kind:'issue',number}),{status:400});
 await assert.rejects(action({action:'github',kind:'merge',number:42}),{status:400});
 assert.equal(calls.length,0);
 const result=await action({action:'github',kind:'issue',number:23,repo:'someone/else',method:'POST'});
 assert.deepEqual(result,{kind:'issue',number:23,title:'Separate \\u0000 <title>',author:'reviewer',state:'open',url:'https://github.com/Owner-Two/repo-two/issues/23'});
 assert.equal(calls[0].bin,'gh');
 assert.deepEqual(calls[0].args,['api','--hostname','github.com','--method','GET','/repos/Owner-Two/repo-two/issues/23']);
 assert.equal(calls[0].options.cwd,home);assert.equal(calls[0].options.env.GH_PROMPT_DISABLED,'1');
 await assert.rejects(action({action:'github',kind:'issue',number:42}),{status:404});
 assert.deepEqual(await action({action:'github',kind:'pr',number:42}),{kind:'pr',number:42,title:'A PR',author:'',state:'merged',url:'https://github.com/Owner-Two/repo-two/pull/42',draft:false,base:'main',head:'review'});
 await assert.rejects(action({action:'github',kind:'pr',number:43}),{status:404});
 git(two,['remote','set-url','--add','origin','https://github.com/other/other']);
 assert.equal((await action({action:'list'})).github,null);
 await assert.rejects(action({action:'github',kind:'issue',number:23}),{status:409});
 assert.equal(calls.length,4);
});

test('GitHub remote parsing rejects credentials, redirects, raw traversal and enterprise URLs',()=>{
 assert.deepEqual(parseGitHubRemote('ssh://git@github.com/Owner/repo_2.git'),{owner:'Owner',repo:'repo_2',slug:'Owner/repo_2'});
 for(const bad of ['https://github.com.evil.com/a/b','https://user:pass@github.com/a/b','https://github.com/a/b?x=y',
  'https://github.com/a/b#anchor','git@github.com:a/..','https://github.com/a/%2e%2e','https://github.com/a/b/evil',
  'https://github.com/a/--help@b','ssh://git@enterprise.example/a/b','ssh://git@github.com:22/a/b','file:///a/b'])
  assert.equal(parseGitHubRemote(bad),null,bad);
});

test('CI reads exact fresh PR head, separates provider coverage and does not imply local verification',async t=>{
 const {runtime,root,home}=fixture(t),w=runtime.create('Review CI');
 git(root,['remote','add','origin','https://github.com/Owner/repo.git']);
 const calls=[],head=w.base,other='a'.repeat(40);
 let mode='ok',remoteHead=head;
 const execute=async(_bin,args)=>{
  assert.deepEqual(args.slice(0,5),['api','--hostname','github.com','--method','GET']);
  const path=args.at(-1);calls.push(path);
  const response=value=>({stdout:JSON.stringify(value)});
  if(path==='/repos/Owner/repo/pulls/17')return response({number:17,title:'CI fixture',state:'open',head:{sha:remoteHead,ref:'work',repo:{full_name:mode==='fork'?'Elsewhere/repo':'Owner/repo'}}});
  if(path==='/repos/Owner/repo/commits/'+remoteHead+'/check-runs?filter=latest&per_page=30'){
   return response({total_count:32,check_runs:[
    {name:'Build',head_sha:remoteHead,status:'completed',conclusion:'success',app:{slug:'github-actions'},details_url:'https://outside.invalid'},
    {name:'Lint',head_sha:remoteHead,status:'in_progress',conclusion:'success'},
    {name:'Integration',head_sha:remoteHead,status:'completed',conclusion:'failure'},
    {name:'Stale green',head_sha:other,status:'completed',conclusion:'success'},
   ]});
  }
  if(path==='/repos/Owner/repo/commits/'+remoteHead+'/status?per_page=30'){
   if(mode==='partial')throw Object.assign(Error('request failure with secret token'),{stderr:'not for display'});
   return response({sha:mode==='wrong-status'?'b'.repeat(40):remoteHead,total_count:1,statuses:[{context:'legacy/build',state:'pending',target_url:'javascript:ignored()'}]});
  }
  assert.fail('Unexpected request: '+path);
 };
 const api=createReviewTools({runtime,home,execute});
 const check=()=>api.action(w.id,{action:'github-checks',kind:'pr',number:17,sha:other,repo:'ignored/else',method:'POST'});
 assert.equal((await api.action(w.id,{action:'list'})).github.slug,'Owner/repo');
 assert.equal(calls.length,0);
 await assert.rejects(api.action(w.id,{action:'github-checks',kind:'issue',number:17}),{status:400});
 const first=await check();
 assert.deepEqual(calls,['/repos/Owner/repo/pulls/17','/repos/Owner/repo/commits/'+head+'/check-runs?filter=latest&per_page=30','/repos/Owner/repo/commits/'+head+'/status?per_page=30']);
 assert.equal(first.head,head);assert.equal(first.localHead,head);assert.equal(first.relation,'same');
 assert.equal(first.fork,false);assert.equal(first.checks.total,32);assert.equal(first.checks.limited,true);
 assert.deepEqual(first.checks.rows.map(x=>[x.name,x.status,x.conclusion]),[['Build','completed','success'],['Lint','in_progress',null],['Integration','completed','failure']]);
 assert.deepEqual(first.statuses.rows,[{name:'legacy/build',status:'pending',conclusion:null}]);
 assert.doesNotMatch(JSON.stringify(first),/outside.invalid|javascript:/);
 writeFileSync(join(w.path,'base.txt'),'dirty snapshot\n');
 mode='fork';
 const dirty=await check();assert.equal(dirty.relation,'dirty');assert.equal(dirty.fork,true);
 mode='partial';remoteHead='c'.repeat(40);
 const partial=await check();assert.equal(partial.relation,'different');assert.equal(partial.localHead,head);
 assert.equal(partial.statuses.availability,'unavailable');assert.equal(partial.checks.rows.length,3);
 assert.doesNotMatch(JSON.stringify(partial),/secret|not for display/);
 mode='wrong-status';
 assert.equal((await check()).statuses.availability,'invalid');
 remoteHead='invalid head /../';
 const before=calls.length;
 await assert.rejects(check(),{status:502});
 assert.equal(calls.length,before+1);
 assert.equal(git(w.path,['rev-parse','HEAD']).trim(),head);
});
