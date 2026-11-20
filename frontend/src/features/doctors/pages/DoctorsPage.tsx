import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ArrowLeft, Stethoscope } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card } from '../../../shared/components/ui/Card'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi } from '../../journey/api/journeyApi'
import { doctorApi } from '../../team/api/teamApi'

export function DoctorsPage() {
  const { accessToken, can } = useAuth()
  const [archived, setArchived] = useState(false)
  const doctors = useQuery({ queryKey: ['doctors-workspace', archived], queryFn: () => doctorApi.list(accessToken!, !archived), select: rows => archived ? rows.filter(row => row.status !== 'ACTIVE' || row.employee.employmentStatus !== 'ACTIVE') : rows, enabled: Boolean(accessToken), refetchInterval: 15_000, refetchOnWindowFocus: true })
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
  const today = useQuery({ queryKey: ['doctors-workspace-today', date], queryFn: () => journeyApi.ownerToday(accessToken!, date), enabled: Boolean(accessToken), refetchInterval: 8_000, refetchOnWindowFocus: true })

  return <div className="page-container">
    <header><p className="flex items-center gap-2 text-sm font-bold text-gold-500"><Stethoscope className="size-4" />تشغيل الأطباء</p><h1 className="mt-2 text-3xl font-bold">الأطباء</h1><p className="mt-2 text-sm text-ink-500">جدول اليوم وحالة العمل لكل Doctor profile.</p></header>
    <label className="mt-4 flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} />عرض الأطباء غير النشطين — الأرشيف فقط</label>
    {(doctors.isLoading || today.isLoading) && <p className="mt-8 text-sm text-ink-500">جاري تحميل الأطباء…</p>}
    {(doctors.isError || today.isError) && <Card className="mt-6 p-8 text-center text-danger">تعذر تحميل تشغيل الأطباء.</Card>}
    {today.data?.doctors.some((doctor)=>doctor.availabilityStatus==='SETUP_REQUIRED')&&<Card className="mt-6 border-amber-200 bg-amber-50 p-5" role="status"><h2 className="font-bold text-amber-950">ساعات الحجز العامة محتاجة إعداد</h2><p className="mt-1 text-sm leading-6 text-amber-900">بيانات الأطباء والحجوزات ظاهرة كما هي، لكن النظام مش هيحسب الإتاحة أو يقبل حجز جديد قبل ضبط ساعات الحجز.</p>{can('settings.manage')&&<Link className="mt-3 inline-flex min-h-10 items-center font-bold text-gold-700 underline underline-offset-4" to="/settings?tab=booking">فتح إعداد ساعات الحجز</Link>}</Card>}
    {doctors.data && today.data && <Card className="mt-6 overflow-hidden"><div className="overflow-x-auto"><table className="w-full min-w-[980px] text-sm"><thead className="bg-black/[0.035] text-ink-500"><tr>{['الطبيب','التخصص','جدول اليوم','الحجوزات','في الانتظار','مع الطبيب','مكتمل','الحالة الحالية','الإجراء'].map((label) => <th key={label} className="p-3 text-right font-semibold">{label}</th>)}</tr></thead><tbody>{doctors.data.map((doctor) => { const metric = today.data.doctors.find((item) => item.id === doctor.id); const schedule = metric?.availabilityStatus === 'SCHEDULED' ? metric.scheduleIntervals.map((interval) => `${clock(interval.start)}–${clock(interval.end)}`).join(' · ') : metric?.availabilityStatus === 'UNAVAILABLE' ? 'غير متاح' : metric?.availabilityStatus === 'SETUP_REQUIRED' ? 'ساعات الحجز غير مهيأة' : 'غير مجدول'; const state = metric?.withPatient ? 'مع مريض الآن' : metric?.waitingCount ? 'لديه مرضى انتظار' : metric?.appointmentsCount ? 'لديه مواعيد قادمة' : 'لا توجد زيارة جارية'; return <tr key={doctor.id} className="border-t border-black/[0.06]"><td className="p-3"><Link to={`/doctors/${doctor.id}`} className="font-bold hover:text-gold-500">{doctor.employee.fullName}</Link></td><td className="p-3">{doctor.specialty || 'طبيب أسنان'}</td><td className="p-3 font-semibold">{schedule}</td><td className="p-3 font-bold">{metric?.appointmentsCount ?? 0}</td><td className="p-3 text-amber-700">{metric?.waitingCount ?? 0}</td><td className="p-3 text-indigo-700">{metric?.withDoctorCount ?? 0}</td><td className="p-3 text-emerald-700">{metric?.completedCount ?? 0}</td><td className="p-3">{state}</td><td className="p-3"><Link to={`/doctors/${doctor.id}`} className="inline-flex items-center gap-1 font-bold text-gold-600">فتح <ArrowLeft className="size-3.5" /></Link></td></tr> })}</tbody></table></div></Card>}
  </div>
}

function clock(value: string) { return new Date(value).toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }) }
