import { ArrowRight, LockKeyhole } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'

export function UnauthorizedPage() {
  const location = useLocation()
  const attemptedPath = (location.state as { from?: string } | null)?.from

  return (
    <div className="page-container grid min-h-[calc(100vh-72px)] place-items-center py-10">
      <Card className="w-full max-w-lg p-7 text-center sm:p-10">
        <div className="mx-auto grid size-16 place-items-center rounded-2xl bg-danger/10 text-danger">
          <LockKeyhole className="size-7" />
        </div>
        <p className="number-ltr mt-6 text-xs font-bold tracking-[0.22em] text-gold-500">ERROR 403</p>
        <h1 className="mt-2 text-2xl font-bold text-ink-950">غير مصرح لك بالدخول</h1>
        <p className="mx-auto mt-3 max-w-sm text-sm leading-7 text-ink-500">
          حسابك الحالي لا يملك الصلاحية المطلوبة لفتح هذه الصفحة. تواصل مع مدير النظام إذا كنت تعتقد أن ده خطأ.
        </p>
        {attemptedPath && (
          <code className="number-ltr mt-5 inline-block rounded-lg bg-ink-950/[0.05] px-3 py-1.5 text-xs text-ink-500">{attemptedPath}</code>
        )}
        <div className="mt-7">
          <Link to="/"><Button icon={<ArrowRight className="size-4" />}>العودة للرئيسية</Button></Link>
        </div>
      </Card>
    </div>
  )
}
