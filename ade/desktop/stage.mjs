import {copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,renameSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ade=fileURLToPath(new URL('../',import.meta.url));
const runtimeFiles=['cli.mjs','compare.mjs','editor.mjs','evidence.mjs','portfolio.mjs','review-tools.mjs','runtime.mjs','server.mjs','terminal.mjs','work-card.mjs'];
export function stageApp(dir){
 const target=join(dir,'ade');
 if(!existsSync(join(ade,'ui','dist','index.html')))throw Error('Build the workbench first: npm --prefix ade/ui run build');
 mkdirSync(join(target,'desktop'),{recursive:true});
 for(const file of runtimeFiles)copyFileSync(join(ade,file),join(target,file));
 for(const file of ['sidecar.mjs','startup.mjs'])copyFileSync(join(ade,'desktop',file),join(target,'desktop',file));
 for(const sub of ['web','ui/dist'])cpSync(join(ade,sub),join(target,sub),{recursive:true});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const staged=join(ade,'desktop','staged'),temp=mkdtempSync(join(dirname(staged),'stage-'));
 try{stageApp(temp);rmSync(staged,{recursive:true,force:true});renameSync(temp,staged);}
 finally{rmSync(temp,{recursive:true,force:true});}
}
