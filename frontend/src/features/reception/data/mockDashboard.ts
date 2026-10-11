export type TransactionType = 'revenue' | 'expense'
export type PaymentMethod = 'كاش' | 'بطاقة' | 'InstaPay' | 'تحويل بنكي'

export interface ReceptionTransaction {
  id: string
  patientName: string
  patientFile?: string
  description: string
  type: TransactionType
  paymentMethod: PaymentMethod
  time: string
  amount: number
}

export interface PaymentBreakdownItem {
  method: PaymentMethod
  amount: number
  percentage: number
  colorClass: string
}

export const dashboardSummary = {
  revenue: 46_850,
  expenses: 6_350,
  net: 40_500,
  openingCash: 3_200,
  currentCash: 15_250,
  transactionCount: 38,
}

export const paymentBreakdown: PaymentBreakdownItem[] = [
  { method: 'كاش', amount: 18_400, percentage: 39.3, colorClass: 'bg-ink-950' },
  { method: 'بطاقة', amount: 15_250, percentage: 32.6, colorClass: 'bg-gold-400' },
  { method: 'InstaPay', amount: 8_200, percentage: 17.5, colorClass: 'bg-success' },
  { method: 'تحويل بنكي', amount: 5_000, percentage: 10.6, colorClass: 'bg-info' },
]

export const recentTransactions: ReceptionTransaction[] = [
  {
    id: 'TX-1054',
    patientName: 'ياسمين أشرف',
    patientFile: 'CD-3412',
    description: 'دفعة زراعة أسنان',
    type: 'revenue',
    paymentMethod: 'بطاقة',
    time: '02:18 م',
    amount: 8_500,
  },
  {
    id: 'TX-1053',
    patientName: 'أحمد محمود',
    patientFile: 'CD-2088',
    description: 'جلسة علاج عصب',
    type: 'revenue',
    paymentMethod: 'كاش',
    time: '01:42 م',
    amount: 3_500,
  },
  {
    id: 'TX-1052',
    patientName: 'مصاريف العيادة',
    description: 'مستلزمات طبية',
    type: 'expense',
    paymentMethod: 'كاش',
    time: '12:55 م',
    amount: 1_850,
  },
  {
    id: 'TX-1051',
    patientName: 'نورهان سامي',
    patientFile: 'CD-1973',
    description: 'تنظيف وتلميع',
    type: 'revenue',
    paymentMethod: 'InstaPay',
    time: '12:22 م',
    amount: 1_200,
  },
  {
    id: 'TX-1050',
    patientName: 'سلمى عادل',
    patientFile: 'CD-3206',
    description: 'دفعة تقويم',
    type: 'revenue',
    paymentMethod: 'تحويل بنكي',
    time: '11:36 ص',
    amount: 5_000,
  },
  {
    id: 'TX-1049',
    patientName: 'مصاريف العيادة',
    description: 'صيانة جهاز تعقيم',
    type: 'expense',
    paymentMethod: 'كاش',
    time: '10:48 ص',
    amount: 2_000,
  },
]
