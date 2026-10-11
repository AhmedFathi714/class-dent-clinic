export const doctorsSchedule = [
  { name: 'د. أحمد فتحي', specialty: 'علاج وتجميل', slots: ['09:00', '10:00', '11:30', '01:00'], booked: ['09:00', '11:30'] },
  { name: 'د. مريم خالد', specialty: 'علاج جذور', slots: ['09:30', '10:30', '12:00', '02:00'], booked: ['09:30', '10:30'] },
  { name: 'د. سيف عمر', specialty: 'تقويم أسنان', slots: ['11:00', '12:30', '01:30', '03:00'], booked: ['11:00', '12:30'] },
]

export const receptionPatients = [
  { fileNumber: 'CD-1482', name: 'منى شريف', phone: '010 2154 7812', nextAppointment: 'الخميس 15 أكتوبر · 11:00 ص', lastVisit: 'اليوم · كشف ومتابعة', balance: 0 },
  { fileNumber: 'CD-2810', name: 'كريم وليد', phone: '011 5042 1938', nextAppointment: 'بعد أسبوعين', lastVisit: 'اليوم · علاج عصب', balance: 500 },
  { fileNumber: 'CD-3198', name: 'سارة عادل', phone: '010 8712 6204', nextAppointment: 'لا يوجد', lastVisit: 'مريضة جديدة', balance: 1_200 },
  { fileNumber: 'CD-2088', name: 'أحمد محمود', phone: '012 4421 7609', nextAppointment: '23 أكتوبر · 10:30 ص', lastVisit: 'اليوم · استكمال علاج عصب', balance: 2_000 },
  { fileNumber: 'CD-3541', name: 'يوسف طارق', phone: '010 6638 1145', nextAppointment: 'قيد التحديد', lastVisit: 'اليوم · استشارة تقويم', balance: 600 },
]

export const patientPayments = [
  { id: 'PAY-901', patient: 'منى شريف', fileNumber: 'CD-1482', description: 'كشف ومتابعة', amount: 600, method: 'Cash', time: '09:48 ص', createdBy: 'سارة محمد' },
  { id: 'PAY-902', patient: 'كريم وليد', fileNumber: 'CD-2810', description: 'جلسة علاج عصب', amount: 3_000, method: 'Card', time: '10:20 ص', createdBy: 'سارة محمد' },
  { id: 'PAY-903', patient: 'عمر خالد', fileNumber: 'CD-0885', description: 'متابعة تقويم', amount: 1_500, method: 'InstaPay', time: '12:44 م', createdBy: 'محمود علي' },
  { id: 'PAY-904', patient: 'ريم عصام', fileNumber: 'CD-2911', description: 'دفعة مقدمة للتركيبات', amount: 5_000, method: 'Bank Transfer', time: '01:10 م', createdBy: 'سارة محمد' },
]

export const expenses = [
  { id: 'EXP-301', category: 'مستلزمات', amount: 1_850, method: 'Cash', note: 'مواد تعقيم وكمامات', createdBy: 'سارة محمد', time: '10:15 ص' },
  { id: 'EXP-302', category: 'معمل', amount: 3_200, method: 'Bank Transfer', note: 'حساب تركيبات أسبوعي', createdBy: 'محمود علي', time: '12:05 م' },
  { id: 'EXP-303', category: 'صيانة', amount: 1_300, method: 'Cash', note: 'صيانة شفاط غرفة 2', createdBy: 'سارة محمد', time: '02:30 م' },
]

export const cashMovements = [
  { id: 'CSH-101', direction: 'IN' as const, amount: 2_000, reason: 'إضافة فكة للخزنة من المالك', createdBy: 'د. أحمد فتحي', timestamp: '08:45 ص' },
  { id: 'CSH-102', direction: 'OUT' as const, amount: 5_000, reason: 'إيداع نقدي في البنك', createdBy: 'محمود علي', timestamp: '01:30 م' },
  { id: 'CSH-103', direction: 'OUT' as const, amount: 1_000, reason: 'تحويل نقدي لفرع المهندسين', createdBy: 'د. أحمد فتحي', timestamp: '03:05 م' },
]

export const dailyClosing = {
  openingCash: 8_500,
  cashPatientPayments: 11_100,
  cashInMovements: 2_000,
  cashExpenses: 3_150,
  cashOutMovements: 6_000,
}
