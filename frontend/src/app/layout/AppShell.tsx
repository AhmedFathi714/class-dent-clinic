import { useState } from 'react'
import { CalendarDays, CalendarRange, Headphones, PhoneCall, type LucideIcon } from 'lucide-react'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../../features/auth/hooks/useAuth'
import { cn } from '../../shared/lib/cn'
import { EnvironmentBanner } from '../../shared/components/EnvironmentBanner'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'

const callCenterMobileNavigation: Array<{ path: string; label: string; icon: LucideIcon }> = [
  { path: '/call-center', label: 'شغل اليوم', icon: Headphones },
  { path: '/call-center/appointments', label: 'الحجوزات', icon: CalendarDays },
  { path: '/call-center/followups', label: 'المتابعات', icon: PhoneCall },
  { path: '/call-center/schedule', label: 'الجدول', icon: CalendarRange },
]

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const { currentUser } = useAuth()
  const callCenter = currentUser?.roles.includes('CALL_CENTER')

  return (
    <div className="min-h-screen bg-transparent">
      <EnvironmentBanner />
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="min-h-screen min-w-0 lg:mr-[272px]">
        <Topbar onMenuClick={() => setSidebarOpen(true)} />
        <main className={cn('min-w-0 overflow-x-hidden',callCenter ? 'pb-20 lg:pb-0' : '')}><Outlet /></main>
      </div>
      {callCenter && <nav aria-label="تنقل الكول سنتر على الموبايل" className="fixed inset-x-0 bottom-0 z-40 grid h-[68px] grid-cols-4 border-t border-black/10 bg-cream-50/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        {callCenterMobileNavigation.map(({path,label,icon:Icon}) => <NavLink key={path} to={path} end={path === '/call-center'} className={({isActive})=>cn('flex min-h-11 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-bold',isActive?'text-gold-600':'text-ink-500')}><Icon className="size-5"/><span>{label}</span></NavLink>)}
      </nav>}
    </div>
  )
}
