import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import * as Icon from './Icon'
import type { Paper } from './types'
import { statusMeta } from './LibraryPane'
import PaperThumbnail from './PaperThumbnail'
import './reading-carousel.css'

interface Props {
  papers: Paper[]
  storageKey: string
  onOpen: (paper:Paper)=>void
  relativeTime: (value?:string|null)=>string
  sampleCovers?: Record<number,string>
}

type Direction = 'previous' | 'next'

interface Gesture {
  pointerId: number
  x: number
  y: number
  startTime: number
  offset: number | null
}

const resumePage=(paper:Paper):number=>Math.max(1,Math.min(paper.n_pages||Infinity,paper.last_page??1))
const loop = (position:number,count:number):number => (position % count + count) % count
const motionPreference = '(prefers-reduced-motion: reduce)'
const cards = (deck: HTMLDivElement | null): HTMLElement[] =>
  deck ? Array.from(deck.querySelectorAll<HTMLElement>(':scope > [data-paper-id]')) : []

function storedSelection(key: string): number | null {
  try {
    const id = Number(sessionStorage.getItem(key))
    return Number.isSafeInteger(id) && id !== 0 ? id : null
  } catch { return null }
}

export default function ReadingCarousel({papers,storageKey,onOpen,relativeTime,sampleCovers}:Props):JSX.Element {
  const items = papers.slice(0, 4)
  const count = items.length
  const canNavigate = count > 1
  const [selected,setSelected] = useState(() => ({ key: storageKey, id: storedSelection(storageKey) }))
  const [direction,setDirection] = useState<Direction>()
  const [dragX,setDragX] = useState<number | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const ignoreClick = useRef(false)
  const reel = useRef<HTMLDivElement>(null)
  const deck = useRef<HTMLDivElement>(null)
  const outgoing = useRef<{ target:number; boxes:Map<number,DOMRect>; entrance?:DOMRect } | null>(null)
  const animations = useRef<Animation[]>([])
  const rail=useRef<HTMLOListElement>(null)
  const currentId = selected.key === storageKey ? selected.id : storedSelection(storageKey)
  const position=Math.max(0,items.findIndex(paper=>paper.id===currentId))
  const paper=items[position]
  const page=paper?resumePage(paper):1
  const total=paper?.n_pages??0
  const furthest=Math.max(0,Math.min(total,paper?.furthest_page??paper?.last_page??0))
  const recent=relativeTime(paper?.opened_at)

  const choose=(index:number,travel?:Direction):void=>{
    if (!count) return
    const destination = loop(index, count)
    const next = items[destination]
    if (destination !== position) {
      const forward = loop(destination - position, count)
      const chosenDirection = travel ?? (forward <= count / 2 ? 'next' : 'previous')
      if (!window.matchMedia(motionPreference).matches) {
        const from = cards(deck.current)
        outgoing.current = {
          target: next.id,
          boxes: new Map(from.map(element => [Number(element.dataset.paperId), element.getBoundingClientRect()])),
          entrance: from.find(element => element.dataset.side === chosenDirection)?.getBoundingClientRect()
        }
      }
      setDirection(chosenDirection)
    }
    setSelected({ key: storageKey, id: next.id })
    try {sessionStorage.setItem(storageKey,String(next.id))}catch{ /* In-memory selection still works. */ }
  }
  const move=(travel:Direction):void=>choose(position + (travel === 'next' ? 1 : -1), travel)

  // Anchor every matched paper to its previous visual position, even when it switches roles.
  // Individual transform properties leave the card's resting perspective in the stylesheet.
  useLayoutEffect(() => {
    const previous = outgoing.current
    if (!previous || previous.target !== paper?.id) return
    outgoing.current = null
    for (const animation of animations.current) animation.cancel()
    animations.current = []
    if (window.matchMedia(motionPreference).matches) return
    for (const element of cards(deck.current)) {
      const id = Number(element.dataset.paperId)
      const start = previous.boxes.get(id) ?? (id === previous.target ? previous.entrance : undefined)
      const end = element.getBoundingClientRect()
      if (!start?.width || !start.height || !end.width || !end.height) continue
      const x = start.left - end.left + (start.width - end.width) / 2
      const y = start.top - end.top + (start.height - end.height) / 2
      const scaleX = start.width / end.width
      const scaleY = start.height / end.height
      if (Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(scaleX - 1) < .02 && Math.abs(scaleY - 1) < .02) continue
      animations.current.push(element.animate([
        { translate: `${x}px ${y}px`, scale: `${scaleX} ${scaleY}` },
        { translate: '0px 0px', scale: '1 1' }
      ], { duration: 365, easing: 'cubic-bezier(.24,.76,.24,1)' }))
    }
  }, [paper?.id])

  useEffect(() => {
    const media = window.matchMedia(motionPreference)
    const cancel = ():void => {
      outgoing.current = null
      for (const animation of animations.current) animation.cancel()
      animations.current = []
    }
    const preferenceChanged = ():void => { if (media.matches) cancel() }
    media.addEventListener('change', preferenceChanged)
    return () => { media.removeEventListener('change', preferenceChanged); cancel() }
  }, [])

  const startGesture = (event: PointerEvent<HTMLDivElement>): void => {
    if (!canNavigate || !event.isPrimary || event.button !== 0) return
    ignoreClick.current = false
    gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startTime: event.timeStamp, offset: null }
  }

  const trackGesture = (event: PointerEvent<HTMLDivElement>): void => {
    const current = gesture.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.x
    const dy = event.clientY - current.y
    if (current.offset === null) {
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null
        return
      }
      if (Math.abs(dx) < 8) return
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId)
      ignoreClick.current = true
    }
    current.offset = dx
    const limit = event.currentTarget.clientWidth * .36
    setDragX(Math.max(-limit, Math.min(limit, dx)))
  }

  const finishGesture = (event: PointerEvent<HTMLDivElement>, cancelled = false): void => {
    const current = gesture.current
    if (!current || current.pointerId !== event.pointerId) return
    gesture.current = null
    if (current.offset === null) return
    setDragX(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (cancelled) return
    const distance = event.clientX - current.x
    const threshold = Math.min(94, Math.max(38, event.currentTarget.clientWidth * .18))
    const quickSwipe = Math.abs(distance) >= 34 && event.timeStamp - current.startTime < 180
    if (Math.abs(distance) >= threshold || quickSwipe) move(distance < 0 ? 'next' : 'previous')
  }

  useEffect(()=>{
    const strip=rail.current
    const active=strip?.querySelector<HTMLButtonElement>('[aria-current=true]')
    if(!strip||!active||strip.clientWidth===0)return
    const area=strip.getBoundingClientRect(),item=active.getBoundingClientRect()
    if(item.left<area.left)strip.scrollLeft+=item.left-area.left
    else if(item.right>area.right)strip.scrollLeft+=item.right-area.right
  },[position,paper?.id])

  if(!paper)return <></>

  const sample = Boolean(sampleCovers?.[paper.id])
  const source = [sample ? '内置示例' : '', paper.venue, paper.year].filter(Boolean).join(' · ') || paper.category || 'PDF 文献'
  const buttonText = sample ? '试读示例' : paper.opened_at ? '继续阅读' : '开始阅读'
  const openLabel = sample ? `试读示例《${paper.title}》` : `${paper.opened_at?'续读':'开始阅读'}《${paper.title}》第 ${page} 页`
  const readingPosition = (item:Paper):string => sampleCovers?.[item.id] ? `PDF 共 ${item.n_pages} 页` : `第 ${resumePage(item)} 页`
  const thumbnail = (item:Paper,pageNumber=1):JSX.Element => {
    const cover = sampleCovers?.[item.id]
    return cover ? <div className="card-thumb"><img src={cover} alt="" draggable={false}/></div> : <PaperThumbnail paper={item} pageNumber={pageNumber}/>
  }
  const sideCard = (side: Direction): JSX.Element | null => {
    if (!canNavigate || (count === 2 && side === 'previous')) return null
    const neighbor = items[loop(position + (side === 'previous' ? -1 : 1), count)]
    const label = side === 'previous' ? '预览上一份文献' : '预览下一份文献'
    return <button type="button" className="reading-side-card" data-paper-id={neighbor.id} data-side={side} key={neighbor.id}
      aria-label={`${label}《${neighbor.title}》，${readingPosition(neighbor)}`} title={neighbor.title}
      onClick={() => { move(side); reel.current?.focus({ preventScroll: true }) }}>
      <span className="reading-side-cover" aria-hidden="true">{thumbnail(neighbor,resumePage(neighbor))}</span>
      <span className="reading-side-copy"><strong dir="auto">{neighbor.title}</strong><small>{readingPosition(neighbor)}</small></span>
    </button>
  }

  return <div ref={reel} className="reading-reel" role="region" aria-roledescription={canNavigate ? '手动轮播' : undefined}
    aria-label={sample ? "内置示例文献" : "最近阅读文献"} tabIndex={canNavigate ? 0 : undefined} data-count={count} data-dragging={dragX !== null} data-direction={direction??'next'}
    style={{ '--reel-drag-x': `${dragX ?? 0}px` } as CSSProperties}
    onKeyDown={event=>{
      if (!canNavigate || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      switch (event.key) {
        case 'ArrowLeft': move('previous'); break
        case 'ArrowRight': move('next'); break
        case 'Home': choose(0); break
        case 'End': choose(count-1); break
        default: return
      }
      event.preventDefault()
      event.currentTarget.focus({preventScroll:true})
    }}>
    <div ref={deck} className="reading-deck" style={{ touchAction: canNavigate ? 'pan-y pinch-zoom' : undefined }}
      onPointerDown={startGesture} onPointerMove={trackGesture} onPointerUp={finishGesture}
      onPointerCancel={event => finishGesture(event, true)} onLostPointerCapture={event => finishGesture(event, true)}
      onPointerLeave={event => { if (gesture.current?.pointerId === event.pointerId && gesture.current.offset === null) gesture.current = null }}
      onDragStart={event => event.preventDefault()}
      onClickCapture={event => {
        if (!ignoreClick.current || event.detail === 0) return
        event.preventDefault()
        event.stopPropagation()
        ignoreClick.current = false
      }}>
      {sideCard('previous')}
      <article className="reading-sheet" data-paper-id={paper.id} key={paper.id} aria-roledescription="当前阅读项" aria-label={paper.title}>
        <div className="reading-sheet-copy">
          <div className="reading-sheet-heading">
            <span className="reading-sheet-source"><i aria-hidden="true"/>{source}</span>
            <h3 dir="auto" title={paper.title}>{paper.title}</h3>
            {paper.authors&&<p className="reading-sheet-authors" dir="auto" title={paper.authors}>{paper.authors}</p>}
          </div>
          <div className="reading-sheet-progress">
            <div><strong>{sample ? readingPosition(paper) : `第 ${page} 页${total>0?` / ${total} 页`:''}`}</strong>
              {!sample&&<span>{recent?`上次阅读 · ${recent}`:statusMeta(paper.status).label}</span>}</div>
            {!sample&&total>0&&<progress max={total} value={furthest} aria-label="最远阅读进度"/>}
          </div>
          <button type="button" className="rh-primary reading-sheet-open" aria-label={openLabel}
            onClick={()=>{choose(position);onOpen(paper)}}><Icon.Book size={16}/>{buttonText}<Icon.ChevronR size={14}/></button>
        </div>
        <figure className="reading-sheet-preview" aria-hidden="true">{thumbnail(paper,page)}
          <figcaption><Icon.Doc size={11}/>原文局部 <span>p. {page}</span></figcaption>
        </figure>
      </article>
      {sideCard('next')}
    </div>
    {canNavigate&&<div className="reading-reel-navigation">
      <div className="reading-reel-controls">
        <button type="button" aria-label="上一份文献" onClick={()=>move('previous')}><Icon.ChevronL size={14}/></button>
        <span className="reading-reel-index" aria-live="polite">{position+1} / {count}</span>
        <button type="button" aria-label="下一份文献" onClick={()=>move('next')}><Icon.ChevronR size={14}/></button>
      </div>
      <ol className="reading-reel-strip" aria-label="最近阅读列表" ref={rail}>
        {items.map((item,index)=><li key={item.id}><button type="button" title={item.title} aria-current={index===position}
          aria-label={`切换到《${item.title}》`} onClick={()=>choose(index)}>
          <strong dir="auto">{item.title}</strong><small>{readingPosition(item)}</small>
        </button></li>)}
      </ol>
    </div>}
  </div>
}
