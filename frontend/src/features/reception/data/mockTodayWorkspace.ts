export type AppointmentStatus =
  | 'SCHEDULED'
  | 'CONFIRMED'
  | 'ARRIVED'
  | 'WAITING'
  | 'WITH_DOCTOR'
  | 'READY_FOR_CHECKOUT'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW'

export type FinancialStatus = 'PAID' | 'PARTIAL' | 'UNPAID' | 'NO_AMOUNT_DUE'

export interface PatientFinancialSummary {
  totalDue: number
  totalPaid: number
  remaining: number
  dueToday: number
  previousBalance: number
  lastPayment: { amount: number; date: string; method: string } | null
}

export interface PatientRecentActivity {
  lastVisit: string
  lastAppointment: string
  lastPayment: string
  lastAdminNote: string
}

export interface TodayAppointment {
  id: string
  time: string
  patientName: string
  fileNumber: string
  phone: string
  doctorName: string
  visitType: string
  status: AppointmentStatus
  financial: PatientFinancialSummary
  recentActivity: PatientRecentActivity
  nextAppointment?: string
  receptionInstructions?: string[]
  administrativeTimeline?: Array<{ time: string; title: string; detail: string }>
  statusSince: string
  isFirstVisit?: boolean
  firstVisitDate?: string
  visitCount?: number
}

export interface CallCenterFollowUpTask {
  id: string
  appointmentId: string
  patientName: string
  phone: string
  followUpDate: string
  reason: string
  notes: string
  status: 'PENDING'
}

export const receptionTodaySummary = {
  appointmentCount: 24,
  inClinicCount: 8,
  waitingCount: 4,
  withDoctorsCount: 3,
  readyForCheckoutCount: 2,
  completedCount: 9,
  cancelledCount: 1,
  noShowCount: 2,
  sentToFollowUpCount: 1,
  collections: 18_500,
  expenses: 4_200,
  currentCash: 9_200,
  outstandingToday: 6_500,
}

export const doctorLoads = [
  { name: 'د. أحمد فتحي', specialty: 'تقويم وتجميل الأسنان', total: 8, waiting: 2, withDoctor: 1, ready: 1, completed: 4, noShow: 0, nearestSlot: '04:30 م', schedule: [
    { time: '09:00 ص', patient: 'منى شريف', status: 'مكتمل' }, { time: '09:45 ص', patient: 'سارة علي', status: 'مكتمل' }, { time: '10:30 ص', patient: 'أحمد محمود', status: 'مع الطبيب' }, { time: '11:15 ص', patient: null, status: 'متاح' }, { time: '12:00 م', patient: 'ندى حسام', status: 'مؤكد' }, { time: '12:45 م', patient: null, status: 'متاح' }, { time: '01:30 م', patient: 'عمر خالد', status: 'في الانتظار' },
  ] },
  { name: 'د. مريم خالد', specialty: 'علاج الجذور', total: 9, waiting: 1, withDoctor: 1, ready: 1, completed: 4, noShow: 1, nearestSlot: null, schedule: [
    { time: '09:30 ص', patient: 'كريم وليد', status: 'جاهز للاستقبال' }, { time: '10:30 ص', patient: 'أحمد محمود', status: 'مع الطبيب' }, { time: '12:00 م', patient: 'مريم سامح', status: 'لم يحضر' }, { time: '01:00 م', patient: 'هالة عادل', status: 'مؤكد' },
  ] },
  { name: 'د. سيف عمر', specialty: 'تقويم الأسنان', total: 7, waiting: 1, withDoctor: 1, ready: 0, completed: 1, noShow: 1, nearestSlot: '03:00 م', schedule: [
    { time: '11:00 ص', patient: 'يوسف طارق', status: 'وصل' }, { time: '12:30 م', patient: 'عمر خالد', status: 'في الانتظار' }, { time: '03:00 م', patient: null, status: 'متاح' },
  ] },
]

export interface TodayActivityEvent {
  id: string
  time: string
  title: string
  details: string[]
  tone: 'payment' | 'patient' | 'expense' | 'cash' | 'alert'
}

export const todayActivity: TodayActivityEvent[] = [
  { id: 'EV-1', time: '11:42', title: 'تم تحصيل 2,500 ج.م من أحمد محمد', details: ['Card', 'بواسطة سارة محمد'], tone: 'payment' },
  { id: 'EV-2', time: '11:35', title: 'أحمد محمد أصبح جاهزًا للاستقبال', details: ['د. أحمد فتحي'], tone: 'patient' },
  { id: 'EV-3', time: '11:20', title: 'تم تسجيل مصروف 850 ج.م', details: ['كهرباء · Cash', 'بواسطة سارة محمد'], tone: 'expense' },
  { id: 'EV-4', time: '11:05', title: 'مريم سامح لم تحضر', details: ['تم إرسال متابعة للكول سنتر'], tone: 'alert' },
  { id: 'EV-5', time: '10:55', title: 'كريم وليد دخل عند د. مريم', details: ['تم التحديث بواسطة الاستقبال'], tone: 'patient' },
  { id: 'EV-6', time: '10:32', title: 'تم تسجيل وصول سارة علي', details: ['موعد 10:30 ص'], tone: 'patient' },
  { id: 'EV-7', time: '10:00', title: 'تم إضافة 2,000 ج.م إلى الخزنة', details: ['السبب: فكة بداية اليوم'], tone: 'cash' },
]

export const arrivalDirectory = [
  { name: 'ريم عصام', fileNumber: 'CD-2911', phone: '010 3344 8291' },
  { name: 'هالة عادل', fileNumber: 'CD-1044', phone: '011 9021 7784' },
]

const commonActivity = {
  lastVisit: '12 سبتمبر 2026 — تنظيف وتلميع',
  lastAppointment: '12 سبتمبر 2026، 11:30 ص',
  lastPayment: '600 ج.م — نقدي — 12 سبتمبر',
  lastAdminNote: 'يفضل التواصل عبر واتساب قبل الموعد.',
}

export const todayAppointments: TodayAppointment[] = [
  {
    id: 'APT-2401', time: '09:00 ص', patientName: 'منى شريف', fileNumber: 'CD-1482', phone: '010 2154 7812', statusSince: '43 دقيقة', visitCount: 6, firstVisitDate: '12 يناير 2025',
    doctorName: 'د. أحمد فتحي', visitType: 'كشف ومتابعة', status: 'COMPLETED',
    financial: { totalDue: 3_600, totalPaid: 3_600, remaining: 0, dueToday: 600, previousBalance: 0, lastPayment: { amount: 600, date: 'اليوم، 09:48 ص', method: 'نقدي' } },
    recentActivity: commonActivity,
  },
  {
    id: 'APT-2402', time: '09:30 ص', patientName: 'كريم وليد', fileNumber: 'CD-2810', phone: '011 5042 1938', statusSince: '10 دقائق', visitCount: 4, firstVisitDate: '25 سبتمبر 2026',
    doctorName: 'د. مريم خالد', visitType: 'جلسة علاج عصب', status: 'READY_FOR_CHECKOUT',
    financial: { totalDue: 7_000, totalPaid: 4_000, remaining: 3_000, dueToday: 2_500, previousBalance: 500, lastPayment: { amount: 3_000, date: '25 سبتمبر 2026', method: 'بطاقة' } },
    recentActivity: { ...commonActivity, lastVisit: '25 سبتمبر 2026 — علاج عصب', lastPayment: '3,000 ج.م — بطاقة — 25 سبتمبر' },
    receptionInstructions: ['تم اليوم: جلسة علاج عصب', 'المطلوب تحصيله: 2,500 ج.م بالإضافة إلى الرصيد السابق', 'الخطوة القادمة: حشو دائم', 'المتابعة: بعد أسبوعين', 'مدة الموعد القادم: 45 دقيقة', 'الحجز القادم مع د. مريم خالد'],
    administrativeTimeline: [
      { time: '11:32 ص', title: 'جاهز للاستقبال', detail: 'أنهى الطبيب الزيارة وأرسل تعليمات الاستقبال' },
      { time: '10:51 ص', title: 'دخل عند د. مريم', detail: 'تم تحديث الحالة بواسطة الاستقبال' },
      { time: '10:34 ص', title: 'في الانتظار', detail: 'تمت إضافته لقائمة الانتظار' },
      { time: '10:26 ص', title: 'وصل العيادة', detail: 'تم تسجيل الوصول بواسطة سارة محمد' },
    ],
  },
  {
    id: 'APT-2403', time: '10:00 ص', patientName: 'سارة عادل', fileNumber: 'CD-3198', phone: '010 8712 6204', statusSince: '12 دقيقة', isFirstVisit: true, visitCount: 1, firstVisitDate: 'اليوم',
    doctorName: 'د. أحمد فتحي', visitType: 'تنظيف وتلميع', status: 'WAITING',
    financial: { totalDue: 1_200, totalPaid: 0, remaining: 1_200, dueToday: 1_200, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: 'لا توجد زيارة سابقة', lastPayment: 'لا توجد دفعات سابقة', lastAdminNote: 'مريضة جديدة — تم تأكيد البيانات هاتفيًا.' },
  },
  {
    id: 'APT-2404', time: '10:30 ص', patientName: 'أحمد محمود', fileNumber: 'CD-2088', phone: '012 4421 7609', statusSince: '18 دقيقة', visitCount: 5, firstVisitDate: '18 مايو 2026',
    doctorName: 'د. مريم خالد', visitType: 'استكمال علاج عصب', status: 'WITH_DOCTOR',
    financial: { totalDue: 5_000, totalPaid: 3_000, remaining: 2_000, dueToday: 2_000, previousBalance: 0, lastPayment: { amount: 1_500, date: '2 أكتوبر 2026', method: 'إنستا باي' } },
    recentActivity: { ...commonActivity, lastVisit: '2 أكتوبر 2026 — جلسة علاج عصب', lastPayment: '1,500 ج.م — إنستا باي — 2 أكتوبر' },
  },
  {
    id: 'APT-2405', time: '11:00 ص', patientName: 'يوسف طارق', fileNumber: 'CD-3541', phone: '010 6638 1145', statusSince: '4 دقائق', isFirstVisit: true, visitCount: 1, firstVisitDate: 'اليوم',
    doctorName: 'د. سيف عمر', visitType: 'استشارة تقويم', status: 'ARRIVED',
    financial: { totalDue: 600, totalPaid: 0, remaining: 600, dueToday: 600, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: 'لا توجد زيارة سابقة', lastPayment: 'لا توجد دفعات سابقة' },
  },
  {
    id: 'APT-2406', time: '11:30 ص', patientName: 'ندى حسام', fileNumber: 'CD-2264', phone: '015 7183 0426', statusSince: '—', visitCount: 2, firstVisitDate: '18 أغسطس 2026',
    doctorName: 'د. أحمد فتحي', visitType: 'حشو تجميلي', status: 'CONFIRMED',
    financial: { totalDue: 1_800, totalPaid: 0, remaining: 1_800, dueToday: 1_800, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: '18 أغسطس 2026 — كشف', lastPayment: 'لا توجد دفعات سابقة' },
  },
  {
    id: 'APT-2407', time: '12:00 م', patientName: 'مريم سامح', fileNumber: 'CD-1759', phone: '010 9251 3708', statusSince: '25 دقيقة', isFirstVisit: true, visitCount: 1, firstVisitDate: 'لم تبدأ',
    doctorName: 'د. مريم خالد', visitType: 'كشف جديد', status: 'NO_SHOW',
    financial: { totalDue: 0, totalPaid: 0, remaining: 0, dueToday: 0, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: 'لا توجد زيارة سابقة', lastPayment: 'لا توجد دفعات سابقة', lastAdminNote: 'لم ترد على اتصال تأكيد الموعد.' },
  },
  {
    id: 'APT-2408', time: '12:30 م', patientName: 'عمر خالد', fileNumber: 'CD-0885', phone: '012 7710 5542', statusSince: '7 دقائق', visitCount: 12, firstVisitDate: '3 مارس 2024',
    doctorName: 'د. سيف عمر', visitType: 'متابعة تقويم', status: 'WAITING',
    financial: { totalDue: 12_500, totalPaid: 11_500, remaining: 1_000, dueToday: 2_500, previousBalance: 0, lastPayment: { amount: 1_500, date: '15 سبتمبر 2026', method: 'تحويل بنكي' } },
    recentActivity: { ...commonActivity, lastVisit: '15 سبتمبر 2026 — متابعة تقويم', lastPayment: '1,500 ج.م — تحويل بنكي — 15 سبتمبر' },
  },
  {
    id: 'APT-2409', time: '01:00 م', patientName: 'لينا أشرف', fileNumber: 'CD-3672', phone: '011 3801 6429', statusSince: '—', visitCount: 3, firstVisitDate: '1 أكتوبر 2026',
    doctorName: 'د. أحمد فتحي', visitType: 'تركيب تاج', status: 'SCHEDULED',
    financial: { totalDue: 4_500, totalPaid: 0, remaining: 4_500, dueToday: 4_500, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: '1 أكتوبر 2026 — تحضير تاج', lastPayment: 'لا توجد دفعات سابقة' },
  },
  {
    id: 'APT-2410', time: '01:30 م', patientName: 'نورهان علي', fileNumber: 'CD-1904', phone: '010 4488 2319', statusSince: 'ساعة', visitCount: 3, firstVisitDate: '7 يونيو 2026',
    doctorName: 'د. أحمد فتحي', visitType: 'متابعة تجميل', status: 'CANCELLED',
    financial: { totalDue: 0, totalPaid: 0, remaining: 0, dueToday: 0, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: '20 سبتمبر 2026 — تبييض', lastPayment: 'لا توجد دفعات سابقة', lastAdminNote: 'المريضة طلبت الإلغاء هاتفيًا.' },
    administrativeTimeline: [{ time: '10:12 ص', title: 'تم إلغاء الموعد', detail: 'الموعد السابق: 10 أكتوبر — 01:30 م · بواسطة سارة محمد — Reception · السبب: المريضة طلبت الإلغاء' }],
  },
  {
    id: 'APT-2411', time: '02:00 م', patientName: 'محمد رامي', fileNumber: 'CD-2450', phone: '012 3309 4418', statusSince: '35 دقيقة', visitCount: 2, firstVisitDate: '14 أغسطس 2026',
    doctorName: 'د. سيف عمر', visitType: 'متابعة تقويم', status: 'NO_SHOW',
    financial: { totalDue: 0, totalPaid: 0, remaining: 0, dueToday: 0, previousBalance: 0, lastPayment: null },
    recentActivity: { ...commonActivity, lastVisit: '14 أغسطس 2026 — تركيب تقويم', lastPayment: 'لا توجد دفعات سابقة', lastAdminNote: 'لم يرد على محاولتي اتصال.' },
    administrativeTimeline: [{ time: '02:35 م', title: 'تسجيل عدم الحضور', detail: 'لم يرد · تم إرسال متابعة للكول سنتر' }],
  },
]

export function getFinancialStatus(financial: PatientFinancialSummary): FinancialStatus {
  if (financial.totalDue === 0) return 'NO_AMOUNT_DUE'
  if (financial.remaining === 0) return 'PAID'
  if (financial.totalPaid > 0) return 'PARTIAL'
  return 'UNPAID'
}
