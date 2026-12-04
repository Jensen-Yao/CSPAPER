import { useEffect, useRef, useState, type CSSProperties } from 'react'
import './star-chart.css'

export interface StarPoint {
  id: string
  title: string
  detail?: string
  x: number
  y: number
  weight?: number
  center?: boolean
}

export interface StarLink { from: string; to: string; kind: 'direct' | 'related' }
interface Camera { x: number; y: number; scale: number }
interface Props {
  points: StarPoint[]
  links?: StarLink[]
  selected?: string | null
  label: string
  onSelect: (id: string) => void
  className?: string
}

const origin: Camera = { x: 0, y: 0, scale: 1 }
const emptyLinks: StarLink[] = []

/** A drawing layer and real HTML node buttons share the same coordinates and camera. */
export default function StarChart({points,links=emptyLinks,selected,label,onSelect,className=''}:Props):JSX.Element {
  const stage=useRef<HTMLDivElement>(null)
  const canvas=useRef<HTMLCanvasElement>(null)
  const drag=useRef<{pointer:number;startX:number;startY:number;camera:Camera}|null>(null)
  const cameraRef=useRef<Camera>(origin)
  const [camera,setCamera]=useState(origin)
  const [size,setSize]=useState({width:0,height:0})

  const move=(next:Camera):void=>{
    const bound=(value:number,span:number)=>Math.max(-span*next.scale,Math.min(span,value))
    const width=stage.current?.clientWidth??0,height=stage.current?.clientHeight??0
    const bounded={...next,x:bound(next.x,width),y:bound(next.y,height)}
    cameraRef.current=bounded;setCamera(bounded)
  }
  const zoom=(factor:number,x?:number,y?:number):void=>{
    const previous=cameraRef.current
    const scale=Math.min(2.8,Math.max(.65,Math.round(previous.scale*factor*100)/100))
    const ratio=scale/previous.scale
    const cx=x??(stage.current?.clientWidth??0)/2,cy=y??(stage.current?.clientHeight??0)/2
    move({scale,x:cx-(cx-previous.x)*ratio,y:cy-(cy-previous.y)*ratio})
  }
  const focusPoint=():void=>{
    const point=points.find(item=>item.id===selected)??points.find(item=>item.center)??points[0]
    if(!point||!stage.current)return
    const scale=cameraRef.current.scale
    move({scale,x:stage.current.clientWidth*(.5-point.x*scale),y:stage.current.clientHeight*(.44-point.y*scale)})
  }

  useEffect(()=>{
    const host=stage.current
    if(!host)return
    const observer=new ResizeObserver(()=>setSize({width:host.clientWidth,height:host.clientHeight}))
    observer.observe(host)
    const wheel=(event:WheelEvent):void=>{
      if((event.target as HTMLElement).closest('[data-star-controls]'))return
      event.preventDefault()
      const {left,top}=host.getBoundingClientRect()
      zoom(event.deltaY<0?1.12:1/1.12,event.clientX-left,event.clientY-top)
    }
    host.addEventListener('wheel',wheel,{passive:false})
    return ()=>{observer.disconnect();host.removeEventListener('wheel',wheel)}
    // Camera and dimensions are read from refs inside the native wheel listener.
  },[])

  useEffect(()=>{
    const target=canvas.current,context=target?.getContext('2d')
    if(!target||!context||!size.width||!size.height)return
    const {width,height}=size,dpr=window.devicePixelRatio||1
    const nodes=new Map(points.map(point=>[point.id,point]))
    target.width=Math.round(width*dpr);target.height=Math.round(height*dpr)
    const paint=():void=>{
      context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,width,height)
      const style=getComputedStyle(target)
      for(const link of links){
        const from=nodes.get(link.from),to=nodes.get(link.to)
        if(!from||!to)continue
        const sx=from.x*width,sy=from.y*height,tx=to.x*width,ty=to.y*height
        const distance=Math.hypot(tx-sx,ty-sy)
        if(distance<24)continue
        const ux=(tx-sx)/distance,uy=(ty-sy)/distance
        const ax=tx-ux*(to.center?16:10),ay=ty-uy*(to.center?16:10)
        context.strokeStyle=style.getPropertyValue(selected&&(from.id===selected||to.id===selected)?'--star-edge-active':'--star-edge').trim()
        context.lineWidth=selected&&(from.id===selected||to.id===selected)?1.8:1
        context.setLineDash(link.kind==='related'?[4,5]:[])
        context.beginPath();context.moveTo(sx,sy);context.lineTo(ax,ay);context.stroke()
        if(link.kind==='direct'){
          context.setLineDash([]);context.beginPath()
          context.moveTo(ax-ux*8-uy*3.5,ay-uy*8+ux*3.5);context.lineTo(ax,ay)
          context.lineTo(ax-ux*8+uy*3.5,ay-uy*8-ux*3.5);context.stroke()
        }
      }
    }
    paint()
    const observer=new MutationObserver(paint)
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
    return ()=>observer.disconnect()
  },[links,points,selected,size])

  return <div className={`star-chart ${className}`} role="region" aria-label={label} tabIndex={0} ref={stage}
    aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight + - Home"
    onKeyDown={event=>{
      if(event.target!==event.currentTarget)return
      const previous=cameraRef.current
      switch(event.key){
        case 'ArrowUp': move({...previous,y:previous.y+44});break
        case 'ArrowDown': move({...previous,y:previous.y-44});break
        case 'ArrowLeft': move({...previous,x:previous.x+44});break
        case 'ArrowRight': move({...previous,x:previous.x-44});break
        case '+': case '=': zoom(1.2);break
        case '-': zoom(1/1.2);break
        case 'Home': move(origin);break
        default: return
      }
      event.preventDefault()
    }}
    onPointerDown={event=>{
      if(event.button!==0||(event.target as HTMLElement).closest('button,[data-star-controls]'))return
      drag.current={pointer:event.pointerId,startX:event.clientX,startY:event.clientY,camera:cameraRef.current}
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event=>{
      const active=drag.current
      if(!active||active.pointer!==event.pointerId)return
      move({ ...active.camera,x:active.camera.x+event.clientX-active.startX,y:active.camera.y+event.clientY-active.startY })
    }}
    onPointerUp={()=>{drag.current=null}} onPointerCancel={()=>{drag.current=null}} onLostPointerCapture={()=>{drag.current=null}}>
    <div className="star-layer" style={{transform:`translate(${camera.x}px,${camera.y}px) scale(${camera.scale})`}}>
      <canvas ref={canvas} className="star-routes" aria-hidden="true"/>
      {points.map(point=><button key={point.id} type="button" className={`star-point ${point.center?'is-center':''}`}
        aria-pressed={point.id===selected} title={point.title} onClick={()=>onSelect(point.id)}
        style={{left:`${100*point.x}%`,top:`${100*point.y}%`,'--star-size':`${point.center?17:Math.min(15,9+Math.sqrt(point.weight??0))}px`} as CSSProperties}>
        <span className="star-dot" aria-hidden="true"/><span className="star-point-text"><strong>{point.title}</strong>
          {point.detail&&<small>{point.detail}</small>}</span>
      </button>)}
    </div>
    <div className="star-controls" data-star-controls>
      <button type="button" title="缩小" aria-label="缩小星图" disabled={camera.scale<=.65} onClick={()=>zoom(1/1.2)}>−</button>
      <output className="kv-zoom-value" aria-label="图谱缩放">{Math.round(camera.scale*100)}%</output>
      <button type="button" title="放大" aria-label="放大星图" disabled={camera.scale>=2.8} onClick={()=>zoom(1.2)}>+</button>
      <button type="button" onClick={focusPoint}>聚焦</button>
      <button type="button" onClick={()=>move(origin)}>复位</button>
    </div>
  </div>
}
