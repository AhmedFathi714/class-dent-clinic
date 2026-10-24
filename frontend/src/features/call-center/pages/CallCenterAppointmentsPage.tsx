import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, ExternalLink, Pencil, Plus, XCircle } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { confirmActionWithReason } from '../../../shared/lib/confirmAction'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type Appointment, type AppointmentPurpose } from '../../journey/api/journeyApi'
import { AppointmentDialog } from '../../journey/components/AppointmentDialog'
import { patientFileLabel } from '../../patients/model/patientFile'

const journeyLabels: Record<string, string> = { NOT_STARTED: 'قادم', ARRIVED: 'وصل', WAITING: 'في الانتظار', WITH_DOCTOR: 'مع الطبيب', READY_FOR_CHECKOUT: 'جاهز للحساب', COMPLETED: 'مكتمل', CANCELLED: 'ملغي', NO_SHOW: 'لم يحضر' }
const purposeLabels: Record<AppointmentPurpose, string> = { DENTAL_EXAM: 'كشف أسنان', ORTHODONTIC_EXAM: 'كشف تقويم', GENERAL_FOLLOW_UP: 'متابعة عامة', ORTHODONTIC_FOLLOW_UP: 'متابعة تقويم', PROSTHODONTIC_FOLLOW_UP: 'متابعة تركيبات', IMPLANT_FOLLOW_UP: 'متابعة زراعة', TREATMENT_SESSION:'جلسة استكمال علاج' }
const communicationLabels: Record<Appointment['communicationStatus'], string> = { NOT_CONTACTED: 'بدون قرار', CONFIRMED_BY_PATIENT: 'تم التأكيد', NO_ANSWER: 'بدون قرار', RESCHEDULE_REQUESTED: 'طلب تغيير', CANCEL_REQUESTED: 'طلب إلغاء' }
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })

export function CallCenterAppointmentsPage() {
  const { accessToken, can } = useAuth()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [editing, setEditing] = useState<Appointment | null>(null)
  const date = params.get('date') || today()
  const doctorId = params.get('doctorId') || ''
  const state = params.get('state') || ''
  const purpose = params.get('purpose') || ''
  const query = useQuery({ queryKey: ['call-center-appointments-list', date, doctorId], queryFn: () => journeyApi.appointments(accessToken!, { date, ...(doctorId ? { doctorId } : {}) }), enabled: Boolean(accessToken), refetchInterval: 8_000, refetchOnWindowFocus: true })
  const items = (query.data?.items ?? []).filter((item) => (!state || (item.outcome ?? item.journeyState) === state) && (!purpose || item.purpose === purpose))
  const cancel = useMutation({ mutationFn: ({ item, reason }: { item: Appointment; reason: string }) => journeyApi.cancel(accessToken!, item.id, item.version, reason), onSuccess: refresh })

  function setFilter(name: string, value: string) { const next = new URLSearchParams(params); if (value) next.set(name, value); else next.delete(name); setParams(next) }
  function refresh() { void queryClient.invalidateQueries({ queryKey: ['call-center-appointments-list'] }); void queryClient.invalidateQueries({ queryKey: ['call-center-appointments'] }) }
  async function cancelAppointment(item: Appointment) { const reason = await confirmActionWithReason({ title: `إلغاء موعد ${item.patientName}؟`, description: 'سيتم حفظ السبب والمنفذ في سجل الموعد.', inputLabel: 'سبب الإلغاء', confirmLabel: 'تأكيد الإلغاء', cancelLabel: 'رجوع' }); if (reason) cancel.mutate({ item, reason }) }

  return <div className="page-container">
    <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end"><div><p className="flex items-center gap-2 text-sm font-bold text-gold-500"><CalendarDays className="size-4" />إدارة المواعيد</p><h1 className="mt-2 text-3xl font-bold">الحجوزات</h1><p className="mt-2 text-sm text-ink-500">كل المواعيد وتعديلاتها من جدول الطبيب الفعلي.</p></div>{can('appointments.create') && <Link to="/call-center/booking"><Button variant="gold" icon={<Plus className="size-4" />}>حجز موعد</Button></Link>}</header>
    <Card className="mt-5 grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4"><Field label="التاريخ"><input className="field" type="date" value={date} onChange={(event) => setFilter('date', event.target.value)} /></Field><Field label="الطبيب"><select className="field" value={doctorId} onChange={(event) => setFilter('doctorId', event.target.value)}><option value="">كل الأطباء</option>{query.data?.doctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}</select></Field><Field label="الحالة"><select className="field" value={state} onChange={(event) => setFilter('state', event.target.value)}><option value="">كل الحالات</option>{Object.entries(journeyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label="نوع الموعد"><select className="field" value={purpose} onChange={(event) => setFilter('purpose', event.target.value)}><option value="">كل الأنواع</option>{Object.entries(purposeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field></Card>
    <Card className="mt-5 overflow-hidden">{query.isLoading ? <p className="p-10 text-center text-sm text-ink-500">جاري تحميل الحجوزات…</p> : query.isError ? <p className="p-10 text-center text-sm font-bold text-danger">تعذر تحميل الحجوزات.</p> : items.length ? <div className="divide-y divide-black/[0.06]">{items.map((item) => <article key={item.id} className="grid gap-3 p-4 lg:grid-cols-[90px_1fr_1fr_auto] lg:items-center"><b>{new Date(item.plannedStartAt).toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' })}</b><div><Link to={`/patients/${item.patientId}`} className="font-bold hover:text-gold-500">{item.patientName}</Link><p className="mt-1 text-xs text-ink-500">{patientFileLabel(item.fileNumber)} · {item.doctorName}</p></div><div><p className="text-sm font-bold">{purposeLabels[item.purpose]} · {journeyLabels[item.outcome ?? item.journeyState]}</p><p className="mt-1 text-xs text-ink-500">{communicationLabels[item.communicationStatus]}</p></div><div className="flex flex-wrap gap-1"><Link to={`/patients/${item.patientId}`}><Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />}>فتح</Button></Link>{!item.outcome && item.journeyState === 'NOT_STARTED' && can('appointments.reschedule') && <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(item)}>إعادة جدولة</Button>}{!item.outcome && item.journeyState === 'NOT_STARTED' && can('appointments.cancel') && <Button size="sm" variant="ghost" icon={<XCircle className="size-3.5" />} onClick={() => void cancelAppointment(item)}>إلغاء</Button>}</div></article>)}</div> : <p className="p-10 text-center text-sm text-ink-500">لا توجد حجوزات مطابقة.</p>}</Card>
    <AppointmentDialog open={Boolean(editing)} appointment={editing} source="CALL_CENTER" onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />
  </div>
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="text-xs font-bold text-ink-500">{label}<div className="mt-1.5">{children}</div></label> }
