import {useState} from 'react';
import {Pin} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {Textarea} from '@/components/ui/textarea';

export const stages={todo:'待办','in-progress':'进行中',blocked:'受阻','in-review':'待审阅',completed:'已完成'};
const initial={revision:0,stage:'todo',note:'',pinned:false};
export const cardOf=workspace=>workspace?.card??initial;
export const stageOf=workspace=>stages[cardOf(workspace).stage]??stages.todo;
export function newerCard(next,previous){
 return cardOf(previous).revision>cardOf(next).revision?{...next,card:previous.card}:next;
}

export function WorkspaceCard({workspace,onSave,onReload}){
 const card=cardOf(workspace);
 const [open,setOpen]=useState(false),[draft,edit]=useState(card),[pending,busy]=useState(false),[error,report]=useState('');
 const conflict=draft.revision!==card.revision;
 const changed=card.stage!==draft.stage||card.note!==draft.note.trim()||card.pinned!==draft.pinned;
 function changeOpen(next){
  if(pending)return;
  if(next){edit(card);report('');}
  setOpen(next);
 }
 async function submit(event){
  event.preventDefault();
  if(pending||conflict||!changed)return;
  busy(true);report('');
  try{await onSave({revision:draft.revision,stage:draft.stage,note:draft.note,pinned:draft.pinned});setOpen(false);}
  catch(err){report(err.message);if(err.status===409)await onReload().catch(()=>{});}
  finally{busy(false);}
 }
 return <section className="work-card" aria-label="任务进度卡">
  <div className="work-card-head"><div><Badge variant={card.stage==='blocked'?'destructive':'secondary'}>{stageOf(workspace)}</Badge>
   {card.pinned&&<span className="work-card-pin"><Pin size={13}/>已置顶</span>}</div>
   <Button type="button" size="sm" variant="outline" onClick={()=>changeOpen(true)}>编辑进度</Button></div>
  <p className="work-card-note">{card.note||'还没有交接说明。'}</p>
  <Dialog open={open} onOpenChange={changeOpen}>
   <DialogContent>
    <DialogHeader><DialogTitle>编辑任务进度</DialogTitle><DialogDescription>任务阶段和 Pi 运行状态独立。说明只保存在当前工作台，不会自动发给 Pi。</DialogDescription></DialogHeader>
    <form className="space-y-3" onSubmit={submit}>
     <label className="field">任务阶段<select value={draft.stage} disabled={pending} onChange={event=>edit({...draft,stage:event.target.value})}>
      {Object.entries(stages).map(([value,label])=><option key={value} value={value}>{label}</option>)}
     </select></label>
     <label className="field">交接说明<Textarea rows={4} maxLength={1000} value={draft.note} disabled={pending} onChange={event=>edit({...draft,note:event.target.value})}/></label>
     <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.pinned} disabled={pending} onChange={event=>edit({...draft,pinned:event.target.checked})}/>置顶工作区</label>
     {conflict&&<div className="space-y-2" role="alert"><p className="text-sm">另一处已更新进度。可先复制你的草稿，再载入最新内容。</p>
      <Button type="button" variant="outline" size="sm" onClick={()=>{edit(card);report('');}}>载入最新进度</Button></div>}
     {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
     <DialogFooter><Button type="button" variant="outline" disabled={pending} onClick={()=>changeOpen(false)}>取消</Button>
      <Button type="submit" disabled={pending||conflict||!changed}>{pending?'保存中…':'保存进度'}</Button></DialogFooter>
    </form>
   </DialogContent>
  </Dialog>
 </section>;
}
