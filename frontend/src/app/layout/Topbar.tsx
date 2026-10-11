import { useEffect, useRef, useState } from 'react'
import { KeyRound, Bell, ChevronDown, Menu, Search } from 'lucide-react'
import { NavLink } from 'react-router-dom'
import { ROLE_LABELS } from '../../features/auth/model/permissions'
import { BrandMark } from '../../shared/components/BrandMark'
import { useAuth } from '../../features/auth/hooks/useAuth'

interface TopbarProps {
  onMenuClick: () => void
}

export function Topbar({ onMenuClick }: TopbarProps) {
  const { currentUser } = useAuth()
  const [accountOpen, setAccountOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function closeAccountMenu(event: MouseEvent) {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setAccountOpen(false)
    }
    document.addEventListener('mousedown', closeAccountMenu)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeAccountMenu)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])
  if (!currentUser) return null
  const primaryRole = currentUser.roles[0]
  const activeBranch = currentUser.branches[0]

  return (
    <header className="sticky top-0 z-30 flex h-[72px] items-center border-b border-black/[0.06] bg-cream-100/90 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
      <div className="flex w-full items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button type="button" aria-label="فتح القائمة" onClick={onMenuClick} className="focus-ring grid size-10 place-items-center rounded-xl border border-black/[0.07] bg-cream-50 text-ink-950 lg:hidden">
            <Menu className="size-5" />
          </button>
          <div className="lg:hidden"><BrandMark light={false} compact /></div>
          <div className="hidden lg:block">
            <p className="text-xs font-medium text-ink-500">مساحة عمل {primaryRole ? ROLE_LABELS[primaryRole] : 'فريق العيادة'}</p>
            <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-ink-950">
              <span className="size-2 rounded-full bg-success" />
              <span>{activeBranch?.name ?? currentUser.clinic.name}</span>
              <ChevronDown className="size-4 text-ink-500" />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <button type="button" aria-label="البحث" className="focus-ring hidden size-10 place-items-center rounded-xl border border-black/[0.07] bg-cream-50 text-ink-700 hover:bg-white sm:grid">
            <Search className="size-[18px]" />
          </button>
          <button type="button" aria-label="الإشعارات" className="focus-ring relative grid size-10 place-items-center rounded-xl border border-black/[0.07] bg-cream-50 text-ink-700 hover:bg-white">
            <Bell className="size-[18px]" />
            <span className="absolute left-2.5 top-2.5 size-1.5 rounded-full bg-danger ring-2 ring-cream-50" />
          </button>
          <div className="mx-1 hidden h-7 w-px bg-black/[0.08] sm:block" />
          <div ref={accountMenuRef} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={accountOpen} onClick={() => setAccountOpen((open) => !open)} className="focus-ring flex items-center gap-2.5 rounded-xl px-1.5 py-1 hover:bg-black/[0.035]">
              <div className="grid size-9 place-items-center rounded-full bg-ink-950 text-sm font-semibold text-gold-400">{currentUser.initials}</div>
              <div className="hidden text-right leading-tight sm:block">
                <p className="text-sm font-semibold text-ink-950">{currentUser.name}</p>
                <p className="mt-1 text-[11px] text-ink-500">{primaryRole ? ROLE_LABELS[primaryRole] : 'فريق العيادة'}</p>
              </div>
              <ChevronDown className="hidden size-4 text-ink-500 sm:block" />
            </button>
            {accountOpen && (
              <div role="menu" className="absolute left-0 top-[calc(100%+10px)] z-50 w-64 overflow-hidden rounded-2xl border border-black/[0.08] bg-cream-50 p-2 shadow-float">
                <div className="border-b border-black/[0.06] px-3 py-2.5">
                  <p className="text-xs font-semibold text-ink-500">حسابي</p>
                  <p dir="ltr" className="mt-1 truncate text-right text-xs text-ink-700">{currentUser.email}</p>
                </div>
                <NavLink role="menuitem" to="/account/change-password" onClick={() => setAccountOpen(false)} className="focus-ring mt-2 flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold text-ink-800 hover:bg-ink-950/[0.045]">
                  <KeyRound className="size-[18px] text-gold-500" />
                  <span>الأمان وتغيير كلمة المرور</span>
                </NavLink>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}
