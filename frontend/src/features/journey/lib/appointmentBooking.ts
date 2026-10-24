import type { Appointment } from '../api/journeyApi'

export function isActiveFutureAppointment(appointment: Appointment, now = Date.now()) {
  return appointment.outcome === null
    && appointment.journeyState !== 'COMPLETED'
    && new Date(appointment.plannedStartAt).getTime() > now
}

const cairoParts = (value: string) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date(value)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]))

export function slotFitsAvailableInterval(date: string, time: string, durationMinutes: number, intervals: Array<{ start: string; end: string }>) {
  const [hour, minute] = time.split(':').map(Number)
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || durationMinutes <= 0) return false
  const selectedStart = hour * 60 + minute
  const selectedEnd = selectedStart + durationMinutes
  return intervals.some(interval => {
    const start = cairoParts(interval.start); const end = cairoParts(interval.end)
    const startDate = `${start.year}-${start.month}-${start.day}`; const endDate = `${end.year}-${end.month}-${end.day}`
    const intervalStart = Number(start.hour) * 60 + Number(start.minute); const intervalEnd = Number(end.hour) * 60 + Number(end.minute)
    return startDate === date && endDate === date && selectedStart >= intervalStart && selectedEnd <= intervalEnd
  })
}

const appointmentErrorMessages: Record<string, string> = {
  APPOINTMENT_TIME_CONFLICT: 'الوقت اتاخد بالفعل. حدّث الإتاحة واختر وقتًا آخر.',
  APPOINTMENT_TIME_UNAVAILABLE: 'الوقت المختار خارج جدول إتاحة الطبيب.',
  APPOINTMENT_VERSION_CONFLICT: 'الموعد اتغيّر من مستخدم آخر. حدّث البيانات قبل إعادة المحاولة.',
  APPOINTMENT_NOT_RESCHEDULABLE: 'حالة الموعد الحالية لا تسمح بإعادة الجدولة.',
  DOCTOR_INACTIVE: 'الطبيب غير متاح للحجز حاليًا.',
  DOCTOR_BRANCH_NOT_ASSIGNED: 'الطبيب غير مخصص للفرع المختار.',
  WAITLIST_DATE_OUTSIDE_WINDOW: 'التاريخ خارج النطاق المعتمد لطلب قائمة الانتظار.',
  FOLLOW_UP_NOT_BOOKABLE: 'بيانات الموعد لا تطابق طلب المتابعة الحالي.',
  ORTHODONTIC_DOCTOR_CONTINUITY_REQUIRED: 'متابعة التقويم يجب أن تظل مع الطبيب المسؤول عن الحالة.',
}

export function appointmentErrorMessage(code: string, fallback: string) {
  return appointmentErrorMessages[code] ?? fallback
}
