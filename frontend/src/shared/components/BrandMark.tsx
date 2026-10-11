import { cn } from '../lib/cn'

interface BrandMarkProps {
  compact?: boolean
  light?: boolean
}

export function BrandMark({ compact, light = true }: BrandMarkProps) {
  return (
    <div className="flex items-center gap-3" dir="ltr">
      <div className="relative grid size-10 shrink-0 place-items-center rounded-full border border-gold-400/50">
        <span className={cn('font-latin text-[13px] font-bold tracking-[-0.08em]', light ? 'text-cream-50' : 'text-ink-950')}>CD</span>
        <span className="absolute -bottom-0.5 size-1 rounded-full bg-gold-400" />
      </div>
      {!compact && (
        <div className="text-left leading-none">
          <p className={cn('font-latin text-[15px] font-bold tracking-[0.16em]', light ? 'text-white' : 'text-ink-950')}>CLASS DENT</p>
          <p className="mt-1.5 font-latin text-[8px] font-semibold tracking-[0.28em] text-gold-400">DENTAL CLINIC</p>
        </div>
      )}
    </div>
  )
}
