import { useEffect, useRef, useState, type CSSProperties } from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { Paper } from './types'
import * as Icon from './Icon'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
interface PreviewImage { src:string; left:string; top:string }
const cache = new Map<string, PreviewImage>()
const pending = new Map<string, Promise<PreviewImage>>()
const queue: Array<()=>void> = []
let running = 0

// Thumbnails of consecutive pages share one PDF.js worker and one IPC read.
const documents = new Map<string,{promise:Promise<pdfjs.PDFDocumentProxy>;readers:number}>()
async function openDocument(path:string):Promise<pdfjs.PDFDocumentProxy> {
  const data = new Uint8Array(await window.api.readPdf(path))
  const base = new URL('.', location.href)
  return pdfjs.getDocument({data,standardFontDataUrl:new URL('standard_fonts/',base).href,cMapUrl:new URL('cmaps/',base).href,cMapPacked:true}).promise
}

// The glass preview magnifies the first printed lines instead of magnifying the PDF margin.
function printedCorner(canvas:HTMLCanvasElement):Pick<PreviewImage,'top'|'left'> {
  const {width,height}=canvas
  const pixels=canvas.getContext('2d')!.getImageData(0,0,width,height).data
  let first=-1,left=width
  for(let y=0;y<height;y+=2){
    let ink=0,firstX=width
    for(let x=0;x<width;x+=2){
      const i=(y*width+x)*4
      if(pixels[i+3]>64&&Math.min(pixels[i],pixels[i+1],pixels[i+2])<175){
        if(!ink)firstX=x
        ink++
      }
    }
    if(ink>4){
      if(first<0)first=y
      left=Math.min(left,firstX)
    }
    if(first>=0&&y-first>height*.22)break
  }
  return {left:(left===width?0:Math.max(0,left-5)/width*100)+'%',top:Math.max(0,first-5)/height*100+'%'}
}

async function render(path:string,version:string,pageNumber:number):Promise<PreviewImage> {
  const entry = documents.get(version) ?? { promise:openDocument(path),readers:0 }
  documents.set(version,entry)
  entry.readers++
  try {
    const doc = await entry.promise
    const page = await doc.getPage(Math.max(1,Math.min(pageNumber,doc.numPages)))
    const viewport = page.getViewport({scale:Math.min(1,480/page.getViewport({scale:1}).width)})
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({canvasContext:canvas.getContext('2d')!,viewport}).promise
    return {src:canvas.toDataURL('image/webp', .85),...printedCorner(canvas)}
  } finally {
    if(--entry.readers===0) {
      documents.delete(version)
      const doc=await entry.promise.catch(()=>null)
      await doc?.destroy()
    }
  }
}

function thumbnail(key:string,path:string,version:string,pageNumber:number):Promise<PreviewImage> {
  const cached = cache.get(key)
  if (cached) return Promise.resolve(cached)
  const prior = pending.get(key)
  if (prior) return prior
  const request = new Promise<PreviewImage>((resolve,reject)=>{
    const start = ():void=>{
      running++
      void render(path,version,pageNumber).then(image=>{
        if (cache.size>=120) cache.delete(cache.keys().next().value!)
        cache.set(key,image)
        resolve(image)
      },reject).finally(()=>{
        pending.delete(key)
        running--
        queue.shift()?.()
      })
    }
    if(running<2) start()
    else queue.push(start)
  })
  pending.set(key,request)
  return request
}

export default function PaperThumbnail({paper,pageNumber=1}:{paper:Paper;pageNumber?:number}):JSX.Element {
  const version = [paper.path,paper.id,paper.file_size,paper.file_mtime].join('|')
  const key = version+'|'+pageNumber
  const ref = useRef<HTMLDivElement>(null)
  const [image,setImage] = useState<{key:string;value:PreviewImage}|null>(null)
  useEffect(()=>{
    if(!ref.current||cache.has(key)) return
    let active = true
    const observer = new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting)) return
      observer.disconnect()
      void thumbnail(key,paper.path,version,pageNumber).then(value=>{if(active)setImage({key,value})}).catch(()=>{})
    },{rootMargin:'120px'})
    observer.observe(ref.current)
    return ()=>{active=false;observer.disconnect()}
  },[key,version,paper.path,pageNumber])
  const preview = cache.get(key) ?? (image?.key===key?image.value:null)
  return <div className="card-thumb" ref={ref} style={preview?{'--thumb-ink-x':preview.left,'--thumb-ink-y':preview.top} as CSSProperties:undefined}>{preview?<img src={preview.src} alt=""/>:<div className="thumb-ph"><Icon.Pdf size={22}/></div>}</div>
}
