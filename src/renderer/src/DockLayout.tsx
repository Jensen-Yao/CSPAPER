import { Children, Fragment, cloneElement, createContext, isValidElement, useContext, useEffect, useRef, useState, type CSSProperties, type DragEvent, type HTMLAttributes, type ReactElement, type ReactNode } from 'react'
import * as Icon from './Icon'
import './dock.css'

type Axis = 'row'|'column'
type Edge = 'left'|'right'|'top'|'bottom'
interface GroupLayout { lanes:string[][]; axis?:Axis; ratio?:number }
interface DockState {
  editing:boolean
  setEditing:(value:boolean)=>void
  groups:Record<string,GroupLayout>
  save:(id:string,layout:GroupLayout)=>void
  reset:()=>void
}
const DockContext=createContext<DockState|null>(null)
export const DockProvider=DockContext.Provider
const dragFormat='application/x-cspaper-panel'

export function useDockController(scope:string,onReset:()=>void):DockState {
  const [editing,setEditing]=useState(false)
  const [groups,setGroups]=useState<Record<string,GroupLayout>>({})
  const current=useRef(groups)
  const key=scope?scope+':layout:v1':''
  useEffect(()=>{
    let next:Record<string,GroupLayout>={}
    try {const value=JSON.parse((key&&localStorage.getItem(key))||'{}');if(value&&typeof value==='object'&&!Array.isArray(value))next=value} catch {}
    current.current=next;setGroups(next);setEditing(false)
  },[key])
  useEffect(()=>{
    if(!editing)return
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();setEditing(false)}}
    window.addEventListener('keydown',escape);return ()=>window.removeEventListener('keydown',escape)
  },[editing])
  return {editing,setEditing,groups,save:(id,layout)=>{
    const next={...current.current,[id]:layout};current.current=next;setGroups(next)
    if(key)localStorage.setItem(key,JSON.stringify(next))
  },reset:()=>{current.current={};setGroups({});if(key)localStorage.removeItem(key);onReset()}}
}

export function LayoutToggle() {
  const dock=useContext(DockContext)
  return dock?<button type="button" className={'icon-btn'+(dock.editing?' on':'')} title="调整工作区布局" aria-label="调整工作区布局" aria-pressed={dock.editing} onClick={()=>dock.setEditing(!dock.editing)}><Icon.Layout size={16}/></button>:null
}
export function LayoutToolbar() {
  const dock=useContext(DockContext)
  if(!dock?.editing)return null
  return <div className="dock-toolbar" role="region" aria-label="调整布局">
    <Icon.Layout size={16}/><strong>调整布局</strong><span>拖动面板手柄到目标边缘，或聚焦手柄后按方向键移动。</span>
    <button type="button" onClick={dock.reset}>恢复默认布局</button><button type="button" className="dock-done" onClick={()=>dock.setEditing(false)}>完成</button>
  </div>
}

interface PaneProps extends HTMLAttributes<HTMLElement> { 'data-dock-target'?:Edge; 'data-panel'?:string; 'data-lane'?:number; 'data-label'?:string; children?:ReactNode }
type Pane=ReactElement<PaneProps>
function panelsOf(children:ReactNode):Pane[] {
  return Children.toArray(children).flatMap(child=>!isValidElement<PaneProps>(child)?[]:child.type===Fragment?panelsOf(child.props.children):[child])
}
function reconcile(defaults:string[][],stored?:string[][]):string[][] {
  if(!Array.isArray(stored))return defaults
  const allowed=new Set(defaults.flat()),seen=new Set<string>()
  const lanes=defaults.map((_,index)=>(Array.isArray(stored[index])?stored[index]:[]).filter(id=>{
    if(!allowed.has(id)||seen.has(id))return false
    seen.add(id);return true
  }))
  defaults.forEach((ids,i)=>ids.forEach(id=>{if(!seen.has(id))lanes[i].push(id)}))
  return lanes
}
function nearestEdge(e:DragEvent,paired:boolean):Edge {
  const rect=e.currentTarget.getBoundingClientRect()
  const x=(e.clientX-rect.left)/Math.max(1,rect.width),y=(e.clientY-rect.top)/Math.max(1,rect.height)
  if(!paired)return y<.5?'top':'bottom'
  if(Math.min(x,1-x)<Math.min(y,1-y))return x<.5?'left':'right'
  return y<.5?'top':'bottom'
}
interface LayoutProps {group:string;className:string;children:ReactNode;lanes?:string[];wideFirst?:string;paired?:boolean;divider?:ReactElement<{edge:'left'|'right'}>|null;enabled?:boolean;style?:CSSProperties}

export function DockLayout({group,className,children,lanes:laneClasses,wideFirst,paired=false,divider,enabled=true,style}:LayoutProps) {
  const dock=useContext(DockContext)
  const elements=panelsOf(children),byId=new Map(elements.map(el=>[el.props['data-panel']!,el]))
  const defaults=(laneClasses??['']).map((_,i)=>elements.filter(el=>(el.props['data-lane']??0)===i).map(el=>el.props['data-panel']!))
  const layout=dock?.groups[group],lanes=reconcile(defaults,layout?.lanes)
  const stacked=paired&&enabled&&elements.length===2&&layout?.axis==='column'
  const ratio=Math.max(.2,Math.min(.8,Number(layout?.ratio)||.5))
  const [target,setTarget]=useState<{id:string;edge:Edge}|null>(null)
  const box=useRef<HTMLDivElement>(null)
  const input=useRef<string|null>(null)
  const [announcement,setAnnouncement]=useState('')
  const editing=!!dock?.editing&&enabled&&elements.length>1
  const save=(next:string[][],axis=layout?.axis,split=ratio)=>{
    const merged=next.map(row=>[...row])
    layout?.lanes?.forEach((old,i)=>{if(!merged[i]||!Array.isArray(old))return
      old.forEach((id,index)=>{if(!byId.has(id)&&!merged[i].includes(id))merged[i].splice(Math.min(index,merged[i].length),0,id)})
    })
    dock?.save(group,{lanes:merged,axis,ratio:split})
  }
  const move=(id:string,lane:number,to:string|undefined,after:boolean,axis?:Axis)=>{
    if(id===to||!byId.has(id)||lane<0||lane>=lanes.length)return
    const next=lanes.map(row=>row.filter(item=>item!==id)),row=next[lane]
    row.splice(to?Math.max(0,row.indexOf(to)+(after?1:0)):row.length,0,id)
    save(next,axis)
    setAnnouncement((byId.get(id)?.props['data-label']??id)+'已移动')
    requestAnimationFrame(()=>Array.from(box.current?.querySelectorAll<HTMLButtonElement>('.dock-grip')??[]).find(button=>button.dataset.grip===id)?.focus({preventScroll:true}))
  }
  const accepts=(event:DragEvent)=>editing&&!!input.current&&event.dataTransfer.types.includes(dragFormat)
  const renderPane=(id:string,lane:number)=>{
    const el=byId.get(id)!
    const label=el.props['data-label']??el.props['aria-label']??id
    const handle=editing&&<button type="button" className="dock-grip" data-grip={id} draggable aria-label={'移动'+label} title={'移动'+label+' · 方向键调整位置'} onDragStart={e=>{
      e.stopPropagation();input.current=id;e.dataTransfer.setData(dragFormat,group);e.dataTransfer.effectAllowed='move'
    }} onDragEnd={()=>{input.current=null;setTarget(null)}} onKeyDown={e=>{
      const delta=['ArrowRight','ArrowDown'].includes(e.key)?1:['ArrowLeft','ArrowUp'].includes(e.key)?-1:0
      if(!delta)return
      e.preventDefault();e.stopPropagation()
      if(lanes.length>1&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){if(lanes[lane+delta])move(id,lane+delta,undefined,false);return}
      const axis:Axis=e.key==='ArrowUp'||e.key==='ArrowDown'?'column':'row'
      const row=lanes[lane],idx=row.indexOf(id),other=row[idx+delta]
      if(other)move(id,lane,other,delta>0,paired?axis:undefined)
      else if(paired&&axis!==layout?.axis)save(lanes,axis)
    }}><span aria-hidden="true" className="dock-dots">⠿</span>{label}</button>
    const attrs=editing?{
      onDragOver:(e:DragEvent<HTMLElement>)=>{if(!accepts(e)||input.current===id)return;e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';const edge=nearestEdge(e,paired);setTarget(prev=>prev?.id===id&&prev.edge===edge?prev:{id,edge})},
      onDragLeave:(e:DragEvent<HTMLElement>)=>{if(!(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget)))setTarget(null)},
      onDrop:(e:DragEvent<HTMLElement>)=>{if(!accepts(e)||e.dataTransfer.getData(dragFormat)!==group)return;e.preventDefault();e.stopPropagation();const edge=nearestEdge(e,paired);move(input.current!,lane,id,edge==='right'||edge==='bottom',paired?(edge==='left'||edge==='right'?'row':'column'):undefined);input.current=null;setTarget(null)}
    }:{}
    return cloneElement(el,{key:id,...attrs,'data-dock-target':editing&&target?.id===id?target.edge:undefined},handle,el.props.children)
  }
  const wide=wideFirst&&lanes[0]?.[0]===wideFirst?wideFirst:null
  const setRatio=(p:number)=>save(lanes,'column',Math.max(.2,Math.min(.8,p)))
  const splitter=stacked?<div className="dock-hsplit" role="separator" aria-label="上下区域高度" aria-orientation="horizontal" aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(ratio*100)} tabIndex={0} onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId)}} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)&&box.current){const b=box.current.getBoundingClientRect();setRatio((e.clientY-b.top)/b.height)}}} onDoubleClick={()=>setRatio(.5)} onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();setRatio(ratio+(e.key==='ArrowUp'?-.05:.05))}}}/>:divider&&cloneElement(divider,{edge:lanes[0][0]===defaults[0][0]?divider.props.edge:divider.props.edge==='right'?'left':'right'})
  return <div ref={box} className={className+' dock-layout'+(editing?' dock-editing':'')+(stacked?' dock-stacked':'')} data-dock-group={group} data-dock-reversed={paired&&lanes[0][0]!==defaults[0][0]||undefined} style={{...style,'--dock-first':ratio+'fr','--dock-second':(1-ratio)+'fr'} as CSSProperties}>
    {wide&&<div className="dock-wide-pane">{renderPane(wide,0)}</div>}
    {lanes.map((ids,i)=>{
      const nodes=ids.filter(id=>id!==wide).map((id,index)=><Fragment key={id}>{paired&&index===1&&splitter}{renderPane(id,i)}</Fragment>)
      if(!laneClasses)return nodes
      return <div key={i} className={laneClasses[i]}>{nodes}{editing&&!ids.length&&<div className="dock-empty" onDragOver={e=>{if(accepts(e))e.preventDefault()}} onDrop={e=>{if(!accepts(e))return;e.preventDefault();e.stopPropagation();move(input.current!,i,undefined,false);input.current=null;setTarget(null)}}>拖到此列</div>}</div>
    })}
    {editing&&<span role="status" className="dock-live">{announcement}</span>}
  </div>
}
