import { useMemo, useState } from 'react'
import { CalendarDays, CreditCard, Plus, UserRound, UsersRound } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { receptionPatients } from '../data/mockReceptionWorkspaces'

const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function ReceptionPatientsPage() {
  const [query, setQuery] = useState('')
  const patients = useMemo(() => receptionPatients.filter((patient) => !query.trim() || [patient.name, patient.phone, patient.fileNumber].some((value) => value.toLowerCase().includes(query.trim().toLowerCase()))), [query])

  return <div className="page-container">
    <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end"><div><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-500"><UsersRound className="size-4" />دليل المرضى</p><h1 className="text-2xl font-bold text-ink-950 sm:text-3xl">المرضى</h1><p className="mt-2 text-sm text-ink-500">بحث وبيانات إدارية ومالية مختصرة بدون تفاصيل طبية.</p></div><Button variant="gold" icon={<Plus className="size-4" />}>إضافة مريض جديد</Button></header>
    <section className="mt-7"><Card className="p-5 sm:p-6"><div className="max-w-xl"><Input search label="بحث سريع" placeholder="الاسم، رقم الهاتف أو رقم الملف..." value={query} onChange={(event) => setQuery(event.target.value)} /></div></Card></section>
    <section className="mt-5 grid gap-4 xl:grid-cols-2">{patients.map((patient) => <Card key={patient.fileNumber} className="cursor-pointer p-5 transition hover:border-gold-400/35"><div className="flex items-start justify-between gap-4"><div className="flex items-center gap-3"><span className="grid size-11 place-items-center rounded-xl bg-ink-950 text-gold-400"><UserRound className="size-5" /></span><div><h2 className="font-bold text-ink-950">{patient.name}</h2><p className="number-ltr mt-1 text-right text-xs text-ink-500">{patient.fileNumber} · {patient.phone}</p></div></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${patient.balance ? 'bg-danger/[0.07] text-danger' : 'bg-success/10 text-success'}`}>{patient.balance ? `متبقي ${money.format(patient.balance)} ج.م` : 'لا يوجد متبقي'}</span></div><div className="mt-5 grid gap-3 rounded-xl bg-ink-950/[0.025] p-4 text-sm sm:grid-cols-2"><div><p className="flex items-center gap-1.5 text-xs text-ink-500"><CalendarDays className="size-3.5" />الموعد القادم</p><p className="mt-1 font-semibold text-ink-800">{patient.nextAppointment}</p></div><div><p className="flex items-center gap-1.5 text-xs text-ink-500"><CreditCard className="size-3.5" />آخر زيارة</p><p className="mt-1 font-semibold text-ink-800">{patient.lastVisit}</p></div></div></Card>)}</section>
  </div>
}
