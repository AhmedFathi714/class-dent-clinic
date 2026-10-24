import { useEffect, useState } from 'react'

const calculateElapsed = (startedAt:string|null|undefined) => startedAt ? Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60_000)) : null

export function useElapsedMinutes(startedAt: string | null | undefined, running = true) {
  const [minutes, setMinutes] = useState<number | null>(()=>calculateElapsed(startedAt))
  useEffect(() => {
    setMinutes(calculateElapsed(startedAt))
    if (!startedAt || !running) return
    const timer = window.setInterval(() => setMinutes(calculateElapsed(startedAt)), 30_000)
    return () => window.clearInterval(timer)
  }, [startedAt, running])
  return minutes
}

export function elapsedLabel(minutes: number | null) {
  if (minutes === null) return 'المدة غير متاحة'
  return minutes < 60 ? `${minutes} دقيقة` : `${Math.floor(minutes / 60)} س ${minutes % 60} د`
}
