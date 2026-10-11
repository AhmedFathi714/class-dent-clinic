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
  Users,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import type { Permission } from '../../shared/types/auth'

export interface NavigationItem {
  label: string
  path: string
  icon: LucideIcon
  permissions?: Permission[]
  section: 'workspace' | 'management'
}

export const NAVIGATION_ITEMS: NavigationItem[] = [
  { label: 'الرئيسية', path: '/dashboard', icon: LayoutDashboard, permissions: ['reports.view'], section: 'workspace' },
  {
    label: 'استقبال اليوم',
    path: '/reception/today',
    icon: CalendarCheck2,
    permissions: ['appointments.view'],
    section: 'workspace',
  },
  {
    label: 'الحجوزات',
    path: '/reception/appointments',
    icon: CalendarDays,
    permissions: ['appointments.view', 'appointments.create'],
    section: 'workspace',
  },
  {
    label: 'المرضى',
    path: '/reception/patients',
    icon: UsersRound,
    permissions: ['patients.view', 'patients.search', 'patients.view_clinical'],
    section: 'workspace',
  },
  {
    label: 'الحسابات',
    path: '/reception/accounts',
    icon: Landmark,
    permissions: ['finance.payment.create', 'finance.expense.create'],
    section: 'workspace',
  },
  {
    label: 'خدمة العملاء',
    path: '/call-center',
    icon: Headphones,
    permissions: ['followups.manage'],
    section: 'workspace',
  },
  {
    label: 'العيادة',
    path: '/clinical',
    icon: Stethoscope,
    permissions: ['clinical.visit.view', 'clinical.visit.create'],
    section: 'workspace',
  },
  {
    label: 'المخزون',
    path: '/inventory',
    icon: PackageSearch,
    permissions: ['inventory.view'],
    section: 'workspace',
  },
  {
    label: 'التقارير',
    path: '/reports',
    icon: ChartNoAxesCombined,
    permissions: ['reports.view'],
    section: 'management',
  },
  {
    label: 'المستخدمون',
    path: '/users',
    icon: Users,
    permissions: ['users.manage'],
    section: 'management',
  },
  {
    label: 'الصلاحيات',
    path: '/permissions',
    icon: ContactRound,
    permissions: ['users.manage'],
    section: 'management',
  },
  {
    label: 'إعدادات النظام',
    path: '/settings',
    icon: Settings,
    permissions: ['settings.manage'],
    section: 'management',
  },
]

export const MODULE_ICONS = {
  auth: ContactRound,
  clinical: ClipboardPlus,
}
