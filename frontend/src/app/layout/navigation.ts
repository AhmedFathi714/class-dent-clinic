import {
  CalendarDays,
  CalendarCheck2,
  ChartNoAxesCombined,
  ClipboardPlus,
  ContactRound,
  Headphones,
  LayoutDashboard,
  PackageSearch,
  Landmark,
  Settings,
  Stethoscope,
  CalendarRange,
  CalendarSearch,
  Users,
  UsersRound,
  Truck,
  Banknote,
  BadgeDollarSign,
  ListTodo,
  type LucideIcon,
} from 'lucide-react'
import type { Permission, UserRole } from '../../shared/types/auth'

export interface NavigationItem {
  label: string
  path: string
  icon: LucideIcon
  permissions?: Permission[]
  allPermissions?: Permission[]
  roles?: UserRole[]
  section: 'workspace' | 'management'
}

export const NAVIGATION_ITEMS: NavigationItem[] = [
  { label: 'نظرة مالية', path: '/finance/viewer', icon: BadgeDollarSign, permissions: ['finance.viewer.read'], roles: ['FINANCE_VIEWER'], section: 'workspace' },
  { label: 'مركز العمل', path: '/operations/work-center', icon: ListTodo, permissions: ['operations.work.view'], section: 'workspace' },
  { label: 'الرئيسية', path: '/dashboard', icon: LayoutDashboard, permissions: ['reports.view'], roles: ['OWNER'], section: 'workspace' },
  { label: 'الاستقبال', path: '/reception/today', icon: CalendarCheck2, allPermissions: ['appointments.view', 'appointments.check_in'], roles: ['OWNER'], section: 'workspace' },
  {
    label: 'استقبال اليوم',
    path: '/reception/today',
    icon: CalendarCheck2,
    allPermissions: ['appointments.view', 'appointments.check_in'],
    roles: ['RECEPTION'],
    section: 'workspace',
  },
  {
    label: 'الحجوزات',
    path: '/reception/appointments',
    icon: CalendarDays,
    allPermissions: ['appointments.view', 'appointments.create'],
    roles: ['OWNER', 'RECEPTION'],
    section: 'workspace',
  },
  {
    label: 'المرضى',
    path: '/patients',
    icon: UsersRound,
    allPermissions: ['patients.view', 'patients.search'],
    roles: ['OWNER', 'RECEPTION'],
    section: 'workspace',
  },
  {
    label: 'الحسابات',
    path: '/reception/accounts',
    icon: Landmark,
    permissions: ['payments.view', 'finance.payment.create'],
    roles: ['OWNER', 'RECEPTION'],
    section: 'workspace',
  },
  {
    label: 'الكول سنتر',
    path: '/call-center',
    icon: Headphones,
    allPermissions: ['followups.manage', 'appointments.create'],
    roles: ['OWNER'],
    section: 'workspace',
  },
  { label: 'شغل اليوم', path: '/call-center', icon: Headphones, allPermissions: ['followups.manage', 'appointments.create'], roles: ['CALL_CENTER'], section: 'workspace' },
  { label: 'العملاء المحتملون', path: '/call-center/leads', icon: ContactRound, permissions: ['leads.view'], roles: ['OWNER', 'CALL_CENTER'], section: 'workspace' },
  { label: 'الحجوزات', path: '/call-center/appointments', icon: CalendarDays, permissions: ['appointments.view'], roles: ['CALL_CENTER'], section: 'workspace' },
  { label: 'التأكيدات', path: '/call-center/confirmations', icon: CalendarCheck2, permissions: ['appointments.communication.manage'], roles: ['CALL_CENTER', 'CONFIRMATION_AGENT'], section: 'workspace' },
  { label: 'المتابعات', path: '/call-center/followups', icon: ContactRound, permissions: ['followups.manage'], roles: ['CALL_CENTER'], section: 'workspace' },
  { label: 'انتظار موعد', path: '/call-center/waitlist', icon: CalendarSearch, permissions: ['waitlist.view'], roles: ['CALL_CENTER'], section: 'workspace' },
  { label: 'جدول الأطباء', path: '/call-center/schedule', icon: CalendarRange, permissions: ['doctor_schedules.view'], roles: ['CALL_CENTER'], section: 'workspace' },
  {
    label: 'مرضاي اليوم',
    path: '/doctor',
    icon: Stethoscope,
    allPermissions: ['visits.view', 'visits.start'],
    roles: ['DOCTOR'],
    section: 'workspace',
  },
  { label: 'جدولي', path: '/doctor/schedule', icon: CalendarRange, permissions: ['doctor_schedules.view_own'], roles: ['DOCTOR'], section: 'workspace' },
  { label:'مستلزمات اليوم',path:'/inventory/daily-supplies',icon:PackageSearch,permissions:['inventory.request'],roles:['OWNER','RECEPTION'],section:'workspace'},
  { label: 'الأطباء', path: '/doctors', icon: Stethoscope, permissions: ['doctors.view'], roles: ['OWNER'], section: 'workspace' },
  {
    label: 'المخزون',
    path: '/inventory',
    icon: PackageSearch,
    permissions: ['inventory.view'],
    roles: ['OWNER'], section: 'workspace',
  },
  { label: 'الموردون', path: '/suppliers', icon: Truck, permissions: ['suppliers.view'], roles: ['OWNER'], section: 'management' },
  {
    label: 'التقارير',
    path: '/reports',
    icon: ChartNoAxesCombined,
    permissions: ['reports.view'],
    roles: ['OWNER'], section: 'management',
  },
  {
    label: 'الفريق',
    path: '/team',
    icon: Users,
    permissions: ['employees.view'],
    roles: ['OWNER'], section: 'management',
  },
  { label: 'الرواتب', path: '/compensation', icon: Banknote, permissions: ['compensation.view'], roles: ['OWNER'], section: 'management' },
  {
    label: 'إعدادات النظام',
    path: '/settings',
    icon: Settings,
    permissions: ['settings.manage'],
    roles: ['OWNER'], section: 'management',
  },
]

export const MODULE_ICONS = {
  auth: ContactRound,
  clinical: ClipboardPlus,
}
