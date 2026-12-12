#!/usr/bin/env node
// Local integration fixture. This is not included in the application launch path.
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
const emit=o=>console.log(JSON.stringify(o));
const dir=process.argv[process.argv.indexOf('--session-dir')+1];
let timer;
for await(const line of createInterface({input:process.stdin})){
 const {id,type,message}=JSON.parse(line);
 if(type==='abort'){clearTimeout(timer);emit({id,type:'response',command:'abort',success:true});emit({type:'agent_settled'});continue;}
 if(type!=='prompt')continue;
 if(message==='fail'){emit({id,type:'response',command:'prompt',success:false,error:'test provider failed'});continue;}
 emit({id,type:'response',command:'prompt',success:true,data:{disposition:'started'}});emit({type:'agent_start'});
 timer=setTimeout(()=>{
  const f=join(dir,'fixture.jsonl');let prev='';try{prev=readFileSync(f,'utf8');}catch{}
  writeFileSync(f,prev+message+'\n');writeFileSync('generated.txt',message+'\n');
  emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'done '+message}});
  emit({type:'agent_end'});emit({type:'agent_settled'});
 },message==='slow'?5000:55);
}
