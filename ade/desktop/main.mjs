import {app,BrowserWindow,dialog,session} from 'electron';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {createPortfolio} from '../portfolio.mjs';
import {serve} from '../server.mjs';

app.enableSandbox();
if(!app.requestSingleInstanceLock())app.quit();
let server, runtime, win;
async function start(){
 const argv=process.argv.slice(app.isPackaged?1:2).filter(s=>s!=='--');
 let dirs=argv.map(x=>resolve(x));
 if(!dirs.length){
  const pick=await dialog.showOpenDialog({title:'选择可信的 Git 仓库',properties:['openDirectory','multiSelections']});
  if(pick.canceled){app.quit();return;}
  dirs=pick.filePaths;
 }
 const home=process.env.VAGRANT_ADE_HOME??join(homedir(),'.vagrant-ade');
 runtime=createPortfolio({paths:dirs,home,pi:process.env.VAGRANT_PI_BIN??'pi',model:process.env.VAGRANT_PI_MODEL});
 server=serve(runtime,0,{home,enableTerminal:process.env.VAGRANT_DISABLE_TERMINAL!=='1'});
 await new Promise((ok,fail)=>{server.once('listening',ok);server.once('error',fail);});
 const origin='http://127.0.0.1:'+server.address().port;
 const isolated=session.fromPartition('vagrant-workbench');
 isolated.setPermissionRequestHandler((_webContents,_permission,cb)=>cb(false));
 isolated.setPermissionCheckHandler(()=>false);
 win=new BrowserWindow({title:'Vagrant ADE',width:1280,height:820,show:false,minWidth:660,webPreferences:{
  session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false
 }});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-attach-webview',e=>e.preventDefault());
 const guard=(e,u)=>{try{if(new URL(u).origin!==origin)e.preventDefault();}catch{e.preventDefault();}};
 win.webContents.on('will-navigate',guard);
 win.webContents.on('will-redirect',guard);
 win.once('ready-to-show',()=>win.show());
 await win.loadURL(origin);
}
app.on('second-instance',()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',()=>{runtime?.close();server?.closeAllConnections();server?.close();});
app.whenReady().then(start).catch(e=>{dialog.showErrorBox('Vagrant ADE',e.message);app.quit();});
