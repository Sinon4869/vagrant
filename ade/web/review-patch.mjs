const MAX_ROWS=15000;
const pathDecoder=new TextDecoder(), pathEncoder=new TextEncoder();
const escapes={a:7,b:8,t:9,n:10,v:11,f:12,r:13,'"':34,'\\':92};

function patchPath(raw,prefix){
 raw=raw.split('\t',1)[0];
 if(raw==='/dev/null')return null;
 if(raw.startsWith('"')){
  if(!raw.endsWith('"'))return;
  const bytes=[];
  for(let i=1;i<raw.length-1;){
   if(raw[i]==='\\'){
    const octal=/^[0-3][0-7]{2}/.exec(raw.slice(i+1,i+4));
    if(octal){bytes.push(Number.parseInt(octal[0],8));i+=4;continue;}
    const escape=escapes[raw[++i]];
    if(escape===undefined)return;
    bytes.push(escape);i++;continue;
   }
   if(raw[i]==='"')return;
   const char=String.fromCodePoint(raw.codePointAt(i));
   bytes.push(...pathEncoder.encode(char));i+=char.length;
  }
  raw=pathDecoder.decode(Uint8Array.from(bytes));
 }
 if(raw.startsWith(prefix)&&raw.length>prefix.length)return raw.slice(prefix.length);
}

// Stable anchors only for actual hunk lines, with independent left and right numbers.
export function parsePatchLines(diff){
 const lines=String(diff??'').split('\n').slice(0,MAX_ROWS);
 const anchors=Array(lines.length).fill(null);
 let oldPath,newPath,hunk,binary=false;
 for(const [i,row] of lines.entries()){
  if(row.startsWith('diff --git ')){oldPath=newPath=hunk=undefined;binary=false;continue;}
  if(binary)continue;
  if(!hunk&&(row==='GIT binary patch'||row.startsWith('Binary files '))){binary=true;continue;}
  if(!hunk&&row.startsWith('--- ')){oldPath=patchPath(row.slice(4),'a/');continue;}
  if(!hunk&&row.startsWith('+++ ')){newPath=patchPath(row.slice(4),'b/');continue;}
  const header=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(row);
  if(header){
   const parts=[Number(header[1]),Number(header[2]??1),Number(header[3]),Number(header[4]??1)];
   hunk=oldPath!==undefined&&newPath!==undefined&&(newPath??oldPath)&&parts.every(Number.isSafeInteger)
    ?{left:parts[0],leftCount:parts[1],right:parts[2],rightCount:parts[3]}:undefined;
   continue;
  }
  if(!hunk)continue;
  if(row==='\\ No newline at end of file')continue;
  const mark=row[0];
  if(mark!=='+'&&mark!=='-'&&mark!==' '){hunk=undefined;continue;}
  const takeLeft=mark!=='+',takeRight=mark!=='-';
  if((takeLeft&&(!hunk.leftCount||hunk.left<1))||(takeRight&&(!hunk.rightCount||hunk.right<1))){hunk=undefined;continue;}
  const oldLine=takeLeft?hunk.left++:null,newLine=takeRight?hunk.right++:null;
  if(takeLeft)hunk.leftCount--;
  if(takeRight)hunk.rightCount--;
  anchors[i]={row:i,path:mark==='-'?oldPath:newPath,oldLine,newLine,kind:mark==='-'?'removed':mark==='+'?'added':'context'};
  if(!hunk.leftCount&&!hunk.rightCount)hunk=undefined;
 }
 return anchors;
}
