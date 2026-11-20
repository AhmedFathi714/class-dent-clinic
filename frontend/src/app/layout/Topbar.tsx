import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, KeyRound, Bell, ChevronDown, Menu } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router-dom'
import { ROLE_LABELS } from '../../features/auth/model/permissions'
import { BrandMark } from '../../shared/components/BrandMark'
import { useAuth } from '../../features/auth/hooks/useAuth'
import { notificationApi } from '../../features/notifications/api/notificationApi'
import { notificationDestination } from '../../features/notifications/model/notificationDestination'
import { personalizedGreeting } from '../../features/auth/model/greeting'

interface TopbarProps {
  onMenuClick: () => void
}

export function Topbar({ onMenuClick }: TopbarProps) {
  const { activeWorkspace, workspaces, selectWorkspace, currentUser, accessToken, can } = useAuth()
  const navigate = useNavigate()
  const [accountOpen, setAccountOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const queryClient = useQueryClient()
  const notifications = useQuery({ queryKey:['notifications'], queryFn:()=>notificationApi.list(accessToken!), enabled:Boolean(accessToken&&can('notifications.view')), refetchInterval:60_000 })
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const notificationsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function closeAccountMenu(event: MouseEvent) {
      if (!accountMenuRef.current?.contains(event.target as Node)) setAccountOpen(false)
      if (!notificationsRef.current?.contains(event.target as Node)) setNotificationsOpen(false)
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
  const activeBranch = currentUser.branches[0]
  const unreadCount = notifications.data?.filter((item) => !item.readAt).length ?? 0
  const greeting = personalizedGreeting(currentUser.name, activeWorkspace?.label ?? 'فريق العيادة')

  return (
    <header className="sticky top-0 z-30 flex h-[72px] items-center border-b border-black/[0.06] bg-cream-100/90 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
      <div className="flex w-full items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button type="button" aria-label="فتح القائمة" onClick={onMenuClick} className="focus-ring grid size-10 place-items-center rounded-xl border border-black/[0.07] bg-cream-50 text-ink-950 lg:hidden">
            <Menu className="size-5" />
          </button>
          <div className="lg:hidden"><BrandMark light={false} compact /></div>
          <div className="hidden lg:block">
            <p className="max-w-[38rem] truncate text-xs font-medium text-ink-500">{greeting.headline} · {greeting.workspace}</p>
            <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-ink-950">
              <span className="size-2 rounded-full bg-success" />
              <span>{activeBranch?.name ?? currentUser.clinic.name}</span>
              <ChevronDown className="size-4 text-ink-500" />
            </div>
          </div>
          {workspaces.length > 1 && <label className="relative">
            <span className="sr-only">اختيار مساحة العمل</span>
            <select
              aria-label="اختيار مساحة العمل"
              className="focus-ring h-10 max-w-40 rounded-xl border border-black/[0.07] bg-cream-50 px-3 text-sm font-bold text-ink-950 sm:max-w-52"
              value={activeWorkspace?.id ?? ''}
              onChange={(event) => {
                const workspace = workspaces.find((candidate) => candidate.id === event.target.value)
                if (!workspace) return
                selectWorkspace(workspace.id)
                navigate(workspace.path)
              }}
            >
              {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.label}</option>)}
            </select>
          </label>}
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <div ref={notificationsRef} className="relative">
          <button type="button" aria-label="الإشعارات" aria-expanded={notificationsOpen} onClick={()=>setNotificationsOpen(open=>!open)} className="focus-ring relative grid size-10 place-items-center rounded-xl border border-black/[0.07] bg-cream-50 text-ink-700 hover:bg-white">
            <Bell className="size-[18px]" />
            {unreadCount>0&&<span className="number-ltr absolute -left-1 -top-1 grid min-h-5 min-w-5 place-items-center rounded-full bg-danger px-1 text-center text-[10px] font-bold text-white ring-2 ring-cream-100">{unreadCount>9?'9+':unreadCount}</span>}
          </button>
          {notificationsOpen&&<div className="absolute left-0 top-12 z-50 max-h-[min(28rem,calc(100dvh-5.5rem))] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-black/[0.08] bg-cream-50 p-2 shadow-float"><div className="flex items-center justify-between gap-3 px-3 py-2"><p className="text-sm font-bold">الإشعارات</p>{notifications.data?.some(item=>!item.readAt)&&<button type="button" className="text-xs font-bold text-gold-600" onClick={async()=>{if(accessToken){await notificationApi.markAllRead(accessToken);await queryClient.invalidateQueries({queryKey:['notifications']})}}}>تحديد الكل كمقروء</button>}</div>{notifications.isLoading?<p className="p-4 text-xs text-ink-500">جاري التحميل…</p>:notifications.isError?<div className="p-4 text-center"><p className="text-xs font-bold text-danger">تعذر تحميل الإشعارات.</p><button type="button" className="mt-2 text-xs font-bold text-gold-600" onClick={()=>void notifications.refetch()}>إعادة المحاولة</button></div>:notifications.data?.length?notifications.data.map(item=>{const destination=notificationDestination(item.id,can);return <button key={item.id} type="button" onClick={async()=>{if(!item.readAt&&accessToken){await notificationApi.markRead(accessToken,item.id,item.signature);await queryClient.invalidateQueries({queryKey:['notifications']})}if(destination){setNotificationsOpen(false);navigate(destination)}}} className={`block w-full rounded-xl p-3 text-right hover:bg-black/[0.035] ${item.readAt?'opacity-70':''}`}><span className="text-xs font-bold text-gold-500">{item.type==='SYSTEM_NOTIFICATION'?'تنبيه نظام':'إعلان الإدارة'}</span><p className="mt-1 text-sm font-bold">{item.title}</p><p className="mt-1 text-xs leading-5 text-ink-500">{item.body}</p><span className="mt-2 flex items-center justify-between gap-2"><time className="number-ltr block text-right text-[10px] text-ink-400">{new Date(item.createdAt).toLocaleString('ar-EG',{timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short'})}</time>{destination&&<span className="flex items-center gap-1 text-[11px] font-bold text-gold-600">فتح التفاصيل <ArrowLeft className="size-3"/></span>}</span></button>}):<p className="p-4 text-xs text-ink-500">لا توجد إشعارات.</p>}</div>}
          </div>
          <div className="mx-1 hidden h-7 w-px bg-black/[0.08] sm:block" />
          <div ref={accountMenuRef} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={accountOpen} onClick={() => setAccountOpen((open) => !open)} className="focus-ring flex items-center gap-2.5 rounded-xl px-1.5 py-1 hover:bg-black/[0.035]">
              <div className="grid size-9 place-items-center rounded-full bg-ink-950 text-sm font-semibold text-gold-400">{currentUser.initials}</div>
              <div className="hidden text-right leading-tight sm:block">
                <p className="text-sm font-semibold text-ink-950">{currentUser.name}</p>
                <p className="mt-1 text-[11px] text-ink-500">{activeWorkspace ? ROLE_LABELS[activeWorkspace.id] : 'فريق العيادة'}</p>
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
