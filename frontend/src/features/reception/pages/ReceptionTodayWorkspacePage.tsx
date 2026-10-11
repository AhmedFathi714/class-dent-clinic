import { useMemo, useState, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity, ArrowLeft, Banknote, CalendarCheck2, CalendarClock, CalendarDays, Check, CircleCheckBig,
  Clock3, Coins, CreditCard, DoorOpen, Ellipsis, PhoneForwarded, Plus, ReceiptText, Stethoscope,
  UserCheck, UserRoundSearch, UserX, WalletCards, type LucideIcon,
} from 'lucide-react'
import { Badge } from '../../../shared/components/ui/Badge'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { cn } from '../../../shared/lib/cn'
import { useAuth } from '../../auth/hooks/useAuth'
import { FinancialStatusBadge } from '../components/FinancialStatusBadge'
import { AppointmentChangeDialog, type AppointmentChangePayload } from '../components/AppointmentChangeDialog'
import { CheckoutDialog, type CheckoutPayload } from '../components/CheckoutDialog'
import { DoctorScheduleDrawer } from '../components/DoctorScheduleDrawer'
import { NoShowDialog, type NoShowPayload } from '../components/NoShowDialog'
import { PatientDrawer } from '../components/PatientDrawer'
import {
  arrivalDirectory, doctorLoads, receptionTodaySummary, todayActivity, todayAppointments, type AppointmentStatus,
  type CallCenterFollowUpTask, type TodayActivityEvent, type TodayAppointment,
} from '../data/mockTodayWorkspace'

const moneyFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

const statusMeta: Record<AppointmentStatus, { label: string; className: string; dotClassName: string }> = {
  SCHEDULED: { label: 'مجدول', className: 'bg-info/10 text-info', dotClassName: 'bg-info' },
  CONFIRMED: { label: 'مؤكد', className: 'bg-gold-400/15 text-gold-500', dotClassName: 'bg-gold-400' },
  ARRIVED: { label: 'وصل', className: 'bg-gold-400/15 text-gold-500', dotClassName: 'bg-gold-400' },
  WAITING: { label: 'في الانتظار', className: 'bg-warning/10 text-warning', dotClassName: 'bg-warning' },
  WITH_DOCTOR: { label: 'مع الطبيب', className: 'bg-ink-950 text-white', dotClassName: 'bg-gold-400' },
  READY_FOR_CHECKOUT: { label: 'جاهز للاستقبال', className: 'bg-info/10 text-info', dotClassName: 'bg-info' },
  COMPLETED: { label: 'مكتمل', className: 'bg-success/10 text-success', dotClassName: 'bg-success' },
  CANCELLED: { label: 'ملغي', className: 'bg-ink-950/[0.06] text-ink-500', dotClassName: 'bg-ink-400' },
  NO_SHOW: { label: 'لم يحضر', className: 'bg-danger/10 text-danger', dotClassName: 'bg-danger' },
}

type FlowFilter = 'ALL' | 'ARRIVED' | 'WAITING' | 'WITH_DOCTOR' | 'READY_FOR_CHECKOUT' | 'CANCELLED' | 'NO_SHOW'

const filterOptions: Array<{ value: FlowFilter; label: string }> = [
  { value: 'ALL', label: 'الكل' }, { value: 'ARRIVED', label: 'وصل' },
  { value: 'WAITING', label: 'في الانتظار' }, { value: 'WITH_DOCTOR', label: 'مع الطبيب' },
  { value: 'READY_FOR_CHECKOUT', label: 'جاهز للاستقبال' },
]

function StatusBadge({ status }: { status: AppointmentStatus }) {
  const meta = statusMeta[status]
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold', meta.className)}><span className={cn('size-1.5 rounded-full', meta.dotClassName)} />{meta.label}</span>
}

interface OperationalStatProps { label: string; value: number; icon: LucideIcon; tone?: 'default' | 'gold' | 'success' | 'danger' | 'dark'; onClick?: () => void }
const statTones = { default: 'bg-white text-ink-700', gold: 'bg-gold-400/12 text-gold-500', success: 'bg-success/10 text-success', danger: 'bg-danger/10 text-danger', dark: 'bg-ink-950 text-gold-400' }

function OperationalStat({ label, value, icon: Icon, tone = 'default', onClick }: OperationalStatProps) {
  return <Card role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onClick={onClick} onKeyDown={(event) => { if (onClick && (event.key === 'Enter' || event.key === ' ')) onClick() }} className={cn('flex items-center gap-3 p-3.5', onClick && 'cursor-pointer transition hover:border-gold-400/40')}><span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', statTones[tone])}><Icon className="size-[17px]" /></span><div className="min-w-0"><p className="number-ltr text-right text-xl font-bold text-ink-950">{value}</p><p className="mt-0.5 truncate text-[11px] font-medium text-ink-500">{label}</p></div></Card>
}

function DoctorLoadSection({ onSelect }: { onSelect: (doctor: (typeof doctorLoads)[number]) => void }) {
  return <section className="mt-5"><div className="mb-3 flex items-end justify-between gap-4"><div><h2 className="section-title">حالة الأطباء اليوم</h2><p className="section-description">اضغطي على الطبيب لعرض جدول اليوم والفترات المتاحة.</p></div><span className="hidden items-center gap-1.5 text-xs text-ink-500 sm:flex"><Activity className="size-3.5 text-success" />تحديث مباشر · Mock</span></div><div className="grid gap-3 xl:grid-cols-3">{doctorLoads.map((doctor) => <Card key={doctor.name} role="button" tabIndex={0} onClick={() => onSelect(doctor)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect(doctor) }} className="cursor-pointer p-4 transition hover:border-gold-400/35"><div className="flex items-center justify-between gap-3"><div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-ink-950 text-gold-400"><Stethoscope className="size-5" /></span><div><h3 className="text-sm font-bold text-ink-950">{doctor.name}</h3><p className="mt-0.5 text-[11px] text-ink-500">{doctor.specialty}</p></div></div><span className="number-ltr rounded-lg bg-ink-950/[0.05] px-2.5 py-1.5 text-xs font-bold text-ink-800">{doctor.total} مواعيد</span></div><div className="mt-4 grid grid-cols-4 gap-2 text-center"><div><p className="number-ltr text-base font-bold text-warning">{doctor.waiting}</p><p className="mt-0.5 text-[10px] text-ink-500">انتظار</p></div><div><p className="number-ltr text-base font-bold text-ink-950">{doctor.withDoctor}</p><p className="mt-0.5 text-[10px] text-ink-500">معه الآن</p></div><div><p className="number-ltr text-base font-bold text-info">{doctor.ready}</p><p className="mt-0.5 text-[10px] text-ink-500">للاستقبال</p></div><div><p className="number-ltr text-base font-bold text-success">{doctor.completed}</p><p className="mt-0.5 text-[10px] text-ink-500">اكتمل</p></div></div><div className="mt-3 flex items-center justify-between border-t border-black/[0.05] pt-2 text-[10px]"><span className={doctor.nearestSlot ? 'text-success' : 'text-ink-400'}>{doctor.nearestSlot ? `أقرب موعد متاح: ${doctor.nearestSlot}` : 'لا توجد مواعيد متاحة اليوم'}</span>{doctor.noShow > 0 && <span className="text-danger">{doctor.noShow} لم يحضر</span>}</div></Card>)}</div></section>
}

function FinancialStrip() {
  const items = [
    { label: 'تحصيلات اليوم', value: receptionTodaySummary.collections, icon: WalletCards, color: 'text-success', bg: 'bg-success/10' },
    { label: 'مصروفات اليوم', value: receptionTodaySummary.expenses, icon: ReceiptText, color: 'text-danger', bg: 'bg-danger/10' },
    { label: 'الكاش الحالي', value: receptionTodaySummary.currentCash, icon: Banknote, color: 'text-gold-500', bg: 'bg-gold-400/12' },
    { label: 'المتبقي على مرضى اليوم', value: receptionTodaySummary.outstandingToday, icon: CreditCard, color: 'text-warning', bg: 'bg-warning/10' },
  ]
  return <Card className="overflow-hidden"><div className="grid divide-y divide-black/[0.06] md:grid-cols-2 md:divide-x md:divide-x-reverse md:divide-y-0 xl:grid-cols-4">{items.map((item) => { const Icon = item.icon; return <div key={item.label} className="flex items-center justify-between gap-4 p-4 sm:px-5"><div className="flex items-center gap-3"><span className={cn('grid size-9 place-items-center rounded-lg', item.bg, item.color)}><Icon className="size-[17px]" /></span><span className="text-sm font-medium text-ink-500">{item.label}</span></div><p className="number-ltr text-lg font-bold text-ink-950">{moneyFormatter.format(item.value)} <span className="font-arabic text-[11px] font-medium text-ink-500">ج.م</span></p></div>})}</div><div className="flex justify-end border-t border-black/[0.06] px-4 py-2.5"><Link to="/reception/accounts" className="focus-ring inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-gold-500 hover:bg-gold-400/[0.08]">عرض التفاصيل · الحسابات <ArrowLeft className="size-3.5" /></Link></div></Card>
}

function getPrimaryAction(appointment: TodayAppointment) {
  if (['SCHEDULED', 'CONFIRMED'].includes(appointment.status)) return { label: 'تسجيل الوصول', icon: UserCheck, nextStatus: 'ARRIVED' as AppointmentStatus }
  if (appointment.status === 'ARRIVED') return { label: 'إضافة للانتظار', icon: Clock3, nextStatus: 'WAITING' as AppointmentStatus }
  if (appointment.status === 'READY_FOR_CHECKOUT') return { label: 'إنهاء الزيارة', icon: CreditCard, nextStatus: null }
  return null
}

interface AppointmentActionsProps {
  appointment: TodayAppointment
  openMenuId: string | null
  setOpenMenuId: (id: string | null) => void
  onStatusChange: (id: string, status: AppointmentStatus) => void
  onNoShow: (appointment: TodayAppointment) => void
  onFollowUp: (appointment: TodayAppointment) => void
  onCheckout: (appointment: TodayAppointment) => void
  onChange: (appointment: TodayAppointment, mode: 'RESCHEDULE' | 'CANCEL') => void
}

function AppointmentActions({ appointment, openMenuId, setOpenMenuId, onStatusChange, onNoShow, onFollowUp, onCheckout, onChange }: AppointmentActionsProps) {
  const primary = getPrimaryAction(appointment)
  const PrimaryIcon = primary?.icon
  const stop = (event: MouseEvent) => event.stopPropagation()
  const select = (action: () => void) => (event: MouseEvent) => { event.stopPropagation(); action(); setOpenMenuId(null) }

  return <div className="relative flex items-center justify-end gap-2" onClick={stop}>
    {primary && PrimaryIcon && <button type="button" onClick={select(() => primary.nextStatus ? onStatusChange(appointment.id, primary.nextStatus) : onCheckout(appointment))} className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-ink-950 px-3 text-xs font-semibold text-white hover:bg-ink-900"><PrimaryIcon className="size-3.5" />{primary.label}</button>}
    <button type="button" aria-label={`إجراءات ${appointment.patientName}`} aria-expanded={openMenuId === appointment.id} onClick={(event) => { event.stopPropagation(); setOpenMenuId(openMenuId === appointment.id ? null : appointment.id) }} className="focus-ring grid size-9 place-items-center rounded-lg border border-black/[0.08] bg-white text-ink-600 hover:border-gold-400/50"><Ellipsis className="size-4" /></button>
    {openMenuId === appointment.id && <div className="absolute left-0 top-11 z-20 w-44 overflow-hidden rounded-xl border border-black/10 bg-white p-1.5 text-right shadow-xl">
      <button type="button" onClick={select(() => onChange(appointment, 'RESCHEDULE'))} className="w-full rounded-lg px-3 py-2 text-right text-xs font-semibold text-ink-700 hover:bg-ink-950/[0.04]">إعادة جدولة</button>
      <button type="button" onClick={select(() => onChange(appointment, 'CANCEL'))} className="w-full rounded-lg px-3 py-2 text-right text-xs font-semibold text-ink-700 hover:bg-ink-950/[0.04]">إلغاء</button>
      <button type="button" onClick={select(() => onNoShow(appointment))} className="w-full rounded-lg px-3 py-2 text-right text-xs font-semibold text-danger hover:bg-danger/[0.06]">تسجيل لم يحضر</button>
      <button type="button" onClick={select(() => onFollowUp(appointment))} className="w-full rounded-lg px-3 py-2 text-right text-xs font-semibold text-ink-700 hover:bg-gold-400/[0.08]">إرسال للمتابعة</button>
    </div>}
  </div>
}

interface AppointmentListProps extends Omit<AppointmentActionsProps, 'appointment'> { appointments: TodayAppointment[]; onOpen: (appointment: TodayAppointment) => void }

function AppointmentTable({ appointments, onOpen, ...actions }: AppointmentListProps) {
  return <div className="hidden overflow-x-auto lg:block"><table className="w-full min-w-[1180px] border-collapse text-right"><thead><tr className="border-y border-black/[0.06] bg-ink-950/[0.018]">{['الوقت', 'المريض', 'الطبيب', 'نوع الزيارة', 'الحالة', 'المطلوب ماليًا', 'الإجراء'].map((label) => <th key={label} className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-ink-500">{label}</th>)}</tr></thead><tbody>
    {appointments.map((appointment) => <tr key={appointment.id} tabIndex={0} onClick={() => onOpen(appointment)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onOpen(appointment) }} className="cursor-pointer border-b border-black/[0.05] transition last:border-0 hover:bg-gold-400/[0.045] focus:bg-gold-400/[0.06] focus:outline-none">
      <td className="px-4 py-4"><span className="number-ltr whitespace-nowrap text-sm font-semibold text-ink-950">{appointment.time}</span></td>
      <td className="px-4 py-4"><p className="whitespace-nowrap text-sm font-semibold text-ink-950">{appointment.patientName}</p><p className="number-ltr mt-1 text-right text-xs text-ink-500">{appointment.fileNumber}</p></td>
      <td className="whitespace-nowrap px-4 py-4 text-sm text-ink-700">{appointment.doctorName}</td><td className="whitespace-nowrap px-4 py-4 text-sm text-ink-700">{appointment.visitType}</td>
      <td className="whitespace-nowrap px-4 py-4"><StatusBadge status={appointment.status} /><p className="mt-1 text-[10px] text-ink-500">{appointment.statusSince !== '—' ? `منذ ${appointment.statusSince}` : 'لم يبدأ بعد'}</p></td>
      <td className="whitespace-nowrap px-4 py-4"><div className="flex items-start gap-2"><div><p className={cn('number-ltr text-right text-base font-bold', appointment.financial.remaining > 0 ? 'text-ink-950' : 'text-success')}>{appointment.financial.dueToday > 0 ? `${moneyFormatter.format(appointment.financial.dueToday)} ج.م` : '—'}</p><p className="mt-0.5 text-[10px] text-ink-500">{appointment.financial.dueToday > 0 ? `المستحق اليوم · المتبقي ${moneyFormatter.format(appointment.financial.remaining)}` : 'لا يوجد مستحق اليوم'}</p></div><FinancialStatusBadge financial={appointment.financial} /></div></td>
      <td className="min-w-[190px] px-4 py-4"><AppointmentActions appointment={appointment} {...actions} /></td>
    </tr>)}
  </tbody></table></div>
}

function AppointmentCards({ appointments, onOpen, ...actions }: AppointmentListProps) {
  return <div className="divide-y divide-black/[0.06] lg:hidden">{appointments.map((appointment) => <article key={appointment.id} role="button" tabIndex={0} onClick={() => onOpen(appointment)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onOpen(appointment) }} className="cursor-pointer p-4 transition hover:bg-gold-400/[0.035] sm:p-5">
    <div className="flex items-start justify-between gap-3"><div className="flex items-start gap-3"><div className="grid min-w-16 place-items-center rounded-xl bg-ink-950 px-2.5 py-2 text-white"><Clock3 className="mb-1 size-3.5 text-gold-400" /><span className="number-ltr text-xs font-semibold">{appointment.time}</span></div><div><h3 className="font-semibold text-ink-950">{appointment.patientName}</h3><p className="number-ltr mt-1 text-right text-xs text-ink-500">{appointment.fileNumber}</p></div></div><div className="text-left"><StatusBadge status={appointment.status} /><p className="mt-1 text-[10px] text-ink-500">{appointment.statusSince !== '—' ? `منذ ${appointment.statusSince}` : ''}</p></div></div>
    <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-ink-950/[0.025] p-3 text-xs"><div><p className="text-ink-500">الطبيب</p><p className="mt-1 font-semibold text-ink-700">{appointment.doctorName}</p></div><div><p className="text-ink-500">نوع الزيارة</p><p className="mt-1 font-semibold text-ink-700">{appointment.visitType}</p></div><div><p className="text-ink-500">المستحق اليوم</p><p className="number-ltr mt-1 text-right text-lg font-bold text-ink-950">{moneyFormatter.format(appointment.financial.dueToday)} ج.م</p><p className="mt-1 text-[10px] text-ink-500">المتبقي {moneyFormatter.format(appointment.financial.remaining)} ج.م</p></div><div className="self-end"><FinancialStatusBadge financial={appointment.financial} /></div></div>
    <div className="mt-3"><AppointmentActions appointment={appointment} {...actions} /></div>
  </article>)}</div>
}

function ArrivalSearch({ query, onQuery, todayMatch, knownPatient, onCheckIn, onWalkIn, onNewWalkIn }: { query: string; onQuery: (value: string) => void; todayMatch?: TodayAppointment; knownPatient?: (typeof arrivalDirectory)[number]; onCheckIn: (appointment: TodayAppointment) => void; onWalkIn: (name: string) => void; onNewWalkIn: () => void }) {
  return <section className="mt-5"><Card className="p-5 sm:p-6"><div className="grid gap-5 lg:grid-cols-[0.9fr_1.1fr] lg:items-center"><div><h2 className="section-title">ابحث عن مريض لتسجيل الوصول</h2><p className="section-description">بالاسم، رقم الهاتف أو رقم الملف.</p><div className="mt-4"><Input search aria-label="بحث الوصول" placeholder="مثال: ندى حسام أو CD-2264..." value={query} onChange={(event) => onQuery(event.target.value)} /></div></div><div className="min-h-24 rounded-2xl border border-dashed border-black/10 bg-ink-950/[0.018] p-4">{!query.trim() ? <div className="grid min-h-16 place-items-center text-center text-xs text-ink-400">ابدئي الكتابة لإظهار المريض وموعد اليوم.</div> : todayMatch ? <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><div className="flex items-center gap-2"><h3 className="font-bold text-ink-950">{todayMatch.patientName}</h3>{todayMatch.isFirstVisit && <span className="rounded-full bg-gold-400/15 px-2 py-0.5 text-[10px] font-semibold text-gold-500">أول زيارة</span>}</div><p className="number-ltr mt-1 text-right text-xs text-ink-500">{todayMatch.fileNumber} · {todayMatch.phone}</p><p className="mt-3 text-xs text-ink-600"><strong>موعد اليوم:</strong> {todayMatch.time} · {todayMatch.doctorName} · {todayMatch.visitType}</p></div><Button onClick={() => onCheckIn(todayMatch)} disabled={!['SCHEDULED', 'CONFIRMED'].includes(todayMatch.status)} icon={<UserCheck className="size-4" />}>{['SCHEDULED', 'CONFIRMED'].includes(todayMatch.status) ? 'تسجيل الوصول' : statusMeta[todayMatch.status].label}</Button></div> : knownPatient ? <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><h3 className="font-bold text-ink-950">{knownPatient.name}</h3><p className="number-ltr mt-1 text-right text-xs text-ink-500">{knownPatient.fileNumber} · {knownPatient.phone}</p><p className="mt-2 text-xs font-semibold text-warning">لا يوجد حجز اليوم</p></div><Button variant="gold" onClick={() => onWalkIn(knownPatient.name)} icon={<Plus className="size-4" />}>إضافة كـ Walk-in</Button></div> : <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><h3 className="font-bold text-ink-950">لا يوجد مريض بهذه البيانات</h3><p className="mt-1 text-xs text-ink-500">يمكن إنشاء سجل مريض وإضافته كزيارة بدون حجز.</p></div><Button variant="gold" onClick={onNewWalkIn} icon={<Plus className="size-4" />}>إضافة مريض جديد + Walk-in</Button></div>}</div></div></Card></section>
}

function ActivityFeed({ events }: { events: TodayActivityEvent[] }) {
  const toneClass = { payment: 'bg-success', patient: 'bg-info', expense: 'bg-danger', cash: 'bg-gold-400', alert: 'bg-warning' }
  return <section className="mt-6"><div className="mb-3"><h2 className="section-title">حركة اليوم</h2><p className="section-description">تسلسل زمني منفصل يجيب: ماذا حدث اليوم؟</p></div><Card className="overflow-hidden"><div className="divide-y divide-black/[0.06]">{events.map((event) => <div key={event.id} className="grid grid-cols-[52px_12px_1fr] gap-3 p-4 sm:grid-cols-[70px_14px_1fr] sm:px-5"><time className="number-ltr pt-0.5 text-right text-xs font-bold text-ink-700">{event.time}</time><span className={cn('mt-1 size-2.5 rounded-full ring-4 ring-white', toneClass[event.tone])} /><div><p className="text-sm font-semibold text-ink-950">{event.title}</p><p className="mt-1 text-xs text-ink-500">{event.details.join(' · ')}</p></div></div>)}</div></Card></section>
}

export function ReceptionTodayWorkspacePage() {
  const { currentUser } = useAuth()
  const [appointments, setAppointments] = useState(todayAppointments)
  const [arrivalQuery, setArrivalQuery] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<FlowFilter>('ALL')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [noShowTarget, setNoShowTarget] = useState<TodayAppointment | null>(null)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [followUps, setFollowUps] = useState<CallCenterFollowUpTask[]>([])
  const [checkoutTarget, setCheckoutTarget] = useState<TodayAppointment | null>(null)
  const [changeTarget, setChangeTarget] = useState<TodayAppointment | null>(null)
  const [changeMode, setChangeMode] = useState<'RESCHEDULE' | 'CANCEL'>('RESCHEDULE')
  const [selectedDoctor, setSelectedDoctor] = useState<(typeof doctorLoads)[number] | null>(null)
  const [activities, setActivities] = useState(todayActivity)
  const [overview, setOverview] = useState({ inClinic: receptionTodaySummary.inClinicCount, ready: receptionTodaySummary.readyForCheckoutCount, completed: receptionTodaySummary.completedCount, cancelled: receptionTodaySummary.cancelledCount })
  const [notice, setNotice] = useState('')

  const filteredAppointments = useMemo(() => { const normalizedSearch = searchQuery.trim().toLocaleLowerCase('ar'); const activeStatuses: AppointmentStatus[] = ['ARRIVED', 'WAITING', 'WITH_DOCTOR', 'READY_FOR_CHECKOUT']; return appointments.filter((appointment) => { const matchesStatus = statusFilter === 'ALL' ? activeStatuses.includes(appointment.status) : appointment.status === statusFilter; const matchesSearch = !normalizedSearch || [appointment.patientName, appointment.fileNumber, appointment.phone, appointment.doctorName].some((value) => value.toLocaleLowerCase('ar').includes(normalizedSearch)); return matchesStatus && matchesSearch }) }, [appointments, searchQuery, statusFilter])
  const selectedAppointment = appointments.find((item) => item.id === selectedId) ?? null
  const noShowCount = appointments.filter((item) => item.status === 'NO_SHOW').length
  const followUpCount = receptionTodaySummary.sentToFollowUpCount + followUps.length
  const normalizedArrival = arrivalQuery.trim().toLocaleLowerCase('ar')
  const arrivalTodayMatch = normalizedArrival ? appointments.find((appointment) => [appointment.patientName, appointment.fileNumber, appointment.phone].some((value) => value.toLocaleLowerCase('ar').includes(normalizedArrival))) : undefined
  const arrivalKnownPatient = !arrivalTodayMatch && normalizedArrival ? arrivalDirectory.find((patient) => [patient.name, patient.fileNumber, patient.phone].some((value) => value.toLocaleLowerCase('ar').includes(normalizedArrival))) : undefined
  const addActivity = (event: Omit<TodayActivityEvent, 'id'>) => setActivities((items) => [{ ...event, id: `EV-${Date.now()}` }, ...items])

  const updateStatus = (id: string, status: AppointmentStatus) => { setAppointments((items) => items.map((item) => item.id === id ? { ...item, status } : item)); setNotice(`تم تحديث الحالة إلى: ${statusMeta[status].label}`) }
  const sendFollowUp = (appointment: TodayAppointment, payload?: Partial<NoShowPayload>) => setFollowUps((items) => [...items, { id: `FU-${Date.now()}`, appointmentId: appointment.id, patientName: appointment.patientName, phone: appointment.phone, followUpDate: payload?.followUpDate ?? 'غدًا', reason: payload?.reason ?? 'متابعة من الاستقبال', notes: payload?.notes ?? '', status: 'PENDING' }])
  const confirmNoShow = (payload: NoShowPayload) => { if (!noShowTarget) return; updateStatus(noShowTarget.id, 'NO_SHOW'); addActivity({ time: 'الآن', title: `${noShowTarget.patientName} لم يحضر`, details: [payload.sendToFollowUp ? 'تم إرسال متابعة للكول سنتر' : `السبب: ${payload.reason}`], tone: 'alert' }); if (payload.sendToFollowUp) { sendFollowUp(noShowTarget, payload); setNotice('تم تسجيل عدم الحضور وإرسال متابعة للكول سنتر') } else setNotice('تم تسجيل عدم الحضور بدون إنشاء متابعة'); setNoShowTarget(null) }
  const completeCheckout = (payload: CheckoutPayload) => { if (!checkoutTarget) return; const patientName = checkoutTarget.patientName; const paidAmount = checkoutTarget.financial.remaining; setAppointments((items) => items.map((item) => item.id === checkoutTarget.id ? { ...item, status: 'COMPLETED', statusSince: 'الآن', nextAppointment: payload.bookFollowUp ? `${payload.followUpDate} · ${payload.duration} · ${payload.preferredDoctor}` : item.nextAppointment, financial: { ...item.financial, totalPaid: item.financial.totalPaid + paidAmount, remaining: 0, lastPayment: { amount: paidAmount, date: 'الآن', method: payload.paymentMethod } }, administrativeTimeline: [{ time: 'الآن', title: `تم تحصيل ${moneyFormatter.format(paidAmount)} ج.م — ${payload.paymentMethod}`, detail: 'تم تسجيل الدفعة بواسطة سارة محمد' }, ...(payload.bookFollowUp ? [{ time: 'الآن', title: 'تم حجز متابعة', detail: `${payload.followUpDate} · ${payload.duration} · ${payload.preferredDoctor}` }] : []), { time: 'الآن', title: 'اكتملت الزيارة', detail: 'أنهى الاستقبال جميع الإجراءات' }, ...(item.administrativeTimeline ?? [])] } : item)); setOverview((value) => ({ ...value, inClinic: value.inClinic - 1, ready: value.ready - 1, completed: value.completed + 1 })); addActivity({ time: 'الآن', title: `تم تحصيل ${moneyFormatter.format(paidAmount)} ج.م من ${patientName}`, details: [payload.paymentMethod, 'بواسطة سارة محمد', payload.bookFollowUp ? 'تم حجز متابعة' : 'بدون موعد قادم'], tone: 'payment' }); setNotice(`اكتملت زيارة ${patientName} وتم تسجيل الدفع${payload.bookFollowUp ? ' والموعد القادم' : ''}`); setCheckoutTarget(null) }
  const confirmChange = (payload: AppointmentChangePayload) => { if (!changeTarget) return; const patientName = changeTarget.patientName; setAppointments((items) => items.map((item) => item.id === changeTarget.id ? { ...item, status: payload.mode === 'CANCEL' ? 'CANCELLED' : item.status, statusSince: 'الآن', administrativeTimeline: [{ time: 'الآن', title: payload.mode === 'CANCEL' ? 'تم إلغاء الموعد' : 'تمت إعادة الجدولة', detail: payload.mode === 'CANCEL' ? `السبب: ${payload.reason} · بواسطة سارة محمد — Reception` : `الموعد السابق: 10 أكتوبر — ${item.time} · الموعد الجديد: ${payload.newDate} — ${payload.newTime} · بواسطة سارة محمد — Reception` }, ...(item.administrativeTimeline ?? [])] } : item)); if (payload.mode === 'CANCEL') setOverview((value) => ({ ...value, cancelled: value.cancelled + 1 })); addActivity({ time: 'الآن', title: payload.mode === 'CANCEL' ? `تم إلغاء موعد ${patientName}` : `تمت إعادة جدولة ${patientName}`, details: [`السبب: ${payload.reason}`, 'بواسطة سارة محمد — Reception'], tone: 'alert' }); setNotice(payload.mode === 'CANCEL' ? 'تم إلغاء الموعد مع حفظ السبب في السجل' : 'تمت إعادة الجدولة مع الاحتفاظ بالموعد السابق'); setChangeTarget(null) }
  const checkInFromSearch = (appointment: TodayAppointment) => { setAppointments((items) => items.map((item) => item.id === appointment.id ? { ...item, status: 'ARRIVED', statusSince: 'الآن', administrativeTimeline: [{ time: 'الآن', title: 'وصل العيادة', detail: 'تم تسجيل الوصول بواسطة سارة محمد' }, ...(item.administrativeTimeline ?? [])] } : item)); setOverview((value) => ({ ...value, inClinic: value.inClinic + 1 })); addActivity({ time: 'الآن', title: `تم تسجيل وصول ${appointment.patientName}`, details: [`موعد ${appointment.time}`, 'بواسطة سارة محمد'], tone: 'patient' }); setNotice(`تم تسجيل وصول ${appointment.patientName}`); setArrivalQuery('') }
  const notifyMockAction = (label: string) => setNotice(`${label} — إجراء تجريبي في الواجهة فقط`)

  const actionProps = { openMenuId, setOpenMenuId, onStatusChange: updateStatus, onNoShow: setNoShowTarget, onFollowUp: (appointment: TodayAppointment) => { sendFollowUp(appointment); setNotice('تم إرسال متابعة تجريبية للكول سنتر') }, onCheckout: setCheckoutTarget, onChange: (appointment: TodayAppointment, mode: 'RESCHEDULE' | 'CANCEL') => { setChangeTarget(appointment); setChangeMode(mode) } }
  const arabicDate = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())
  if (!currentUser) return null

  return <div className="page-container" onClick={() => openMenuId && setOpenMenuId(null)}>
    <header className="flex flex-col justify-between gap-5 xl:flex-row xl:items-end"><div><p className="mb-1 text-sm font-semibold text-gold-500">صباح الخير يا {currentUser.name.split(' ')[0]}</p><h1 className="text-2xl font-bold tracking-tight text-ink-950 sm:text-3xl">استقبال اليوم</h1><div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-500"><span className="flex items-center gap-1.5"><CalendarCheck2 className="size-4" />{arabicDate}</span><span className="text-ink-300">•</span><span>{currentUser.branches[0]?.name ?? currentUser.clinic.name}</span></div></div><div className="flex flex-wrap items-center gap-3"><Button variant="secondary" size="lg" icon={<CalendarClock className="size-[18px]" />}>حجز جديد</Button><Button variant="gold" size="lg" icon={<Plus className="size-[18px]" />}>مريض بدون حجز</Button></div></header>

    {notice && <div role="status" className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-success/20 bg-success/[0.07] px-4 py-3 text-sm font-semibold text-success"><span className="flex items-center gap-2"><Check className="size-4" />{notice}</span><button type="button" onClick={() => setNotice('')} className="text-xs">إخفاء</button></div>}

    <section className="mt-7"><div className="mb-3"><h2 className="section-title">جدولنا اليوم</h2><p className="section-description">ملخص سريع لحركة اليوم الحالية.</p></div><div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8"><OperationalStat label="مواعيد اليوم" value={receptionTodaySummary.appointmentCount} icon={CalendarDays} /><OperationalStat label="في العيادة" value={overview.inClinic} icon={DoorOpen} tone="gold" /><OperationalStat label="في الانتظار" value={receptionTodaySummary.waitingCount} icon={Clock3} tone="gold" /><OperationalStat label="مع الطبيب" value={receptionTodaySummary.withDoctorsCount} icon={Stethoscope} tone="dark" /><OperationalStat label="جاهز للاستقبال" value={overview.ready} icon={CreditCard} /><OperationalStat label="اكتملوا" value={overview.completed} icon={CircleCheckBig} tone="success" /><OperationalStat label="ألغوا" value={overview.cancelled} icon={CalendarClock} tone="danger" onClick={() => setStatusFilter('CANCELLED')} /><OperationalStat label="لم يحضروا" value={noShowCount} icon={UserX} tone="danger" onClick={() => setStatusFilter('NO_SHOW')} /></div></section>
    <DoctorLoadSection onSelect={setSelectedDoctor} />
    <ArrivalSearch query={arrivalQuery} onQuery={setArrivalQuery} todayMatch={arrivalTodayMatch} knownPatient={arrivalKnownPatient} onCheckIn={checkInFromSearch} onWalkIn={(name) => { setNotice(`تم تجهيز إضافة ${name} كـ Walk-in — Mock`); setArrivalQuery('') }} onNewWalkIn={() => { setNotice('تم فتح إضافة مريض جديد + Walk-in — Mock'); setArrivalQuery('') }} />

    <section className="mt-6"><Card className="overflow-visible"><div className="rounded-t-2xl border-b border-black/[0.06] p-5 sm:p-6"><div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-end"><div><div className="flex flex-wrap items-center gap-2"><h2 className="section-title">{statusFilter === 'CANCELLED' ? 'المواعيد الملغاة اليوم' : statusFilter === 'NO_SHOW' ? 'مواعيد لم تحضر اليوم' : 'المرضى داخل العيادة'}</h2><Badge tone="neutral">{filteredAppointments.length} ظاهر</Badge><span className="inline-flex items-center gap-1.5 rounded-full bg-gold-400/[0.12] px-2.5 py-1 text-[11px] font-semibold text-gold-500"><PhoneForwarded className="size-3" />{followUpCount} للمتابعة</span>{['CANCELLED', 'NO_SHOW'].includes(statusFilter) && <button type="button" onClick={() => setStatusFilter('ALL')} className="text-xs font-semibold text-info">العودة للموجودين داخل العيادة</button>}</div><p className="section-description">الحالات النشطة فقط: وصل، ينتظر، مع الطبيب، أو جاهز للاستقبال.</p></div><div className="w-full xl:max-w-md"><Input search aria-label="البحث في المرضى داخل العيادة" placeholder="ابحثي بالاسم، رقم الملف أو الموبايل..." value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} /></div></div>
      <div className="scrollbar-subtle mt-5 flex gap-2 overflow-x-auto pb-1">{filterOptions.map((filter) => <button key={filter.value} type="button" onClick={() => setStatusFilter(filter.value)} className={cn('focus-ring min-h-9 shrink-0 rounded-lg px-3.5 text-xs font-semibold transition', statusFilter === filter.value ? 'bg-ink-950 text-white' : 'border border-black/[0.07] bg-white text-ink-500 hover:text-ink-950')}>{filter.label}</button>)}</div></div>
      {filteredAppointments.length ? <><AppointmentTable appointments={filteredAppointments} onOpen={(appointment) => setSelectedId(appointment.id)} {...actionProps} /><AppointmentCards appointments={filteredAppointments} onOpen={(appointment) => setSelectedId(appointment.id)} {...actionProps} /></> : <div className="grid place-items-center px-5 py-16 text-center"><span className="grid size-14 place-items-center rounded-2xl bg-ink-950/[0.05] text-ink-500"><UserRoundSearch className="size-6" /></span><h3 className="mt-4 font-semibold text-ink-950">لا توجد نتائج مطابقة</h3><p className="mt-2 text-sm text-ink-500">جرّبي اسمًا مختلفًا أو غيّري فلتر الحالة.</p></div>}
    </Card></section>
    <section className="mt-6"><div className="mb-3"><h2 className="section-title">ملخص اليوم</h2><p className="section-description">معلومات مالية مختصرة؛ التفاصيل داخل الحسابات.</p></div><FinancialStrip /></section>
    <ActivityFeed events={activities} />
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-500"><span className="inline-flex items-center gap-1.5"><Coins className="size-3.5 text-gold-500" />الأرقام والإجراءات بيانات تجريبية</span><span>آخر تحديث منذ أقل من دقيقة</span></div>

    <PatientDrawer appointment={selectedAppointment} onClose={() => setSelectedId(null)} onCheckIn={(appointment) => { updateStatus(appointment.id, 'ARRIVED'); setSelectedId(null) }} onCollect={(appointment) => { setSelectedId(null); if (appointment.status === 'READY_FOR_CHECKOUT') setCheckoutTarget(appointment); else notifyMockAction('فتح التحصيل') }} onReschedule={(appointment) => { setSelectedId(null); setChangeTarget(appointment); setChangeMode('RESCHEDULE') }} onNoShow={(appointment) => { setSelectedId(null); setNoShowTarget(appointment) }} />
    <NoShowDialog appointment={noShowTarget} onClose={() => setNoShowTarget(null)} onConfirm={confirmNoShow} />
    <CheckoutDialog appointment={checkoutTarget} onClose={() => setCheckoutTarget(null)} onComplete={completeCheckout} />
    <AppointmentChangeDialog appointment={changeTarget} mode={changeMode} onClose={() => setChangeTarget(null)} onConfirm={confirmChange} />
    <DoctorScheduleDrawer doctor={selectedDoctor} onClose={() => setSelectedDoctor(null)} onBook={(doctor, time) => { setNotice(`تم اختيار ${time} مع ${doctor.name} لحجز موعد — Mock`); setSelectedDoctor(null) }} />
  </div>
}
