import {useEffect,useRef,useState} from 'react';
import {GitCompareArrows} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {api,busy,label} from './client.js';
import {EvidenceBadge,ProjectEvidenceBadge} from './evidence.jsx';
const allowed=w=>!busy(w.status)&&!w.handedOff;
const fmt=x=>x.binary?'二进制':('+'+x.added+' / −'+x.deleted);
export function CompareDialog({rows,w,open,setOpen}){
 const candidates=rows.filter(c=>c.id!==w.id&&c.repo===w.repo&&c.base===w.base);
 const available=candidates.filter(allowed);
 const [right,setRight]=useState(''),[result,setResult]=useState(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const ticket=useRef(0);
 useEffect(()=>{ticket.current++;setResult(null);setError('');setPending(false);setRight('');},[w.id,open]);
 const selected=available.find(x=>x.id===right)??available[0];
 async function submit(e){
  e.preventDefault();if(!selected||!allowed(w)||pending)return;
  const req=++ticket.current;setPending(true);setError('');setResult(null);
  try{const data=await api('/api/compare',{left:w.id,right:selected.id});if(req===ticket.current)setResult(data);}
  catch(e){if(req===ticket.current)setError(e.message);}
  finally{if(req===ticket.current)setPending(false);}
 }
 return <Dialog open={open} onOpenChange={setOpen}><DialogContent className="sm:max-w-3xl max-h-[90dvh] overflow-auto">
  <DialogHeader><DialogTitle className="flex gap-2"><GitCompareArrows size={19}/> 对照工作区</DialogTitle><DialogDescription>在同一个 Git 基线上比较已提交和未提交改动。不会合并或改写任何分支。</DialogDescription></DialogHeader>
  <form className="space-y-3" onSubmit={submit}>
   <div className="flex gap-2 flex-wrap"><Badge variant="outline">{w.title}</Badge><Badge variant="outline">基线 {w.base.slice(0,9)}</Badge></div>
   <label className="field">右侧候选<select aria-label="右侧候选" value={selected?.id??''} onChange={e=>{ticket.current++;setPending(false);setError('');setResult(null);setRight(e.target.value);}} disabled={!available.length}>
    {!available.length&&<option value="">没有同仓库、同基线的可用候选</option>}
    {candidates.map(c=><option key={c.id} value={c.id} disabled={!allowed(c)}>{c.title} · {label(c)}</option>)}
   </select></label>
   {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
   <DialogFooter><Button type="submit" disabled={!selected||!allowed(w)||pending}>{pending?'读取中…':'生成对照'}</Button></DialogFooter>
  </form>
  {result&&<section aria-label="对照结果" className="space-y-3">
   <div className="grid gap-2 sm:grid-cols-2">
    {[result.left,result.right].map((side,i)=><div key={side.id} className="rounded-lg border p-3 space-y-2 min-w-0">
     <h3 className="font-semibold break-words">{i===0?'左 · ':'右 · '}{side.title}</h3>
     <p className="text-xs text-muted-foreground break-words">{side.branch} · 快照 {side.tree.slice(0,9)}</p>
     <div className="flex gap-2 flex-wrap"><Badge variant="secondary">{side.files.length} 个文件</Badge><Badge variant="outline">+{side.added} / −{side.deleted}</Badge>{side.binary>0&&<Badge variant="outline">{side.binary} 个二进制文件</Badge>}<EvidenceBadge value={side.evidence}/><ProjectEvidenceBadge value={side.projectEvidence}/>{side.projectEvidence?.label&&<span className="text-xs text-muted-foreground break-all">{side.projectEvidence.label}</span>}</div>
     <ul className="max-h-32 overflow-auto text-xs font-mono">{side.files.slice(0,80).map(f=><li key={f.file} className="break-all">{f.file}　{fmt(f)}</li>)}</ul>
     {side.files.length>80&&<p className="text-xs text-muted-foreground">仅列前 80 个文件。</p>}
    </div>)}
   </div>
   <p className="text-sm">两边都改的文件：{result.overlap.length} 个{result.overlap.length>0&&'（不代表有冲突）'}</p>
   {result.overlap.length>0&&<p className="break-all text-xs text-muted-foreground">{result.overlap.slice(0,20).join('、')}{result.overlap.length>20?' 等':''}</p>}
   {result.identical?<p className="text-sm text-muted-foreground">两个快照的代码相同。</p>:<><h3 className="text-sm font-semibold">左 → 右的代码差异</h3><pre className="patch-preview max-h-[36vh]" tabIndex={0}>{result.diff}</pre>{result.truncated&&<p className="text-xs text-muted-foreground">差异超过预览上限，仅显示前段。</p>}</>}
  </section>}
 </DialogContent></Dialog>;
}
