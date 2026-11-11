import { SlotExceptionsPanel } from '../../journey/components/SlotExceptionsPanel'
import { ShortSlotRequest } from '../../journey/components/ShortSlotRequest'
import { useQuery } from '@tanstack/react-query'
import { CalendarRange, Clock3 } from 'lucide-react'
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi, type AppointmentPurpose, type FollowUpTask } from '../../journey/api/journeyApi'
import { appointmentPurposeDurations, appointmentPurposeLabels } from '../../journey/model/appointmentPurpose'
import { doctorApi } from '../../team/api/teamApi'
import { intervalsForDate, suggestedStarts } from '../../schedules/model/schedulePresentation'
import { bookingStateForSlot, futureBookableStarts } from '../model/scheduleBooking'

const cairoDate = (offset = 0) => {
  const value = new Date()
  value.setDate(value.getDate() + offset)
  return value.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
}

export function CallCenterSchedulePage() {
  const { accessToken, currentUser } = useAuth()
  const navigate=useNavigate()
  const location=useLocation()
  const pendingBookingState = (location.state && typeof location.state === 'object') ? location.state as Record<string, unknown> : {}
  const followUp=(pendingBookingState as {followUp?:FollowUpTask}).followUp
  const [purpose,setPurpose]=useState<AppointmentPurpose>(followUp?.bookingPurpose??(pendingBookingState as {purpose?:AppointmentPurpose}).purpose??'DENTAL_EXAM')
  const [date, setDate] = useState((pendingBookingState as {slot?:{date:string}}).slot?.date??followUp?.dueDate??cairoDate())
  const branchId = followUp?.branchId??(pendingBookingState as {slot?:{branchId:string}}).slot?.branchId??currentUser?.branches[0]?.id ?? ''
  const doctors = useQuery({ queryKey: ['call-center-schedule-doctors'], queryFn: () => doctorApi.list(accessToken!, true), enabled: Boolean(accessToken) })
  const visibleDoctors=(followUp?.specialization==='ORTHODONTICS'||followUp?.bookingPurpose==='TREATMENT_SESSION')?doctors.data?.filter(doctor=>doctor.id===followUp.preferredDoctorId):doctors.data
  const durationMinutes=purpose==='TREATMENT_SESSION'?(followUp?.suggestedDurationMinutes??0):appointmentPurposeDurations[purpose]

  return <div className="page-container pb-24 lg:pb-8"><SlotExceptionsPanel/>
    <header>
      <p className="flex items-center gap-2 text-sm font-bold text-gold-500"><CalendarRange className="size-4" />الإتاحة الفعلية</p>
      <h1 className="mt-2 text-2xl font-bold sm:text-3xl">جدول الأطباء</h1>
      <p className="mt-2 text-sm text-ink-500">عرض فقط. المواعيد المتاحة محسوبة من الجدول والاستثناءات والحجوزات القائمة.</p>
    </header>
    <div className="mt-5 grid grid-cols-2 gap-2 sm:flex">
      <label className="col-span-2 text-xs font-bold sm:w-52">غرض الموعد<select className="field mt-1 min-h-11" value={purpose} disabled={Boolean(followUp)} onChange={event=>setPurpose(event.target.value as AppointmentPurpose)}>{Object.entries(appointmentPurposeLabels).filter(([value])=>value!=='ORTHODONTIC_EXAM'||purpose==='ORTHODONTIC_EXAM').map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <Button className="min-h-11" variant={date === cairoDate() ? 'primary' : 'secondary'} onClick={() => setDate(cairoDate())}>اليوم</Button>
      <Button className="min-h-11" variant={date === cairoDate(1) ? 'primary' : 'secondary'} onClick={() => setDate(cairoDate(1))}>غدًا</Button>
      <label className="col-span-2 text-xs font-bold sm:w-52">اختيار تاريخ<input className="field mt-1 min-h-11" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
    </div>
    <p className="mt-4 text-xs font-bold text-ink-500">{followUp?.specialization==='ORTHODONTICS'?'المواعيد المعروضة للطبيب المسؤول فقط. لو مفيش إتاحة، اختار تاريخًا بديلًا لنفس الطبيب.':'الغرض والمدة والموعد المختار ينتقلوا معاك لتأكيد الحجز. الإتاحة تتراجع مرة أخرى عند الحفظ.'}</p>
    <section className="mt-5 grid gap-3 lg:grid-cols-2">
      {visibleDoctors?.map((doctor) => <DoctorAvailability key={doctor.id} doctorId={doctor.id} name={doctor.employee.fullName} specialty={doctor.specialty} date={date} branchId={branchId} branchName={currentUser?.branches.find(branch=>branch.id===branchId)?.name??'الفرع'} token={accessToken!} purpose={purpose} followUpTaskId={followUp?.id} durationMinutes={durationMinutes} onSelect={start=>navigate('/call-center/booking',{state:{...pendingBookingState,purpose,...bookingStateForSlot({doctorId:doctor.id,branchId,date,startTime:new Date(start).toLocaleTimeString('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})})}})} />)}
    </section>
    {doctors.isLoading && <p className="mt-8 text-center text-sm text-ink-500">جاري تحميل الأطباء…</p>}
  </div>
}

function DoctorAvailability({ doctorId, name, specialty, date, branchId, branchName, token,purpose,followUpTaskId,durationMinutes,onSelect }: { doctorId: string; name: string; specialty: string | null; date: string; branchId: string; branchName:string; token: string;purpose:AppointmentPurpose;followUpTaskId?:string;durationMinutes:number;onSelect:(start:string)=>void }) {
  const schedule = useQuery({ queryKey: ['call-center-doctor-schedule', doctorId, date], queryFn: () => journeyApi.doctorSchedule(token, doctorId, date), enabled: Boolean(token && doctorId && date) })
  const availability = useQuery({ queryKey: ['call-center-doctor-availability', doctorId, date, branchId, purpose, followUpTaskId], queryFn: () => journeyApi.availability(token, { doctorId, date, branchId, purpose, followUpTaskId }), enabled: Boolean(token && doctorId && date && branchId) })
  const appointments=useQuery({queryKey:['call-center-schedule-booked',doctorId,date],queryFn:()=>journeyApi.appointments(token,{date,doctorId}),enabled:Boolean(token&&doctorId&&date)})
  const dayIntervals = intervalsForDate(schedule.data?.intervals ?? [], date)
  const availableIntervals = availability.data?.intervals ?? []
  const unavailable = !dayIntervals.length && schedule.data?.exceptions.some((item) => item.exceptionType === 'UNAVAILABLE')
  return <Card className="p-5">
    <div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-bold">{name}</h2><p className="mt-1 text-xs text-ink-500">{specialty || 'طبيب أسنان'} · {branchName}</p></div><Clock3 className="size-5 text-gold-500" /></div>
    {schedule.isLoading || availability.isLoading ? <p className="mt-5 text-sm text-ink-500">جاري حساب الإتاحة…</p> : unavailable ? <p className="mt-5 rounded-xl bg-orange-50 p-3 text-sm font-bold text-orange-700">إجازة / غير متاح في التاريخ المحدد</p> : !dayIntervals.length ? <p className="mt-5 rounded-xl bg-black/5 p-3 text-sm font-bold text-ink-500">غير مجدول اليوم</p> : <><p className="mt-4 text-sm font-semibold">ساعات العمل: <bdi dir="ltr">{dayIntervals.map((item) => `${minute(item.startMinute)} — ${minute(item.endMinute)}`).join(' · ')}</bdi></p><p className="mt-1 text-xs text-ink-500">{appointmentPurposeLabels[purpose]} · {durationMinutes} دقيقة</p><div className="mt-4"><p className="text-xs font-bold text-ink-500">المواعيد المحجوزة</p><div className="mt-2 flex flex-wrap gap-2">{appointments.data?.items.filter(item=>!item.outcome).map(item=><span key={item.id} className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-bold text-rose-700">{time(item.plannedStartAt)} — محجوز · {item.patientName}</span>)}{!appointments.data?.items.filter(item=>!item.outcome).length&&<span className="text-xs text-ink-500">لا توجد حجوزات.</span>}</div></div><div className="mt-4"><p className="text-xs font-bold text-ink-500">فترات الإتاحة</p>{availableIntervals.length ? <div className="mt-2 space-y-3">{availableIntervals.map(interval=>{const starts=futureBookableStarts(suggestedStarts([interval],durationMinutes,purpose==='TREATMENT_SESSION'?1:purpose==='ORTHODONTIC_FOLLOW_UP'?15:10));return <div key={`${interval.start}-${interval.end}`} className="rounded-xl border border-success/15 bg-success/[0.045] p-3"><p className="text-sm font-bold text-success">متاح من {time(interval.start)} إلى {time(interval.end)}</p>{starts.length?<><p className="mt-2 text-[11px] font-semibold text-ink-500">مواعيد كاملة متوافقة مع مدة الزيارة</p><div className="mt-2 flex flex-wrap gap-2">{starts.slice(0,8).map(start=><button type="button" onClick={()=>onSelect(start)} key={start} className="focus-ring rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-700"><bdi dir="ltr">{time(start)} — {time(new Date(new Date(start).getTime()+durationMinutes*60_000).toISOString())}</bdi></button>)}</div></>:<p className="mt-2 text-xs text-ink-500">لا توجد بداية مستقبلية مناسبة للمدة الحالية.</p>}</div>})}</div> : <p className="mt-2 text-sm text-ink-500">لا توجد مواعيد متاحة.</p>}</div></>}
    {followUpTaskId&&availability.data?.shortIntervals?.map(interval=><ShortSlotRequest key={interval.start} token={token} taskId={followUpTaskId} start={interval.start} end={interval.end} required={durationMinutes}/>)}
  </Card>
}

const minute = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
const time = (value: string) => new Date(value).toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' })
