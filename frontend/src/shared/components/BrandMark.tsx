import { cn } from '../lib/cn'

interface BrandMarkProps {
  compact?: boolean
  light?: boolean
}

export function BrandMark({ compact, light = true }: BrandMarkProps) {
  return (
    <div className="flex items-center" dir="ltr">
      {!compact && (
        <div className="text-left leading-none">
          <p className={cn('font-latin text-[17px] font-bold tracking-[0.12em]', light ? 'text-white' : 'text-ink-950')}>Class Dent</p>
          <p className="mt-1.5 font-latin text-[9px] font-semibold tracking-[0.08em] text-gold-400">We Care of your Smile</p>
        </div>
      )}
      {compact && <span className={cn('font-latin text-sm font-bold',light?'text-white':'text-ink-950')}>Class Dent</span>}
    </div>
  )
}
