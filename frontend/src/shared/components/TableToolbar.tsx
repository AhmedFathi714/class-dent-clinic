import { useState, type ReactNode } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { Button } from './ui/Button'

export function TableToolbar({ children, onClear, active = false }: { children: ReactNode; onClear: () => void; active?: boolean }) {
  const [open, setOpen] = useState(false)
  return <div className="rounded-2xl border border-black/[0.06] bg-cream-50">
    <button type="button" className="flex min-h-12 w-full items-center justify-between px-4 text-sm font-bold lg:hidden" aria-expanded={open} onClick={()=>setOpen(value=>!value)}><span className="flex items-center gap-2"><SlidersHorizontal className="size-4"/>تصفية</span>{active&&<span className="size-2 rounded-full bg-gold-500"/>}</button>
    <div className={`${open?'grid':'hidden'} min-w-0 gap-3 border-t border-black/[0.06] p-4 lg:flex lg:flex-wrap lg:items-end lg:border-0 lg:p-3`}>{children}<Button className="shrink-0" size="sm" variant="ghost" disabled={!active} icon={<X className="size-4"/>} onClick={onClear}>مسح الفلاتر</Button></div>
  </div>
}
