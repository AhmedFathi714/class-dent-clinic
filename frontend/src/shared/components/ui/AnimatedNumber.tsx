import { useEffect, useState } from 'react'

export function AnimatedNumber({value,duration=420}:{value:number;duration?:number}){
  const[target,setTarget]=useState(0)
  useEffect(()=>{
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches){setTarget(value);return}
    const started=performance.now();let frame=0
    const tick=(now:number)=>{const progress=Math.min(1,(now-started)/duration);const eased=1-Math.pow(1-progress,3);setTarget(Math.round(value*eased));if(progress<1)frame=requestAnimationFrame(tick)}
    frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame)
  },[duration,value])
  return <span className="number-ltr">{target.toLocaleString('ar-EG')}</span>
}
