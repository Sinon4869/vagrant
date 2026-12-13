let token='';
export async function api(path,body,{signal}={}){
 const headers=body===undefined?{}:{'Content-Type':'application/json','X-ADE-Token':token};
 const response=await fetch(path,{...(body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)}),cache:'no-store',redirect:'error',signal});
 const data=await response.json();
 if(!response.ok)throw Object.assign(new Error(data.error??('HTTP '+response.status)),{status:response.status});
 if(path==='/api/state')token=data.key;
 return data;
}
export const workspacePath=(id,child='')=>'/api/workspaces/'+id+(child?'/'+child:'');
export const busy=s=>['starting','running','stopping'].includes(s);
export const readonly=w=>!w||busy(w.status)||w.handedOff||w.archived;
export const labels={ready:'就绪',starting:'启动中',running:'执行中',stopping:'停止中',interrupted:'已停止',failed:'失败',review:'待审阅'};
export const label=w=>w.archived?'已归档':w.handedOff?'终端接管':labels[w.status]??w.status;
export const appendEvents=(a,b)=>[...new Map([...a,...b].map(event=>[event.seq,event])).values()].sort((x,y)=>x.seq-y.seq).slice(-500);
export function parseTasks(single,batch){
 const more=batch.split('\n').map(t=>t.trim()).filter(Boolean),titles=[...new Set(more.length?more:[single.trim()].filter(Boolean))];
 if(!titles.length||titles.length>6||titles.some(t=>t.length>100))throw Error('输入 1 至 6 个任务名，每个不超过 100 字。');
 return titles;
}
export const fileRows=diff=>(diff??'').split(/(?=^diff --git )/m).filter(Boolean);
