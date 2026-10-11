import { Eye, EyeOff, LockKeyhole } from 'lucide-react'
import { useState } from 'react'

export function PasswordInput({ label, value, onChange, autoComplete = 'new-password' }: {
  label: string
  value: string
  onChange: (value: string) => void
  autoComplete?: string
}) {
  const [visible, setVisible] = useState(false)
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-semibold text-ink-700">{label}</span>
      <span className="relative block">
        <LockKeyhole className="pointer-events-none absolute right-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-500" />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          className="focus-ring h-12 w-full rounded-xl border border-black/[0.09] bg-white pr-11 pl-12 text-sm text-ink-950 outline-none"
        />
        <button type="button" onClick={() => setVisible((current) => !current)} aria-label={visible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} className="focus-ring absolute left-3 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-ink-500 hover:bg-black/5">
          {visible ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
        </button>
      </span>
    </label>
  )
}
