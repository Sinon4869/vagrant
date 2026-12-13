import {startLocalWorkbench} from './startup.mjs';

const paths=process.argv.slice(2);
if(!paths.length){console.error('Select at least one trusted Git repository.');process.exit(2);}
try{
 const workbench=await startLocalWorkbench(paths);
 let closing=false;
 function close(){
  if(closing)return;closing=true;
  workbench.close();process.stdin.pause();
  setTimeout(()=>process.exit(0),700).unref();
 }
 process.stdin.on('end',close);
 process.stdin.on('error',close);
 process.stdin.resume();
 process.once('SIGTERM',close);
 process.once('SIGINT',close);
 // Single startup handshake, read by the owner over a private process pipe.
 console.log(JSON.stringify({origin:workbench.origin}));
}catch(e){console.error(e.message);process.exitCode=1;}
