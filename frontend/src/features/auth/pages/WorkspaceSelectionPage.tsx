import { BadgeDollarSign, CalendarCheck2, Headphones, LogOut, ShieldCheck, Stethoscope } from 'lucide-react'
import { Navigate, useNavigate } from 'react-router-dom'
import { BrandMark } from '../../../shared/components/BrandMark'
import { EnvironmentBanner } from '../../../shared/components/EnvironmentBanner'
import { Button } from '../../../shared/components/ui/Button'
import { useAuth } from '../hooks/useAuth'
import type { WorkspaceDefinition } from '../model/workspaceRouting'

const WORKSPACE_ICONS = {
  OWNER: ShieldCheck,
  RECEPTION: CalendarCheck2,
  CALL_CENTER: Headphones,
  CONFIRMATION_AGENT: CalendarCheck2,
  DOCTOR: Stethoscope,
  FINANCE_VIEWER: BadgeDollarSign,
} satisfies Record<WorkspaceDefinition['id'], typeof ShieldCheck>

export function WorkspaceSelectionPage() {
  const { activeWorkspace, currentUser, logout, selectWorkspace, workspaces } = useAuth()
  const navigate = useNavigate()

  if (!currentUser) return null
  if (workspaces.length === 0) return <Navigate to="/unauthorized" replace />
  if (workspaces.length === 1) return <Navigate to={workspaces[0].path} replace />

  function enterWorkspace(workspace: WorkspaceDefinition) {
    selectWorkspace(workspace.id)
    navigate(workspace.path, { replace: true })
  }

  return (
    <main className="min-h-screen bg-cream-100" dir="rtl">
      <EnvironmentBanner />
      <div className="mx-auto flex min-h-[calc(100vh-32px)] w-full max-w-5xl flex-col px-5 py-8 sm:px-8 sm:py-12">
        <div className="flex items-center justify-between gap-4">
          <BrandMark light={false} />
          <Button variant="ghost" icon={<LogOut className="size-4" />} onClick={() => void logout()}>تسجيل الخروج</Button>
        </div>

        <section className="my-auto py-12">
          <div className="max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight text-ink-950 sm:text-4xl">اختر مساحة العمل</h1>
            <p className="mt-3 text-sm leading-7 text-ink-500 sm:text-base">
              أهلًا {currentUser.name}. اختار المهمة اللي هتبدأ بيها دلوقتي؛ تقدر تغيّر المساحة بعد كده من الشريط العلوي من غير تسجيل خروج.
            </p>
          </div>

          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            {workspaces.map((workspace) => {
              const Icon = WORKSPACE_ICONS[workspace.id]
              const selected = activeWorkspace?.id === workspace.id
              return (
                <button
                  key={workspace.id}
                  type="button"
                  className="focus-ring group flex min-h-36 items-center gap-5 rounded-2xl bg-cream-50 p-5 text-right shadow-soft transition hover:-translate-y-0.5 hover:shadow-elevated disabled:cursor-not-allowed disabled:opacity-60 sm:p-6"
                  onClick={() => enterWorkspace(workspace)}
                  aria-label={`الدخول إلى ${workspace.label}`}
                  aria-current={selected ? 'page' : undefined}
                >
                  <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-ink-950 text-gold-400">
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-lg font-bold text-ink-950">{workspace.label}</span>
                    <span className="mt-1 block text-sm leading-6 text-ink-500">فتح لوحة العمل والتنقل المخصص للدور ده.</span>
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      </div>
    </main>
  )
}
