import {join} from 'node:path';
import {homedir} from 'node:os';
import {createPortfolio} from '../portfolio.mjs';
import {serve} from '../server.mjs';

// Shared production entry point for the packaged MyGo sidecar and staging tests.
export async function startLocalWorkbench(paths,{env=process.env,home=env.VAGRANT_ADE_HOME??join(homedir(),'.vagrant-ade')}={}){
 const entry=env.VAGRANT_DESKTOP_PI_ENTRY,windows=process.platform==='win32';
 const runtime=createPortfolio({paths,home,pi:entry?process.execPath:env.VAGRANT_PI_BIN??'pi',piArgs:entry?[entry]:[],model:env.VAGRANT_PI_MODEL});
 const server=serve(runtime,0,{home,enableTerminal:!windows&&env.VAGRANT_DISABLE_TERMINAL!=='1',piProblem:env.VAGRANT_DESKTOP_PI_PROBLEM??'',terminalProblem:windows?'Windows 预览版暂不提供内置 POSIX 终端，请使用系统终端。':''});
 try{
  await new Promise((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
 }catch(e){runtime.close();throw e;}
 let closed=false;
 return {origin:'http://127.0.0.1:'+server.address().port,close(){
  if(closed)return;closed=true;
  runtime.close();server.closeAllConnections();server.close();
 }};
}
