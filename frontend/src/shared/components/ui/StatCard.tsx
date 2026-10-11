import type { LucideIcon } from 'lucide-react'
import { ArrowDownLeft, ArrowUpLeft } from 'lucide-react'
import { Card } from './Card'
import { cn } from '../../lib/cn'

interface StatCardProps {
  label: string
  value: string
  icon: LucideIcon
  note: string
  trend?: 'up' | 'down' | 'neutral'
  featured?: boolean
}

export function StatCard({ label, value, icon: Icon, note, trend = 'neutral', featured }: StatCardProps) {
  const TrendIcon = trend === 'down' ? ArrowDownLeft : ArrowUpLeft

  return (
    <Card className={cn('relative overflow-hidden p-5 sm:p-6', featured && 'border-ink-950 bg-ink-950 text-white')}>
      {featured && <span className="absolute -left-8 -top-14 size-36 rounded-full bg-gold-400/10 blur-2xl" />}
      <div className="relative flex items-start justify-between gap-4">
        <div>
          <p className={cn('text-sm font-medium text-ink-500', featured && 'text-white/55')}>{label}</p>
          <p className="number-ltr mt-3 text-2xl font-bold tracking-tight sm:text-[30px]">{value}</p>
        </div>
        <span className={cn('grid size-11 shrink-0 place-items-center rounded-xl bg-gold-400/12 text-gold-500', featured && 'bg-gold-400/15 text-gold-400')}>
          <Icon className="size-5" />
        </span>
      </div>
      <div className={cn('relative mt-5 flex items-center gap-1.5 text-xs text-ink-500', featured && 'text-white/50')}>
        {trend !== 'neutral' && <TrendIcon className={cn('size-3.5', trend === 'up' ? 'text-success' : 'text-danger')} />}
        <span>{note}</span>
      </div>
    </Card>
  )
}
