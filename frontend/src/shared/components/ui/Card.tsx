import type { HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-card border border-black/[0.055] bg-cream-50 shadow-soft',
        className,
      )}
      {...props}
    />
  )
}
