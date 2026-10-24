import { LogOut, X } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router-dom'
import { ROLE_LABELS } from '../../features/auth/model/permissions'
import { useAuth } from '../../features/auth/hooks/useAuth'
import { BrandMark } from '../../shared/components/BrandMark'
import { cn } from '../../shared/lib/cn'
import { confirmAction, showActionError } from '../../shared/lib/confirmAction'
import { hasUnsavedChanges } from '../../shared/hooks/useUnsavedChanges'
import { NAVIGATION_ITEMS, type NavigationItem } from './navigation'

interface SidebarProps {
  open: boolean
  onClose: () => void
}

function NavigationLink({ item, onClick }: { item: NavigationItem; onClick: () => void }) {
  const Icon = item.icon

  return (
    <NavLink
      to={item.path}
      end={item.path === '/' || item.path === '/call-center' || item.path === '/inventory'}
      onClick={onClick}
      className={({ isActive }) => cn(
        'focus-ring relative flex min-h-11 w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium transition',
        isActive
          ? 'bg-cream-100 text-ink-950 shadow-sm'
          : 'text-white/60 hover:bg-white/[0.055] hover:text-white',
      )}
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute -right-[18px] h-6 w-[3px] rounded-l-full bg-gold-400" />}
          <Icon className={cn('size-[19px]', isActive ? 'text-gold-500' : 'text-white/45')} strokeWidth={1.8} />
          <span>{item.label}</span>
        </>
      )}
    </NavLink>
  )
}

export function Sidebar({ open, onClose }: SidebarProps) {
  const { currentUser, canAny, logout } = useAuth()
  const navigate = useNavigate()
  if (!currentUser) return null
  const primaryRole = currentUser.roles[0]
  const visibleItems = NAVIGATION_ITEMS.filter((item) => canAny(item.permissions)
    && (!item.roles || item.roles.some((role) => currentUser.roles.includes(role)))
    && (!item.allPermissions || item.allPermissions.every((permission) => currentUser.permissions.includes(permission))))
  const workspaceItems = visibleItems.filter((item) => item.section === 'workspace')
  const managementItems = visibleItems.filter((item) => item.section === 'management')

  async function handleLogout() {
    const hasDirtyForm = hasUnsavedChanges()
    const confirmed = await confirmAction({
      title: hasDirtyForm ? 'لديك تغييرات غير محفوظة' : 'تسجيل الخروج؟',
      description: hasDirtyForm
        ? 'إذا سجلت الخروج الآن، ستفقد التغييرات التي لم يتم حفظها.'
        : 'سيتم تسجيل خروجك من النظام على هذا الجهاز. سيستمر يوم العمل والبيانات الحالية دون تغيير.',
      confirmLabel: hasDirtyForm ? 'تسجيل الخروج بدون حفظ' : 'تسجيل الخروج',
      cancelLabel: hasDirtyForm ? 'متابعة العمل' : 'إلغاء',
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch {
      await showActionError('تعذر إلغاء الجلسة من الخادم. ما زلت مسجلًا للدخول، حاول مرة أخرى.')
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label="إغلاق القائمة"
        onClick={onClose}
        className={cn(
          'fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px] transition-opacity lg:hidden',
          open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
      <aside
        className={cn(
          'fixed inset-y-0 right-0 z-50 flex w-[272px] flex-col overflow-hidden bg-ink-950 text-white shadow-float transition-transform duration-300 lg:translate-x-0 lg:shadow-none',
          open ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        <div className="absolute inset-x-0 top-0 h-52 bg-[radial-gradient(circle_at_75%_0%,rgba(201,164,92,0.14),transparent_60%)]" />
        <div className="relative flex h-[92px] items-center justify-between border-b border-white/[0.07] px-6">
          <BrandMark />
          <button type="button" aria-label="إغلاق القائمة" onClick={onClose} className="focus-ring grid size-9 place-items-center rounded-lg text-white/55 hover:bg-white/10 lg:hidden">
            <X className="size-5" />
          </button>
        </div>

        <nav className="scrollbar-subtle relative flex-1 overflow-y-auto px-4 py-6" aria-label="التنقل الرئيسي">
          <p className="mb-3 px-3 text-[10px] font-semibold tracking-[0.12em] text-white/30">مساحة العمل</p>
          <div className="space-y-1.5">
            {workspaceItems.map((item) => <NavigationLink key={item.path} item={item} onClick={onClose} />)}
          </div>

          {managementItems.length > 0 && (
            <>
              <div className="my-5 border-t border-white/[0.07]" />
              <p className="mb-3 px-3 text-[10px] font-semibold tracking-[0.12em] text-white/30">إدارة النظام</p>
              <div className="space-y-1.5">
                {managementItems.map((item) => <NavigationLink key={item.path} item={item} onClick={onClose} />)}
              </div>
            </>
          )}
        </nav>

        <div className="relative border-t border-white/[0.07] p-4">
          <div className="flex items-center gap-3 rounded-xl bg-white/[0.045] p-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-full bg-gold-400 font-semibold text-ink-950">{currentUser.initials}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{currentUser.name}</p>
              <p className="mt-0.5 truncate text-xs text-white/40">{primaryRole ? ROLE_LABELS[primaryRole] : 'فريق العيادة'}</p>
            </div>
            <button type="button" aria-label="تسجيل الخروج" onClick={() => void handleLogout()} className="focus-ring grid size-9 place-items-center rounded-lg text-white/35 hover:bg-white/10 hover:text-white">
              <LogOut className="size-[18px]" />
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
