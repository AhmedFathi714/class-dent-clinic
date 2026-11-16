import { Search } from 'lucide-react'
import { forwardRef, type InputHTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  hint?: string
  error?: string
  search?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, hint, error, search, className, id, ...props }, ref) => {
    const inputId = id ?? props.name
    const helpId = inputId ? `${inputId}-help` : undefined

    return (
      <label className="block" htmlFor={inputId}>
        {label && <span className="mb-2 block text-sm font-medium text-ink-700">{label}</span>}
        <span className="relative block">
          {search && (
            <Search className="pointer-events-none absolute right-3.5 top-1/2 size-[18px] -translate-y-1/2 text-ink-500" />
          )}
          <input
            ref={ref}
            id={inputId}
            aria-invalid={error ? true : undefined}
            aria-describedby={(error || hint) ? helpId : undefined}
            className={cn(
              'focus-ring h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 text-sm text-ink-950 placeholder:text-ink-500/75 hover:border-black/20 focus:border-gold-400',
              search && 'pr-10',
              error && 'border-danger focus:border-danger',
              className,
            )}
            {...props}
          />
        </span>
        {(error || hint) && <span id={helpId} className={cn('mt-1.5 block text-xs', error ? 'font-semibold text-danger' : 'text-ink-500')}>{error || hint}</span>}
      </label>
    )
  },
)

Input.displayName = 'Input'
