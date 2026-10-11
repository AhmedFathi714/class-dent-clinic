import { Navigate, Route, Routes } from 'react-router-dom'
import { RequirePermission } from '../../features/auth/guards/RequirePermission'
import { RequireAuth } from '../../features/auth/guards/RequireAuth'
import { LoginPage } from '../../features/auth/pages/LoginPage'
import { ForgotPasswordPage } from '../../features/auth/pages/ForgotPasswordPage'
import { SetPasswordPage } from '../../features/auth/pages/SetPasswordPage'
import { ChangePasswordPage } from '../../features/auth/pages/ChangePasswordPage'
import { EmployeeAccountsPage } from '../../features/auth/pages/EmployeeAccountsPage'
import { UnauthorizedPage } from '../../features/auth/pages/UnauthorizedPage'
import type { Permission } from '../../shared/types/auth'
import { AppShell } from '../layout/AppShell'
import { useAuth } from '../../features/auth/hooks/useAuth'
import { ModulePlaceholderPage } from './ModulePlaceholderPage'

interface ProtectedModuleRouteProps {
  title: string
  permissions: Permission[]
}

function ProtectedModuleRoute({ title, permissions }: ProtectedModuleRouteProps) {
  return (
    <RequirePermission permissions={permissions}>
      <ModulePlaceholderPage title={title} />
    </RequirePermission>
  )
}

function DefaultWorkspaceRoute() {
  const { can } = useAuth()
  return <Navigate to={can('appointments.view') ? '/reception/today' : '/unauthorized'} replace />
}

export function AppRouter() {
  return (
    <Routes>
      <Route path="login" element={<LoginPage />} />
      <Route path="forgot-password" element={<ForgotPasswordPage />} />
      <Route path="reset-password" element={<SetPasswordPage mode="reset" />} />
      <Route path="accept-invitation" element={<SetPasswordPage mode="invitation" />} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={<DefaultWorkspaceRoute />} />
        <Route path="dashboard" element={<ProtectedModuleRoute title="الرئيسية" permissions={['reports.view']} />} />
        <Route path="unauthorized" element={<UnauthorizedPage />} />
        <Route path="account/change-password" element={<ChangePasswordPage />} />
        <Route path="reception/today" element={<ProtectedModuleRoute title="استقبال اليوم" permissions={['appointments.view']} />} />
        <Route path="reception/appointments" element={<ProtectedModuleRoute title="الحجوزات" permissions={['appointments.view', 'appointments.create']} />} />
        <Route path="reception/patients" element={<ProtectedModuleRoute title="المرضى" permissions={['patients.view', 'patients.search']} />} />
        <Route path="reception/accounts" element={<ProtectedModuleRoute title="الحسابات" permissions={['finance.payment.create', 'finance.expense.create']} />} />
        <Route path="reception/daily-closing" element={<ProtectedModuleRoute title="اليومية" permissions={['finance.today.view']} />} />
        <Route path="patients" element={<Navigate to="/reception/patients" replace />} />
        <Route path="appointments" element={<Navigate to="/reception/appointments" replace />} />
        <Route path="finance/payments" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="finance/expenses" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="finance/daily" element={<Navigate to="/reception/daily-closing" replace />} />
        <Route path="call-center" element={<ProtectedModuleRoute title="خدمة العملاء" permissions={['followups.manage']} />} />
        <Route path="clinical" element={<ProtectedModuleRoute title="العيادة" permissions={['clinical.visit.view', 'clinical.visit.create']} />} />
        <Route path="inventory" element={<ProtectedModuleRoute title="المخزون" permissions={['inventory.view']} />} />
        <Route path="reports" element={<ProtectedModuleRoute title="التقارير" permissions={['reports.view']} />} />
        <Route path="users" element={<RequirePermission permissions={['users.manage']}><EmployeeAccountsPage /></RequirePermission>} />
        <Route path="permissions" element={<ProtectedModuleRoute title="الصلاحيات" permissions={['users.manage']} />} />
        <Route path="settings" element={<ProtectedModuleRoute title="إعدادات النظام" permissions={['settings.manage']} />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
