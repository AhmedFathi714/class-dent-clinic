import { Construction, MoveRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '../../shared/components/ui/Button'
import { Card } from '../../shared/components/ui/Card'

interface ModulePlaceholderPageProps {
  title: string
}

export function ModulePlaceholderPage({ title }: ModulePlaceholderPageProps) {
  return (
    <div className="page-container grid min-h-[calc(100vh-72px)] place-items-center py-10">
      <Card className="w-full max-w-xl p-7 text-center sm:p-10">
        <div className="mx-auto grid size-16 place-items-center rounded-2xl bg-gold-400/12 text-gold-500"><Construction className="size-7" /></div>
        <h1 className="mt-6 text-2xl font-bold text-ink-950">{title}</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-7 text-ink-500">
          الـroute والصلاحية جاهزين ضمن FE-001. تصميم وتنفيذ شاشة الموديول نفسها هيتم في Slice مستقل بعد اعتماد الـFeature Brief والـData Contract.
        </p>
        <div className="mt-7"><Link to="/"><Button variant="secondary" icon={<MoveRight className="size-4" />}>العودة لمساحة العمل</Button></Link></div>
      </Card>
    </div>
  )
}
