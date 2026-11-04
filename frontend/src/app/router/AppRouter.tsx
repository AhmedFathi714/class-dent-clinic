import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { RequirePermission } from '../../features/auth/guards/RequirePermission'
import { RequireAuth } from '../../features/auth/guards/RequireAuth'
import { LoginPage } from '../../features/auth/pages/LoginPage'
import { ForgotPasswordPage } from '../../features/auth/pages/ForgotPasswordPage'
import { SetPasswordPage } from '../../features/auth/pages/SetPasswordPage'
import { ChangePasswordPage } from '../../features/auth/pages/ChangePasswordPage'
import { UnauthorizedPage } from '../../features/auth/pages/UnauthorizedPage'
import { AppShell } from '../layout/AppShell'
import { useAuth } from '../../features/auth/hooks/useAuth'
import { defaultWorkspace } from '../../features/auth/model/workspaceRouting'

const ReceptionAccountsPage=lazy(()=>import('../../features/reception/pages/ReceptionAccountsPage').then(module=>({default:module.ReceptionAccountsPage})))
const ReceptionAppointmentsPage=lazy(()=>import('../../features/reception/pages/ReceptionAppointmentsPage').then(module=>({default:module.ReceptionAppointmentsPage})))
const ReceptionTodayWorkspacePage=lazy(()=>import('../../features/reception/pages/ReceptionTodayWorkspacePage').then(module=>({default:module.ReceptionTodayWorkspacePage})))
const PatientsPage=lazy(()=>import('../../features/patients/pages/PatientsPage').then(module=>({default:module.PatientsPage})))
const PatientProfilePage=lazy(()=>import('../../features/patients/pages/PatientProfilePage').then(module=>({default:module.PatientProfilePage})))
const TeamPage=lazy(()=>import('../../features/team/pages/TeamPage').then(module=>({default:module.TeamPage})))
const TeamProfilePage=lazy(()=>import('../../features/team/pages/TeamProfilePage').then(module=>({default:module.TeamProfilePage})))
const DoctorWorklistPage=lazy(()=>import('../../features/clinical/pages/DoctorWorklistPage').then(module=>({default:module.DoctorWorklistPage})))
const DoctorVisitPage=lazy(()=>import('../../features/clinical/pages/DoctorVisitPage').then(module=>({default:module.DoctorVisitPage})))
const OrthodonticCasePage=lazy(()=>import('../../features/clinical/pages/OrthodonticCasePage').then(module=>({default:module.OrthodonticCasePage})))
const OwnerDashboardPage=lazy(()=>import('../../features/operations/pages/OwnerDashboardPage').then(module=>({default:module.OwnerDashboardPage})))
const OwnerDoctorTodayPage=lazy(()=>import('../../features/operations/pages/OwnerDoctorTodayPage').then(module=>({default:module.OwnerDoctorTodayPage})))
const WorkCenterPage=lazy(()=>import('../../features/operations/pages/WorkCenterPage').then(module=>({default:module.WorkCenterPage})))
const CallCenterWorkspacePage=lazy(()=>import('../../features/call-center/pages/CallCenterWorkspacePage').then(module=>({default:module.CallCenterWorkspacePage})))
const CallCenterSchedulePage=lazy(()=>import('../../features/call-center/pages/CallCenterSchedulePage').then(module=>({default:module.CallCenterSchedulePage})))
const CallCenterAppointmentsPage=lazy(()=>import('../../features/call-center/pages/CallCenterAppointmentsPage').then(module=>({default:module.CallCenterAppointmentsPage})))
const BookingWorkspacePage=lazy(()=>import('../../features/call-center/pages/BookingWorkspacePage').then(module=>({default:module.BookingWorkspacePage})))
const WaitlistPage=lazy(()=>import('../../features/call-center/pages/WaitlistPage').then(module=>({default:module.WaitlistPage})))
const CallCenterPatientsPage=lazy(()=>import('../../features/call-center/pages/CallCenterPatientsPage').then(module=>({default:module.CallCenterPatientsPage})))
const CallCenterLeadsPage=lazy(()=>import('../../features/call-center/pages/CallCenterLeadsPage').then(module=>({default:module.CallCenterLeadsPage})))
const DoctorSchedulePage=lazy(()=>import('../../features/clinical/pages/DoctorSchedulePage').then(module=>({default:module.DoctorSchedulePage})))
const InventoryPage=lazy(()=>import('../../features/inventory/pages/InventoryPage').then(module=>({default:module.InventoryPage})))
const DailySuppliesPage=lazy(()=>import('../../features/inventory/pages/DailySuppliesPage').then(module=>({default:module.DailySuppliesPage})))
const SuppliersPage=lazy(()=>import('../../features/suppliers/pages/SuppliersPage').then(module=>({default:module.SuppliersPage})))
const CompensationPage=lazy(()=>import('../../features/team/pages/CompensationPage').then(module=>({default:module.CompensationPage})))
const ReportsPage=lazy(()=>import('../../features/reports/ReportsPage').then(module=>({default:module.ReportsPage})))
const FinanceViewerPage=lazy(()=>import('../../features/finance-viewer/pages/FinanceViewerPage').then(module=>({default:module.FinanceViewerPage})))
const SettingsPage=lazy(()=>import('../../features/settings/SettingsPage').then(module=>({default:module.SettingsPage})))
const DoctorsPage=lazy(()=>import('../../features/doctors/pages/DoctorsPage').then(module=>({default:module.DoctorsPage})))
const PatientDocumentPrintPage=lazy(()=>import('../../features/patients/pages/PatientDocumentPrintPage').then(module=>({default:module.PatientDocumentPrintPage})))
const PatientActionPage=lazy(()=>import('../../features/patients/pages/PatientActionPage').then(module=>({default:module.PatientActionPage})))


function DefaultWorkspaceRoute() {
  const { currentUser } = useAuth()
  return <Navigate to={defaultWorkspace(currentUser?.permissions ?? [])} replace />
}

function LegacyDoctorTodayRoute() {
  const { doctorId } = useParams()
  return <Navigate to={doctorId ? `/doctors/${doctorId}` : '/doctors'} replace />
}

export function AppRouter() {
  return (
    <Suspense fallback={<div className="grid min-h-screen place-items-center bg-warm-white text-sm font-bold text-ink-500">جاري تحميل مساحة العمل…</div>}><Routes>
      <Route path="login" element={<LoginPage />} />
      <Route path="forgot-password" element={<ForgotPasswordPage />} />
      <Route path="reset-password" element={<SetPasswordPage mode="reset" />} />
      <Route path="accept-invitation" element={<SetPasswordPage mode="invitation" />} />
      <Route path="patient-action/:token" element={<PatientActionPage />} />
      <Route path="patients/:patientId/print" element={<RequireAuth><PatientDocumentPrintPage /></RequireAuth>} />
      <Route element={<RequireAuth><AppShell /></RequireAuth>}>
        <Route index element={<DefaultWorkspaceRoute />} />
        <Route path="dashboard" element={<RequirePermission permissions={['reports.view']}><OwnerDashboardPage /></RequirePermission>} />
        <Route path="operations/work-center" element={<RequirePermission permissions={['operations.work.view']}><WorkCenterPage /></RequirePermission>} />
        <Route path="doctors" element={<RequirePermission permissions={['doctors.view']}><DoctorsPage /></RequirePermission>} />
        <Route path="doctors/:doctorId" element={<RequirePermission permissions={['doctor_schedules.view', 'appointments.view']} requireAll><OwnerDoctorTodayPage /></RequirePermission>} />
        <Route path="doctors/:doctorId/today" element={<LegacyDoctorTodayRoute />} />
        <Route path="unauthorized" element={<UnauthorizedPage />} />
        <Route path="account/change-password" element={<ChangePasswordPage />} />
        <Route path="reception/today" element={<RequirePermission permissions={['appointments.view', 'appointments.check_in']} requireAll><ReceptionTodayWorkspacePage /></RequirePermission>} />
        <Route path="reception/appointments" element={<RequirePermission permissions={['appointments.view', 'appointments.create']} requireAll><ReceptionAppointmentsPage /></RequirePermission>} />
        <Route path="reception/patients" element={<Navigate to="/patients" replace />} />
        <Route path="reception/accounts" element={<RequirePermission permissions={['payments.view', 'expenses.view', 'cash_day.view', 'finance.payment.create', 'finance.expense.create']}><ReceptionAccountsPage /></RequirePermission>} />
        <Route path="reception/daily-closing" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="patients" element={<RequirePermission permissions={['patients.search']}><PatientsPage /></RequirePermission>} />
        <Route path="patients/:patientId" element={<RequirePermission permissions={['patients.view']}><PatientProfilePage /></RequirePermission>} />
        <Route path="appointments" element={<Navigate to="/reception/appointments" replace />} />
        <Route path="finance/payments" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="finance/expenses" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="finance/daily" element={<Navigate to="/reception/accounts" replace />} />
        <Route path="call-center" element={<RequirePermission permissions={['followups.manage', 'appointments.create']} requireAll><CallCenterWorkspacePage /></RequirePermission>} />
        <Route path="call-center/appointments" element={<RequirePermission permissions={['appointments.view']}><CallCenterAppointmentsPage /></RequirePermission>} />
        <Route path="call-center/followups" element={<RequirePermission permissions={['followups.manage']}><CallCenterWorkspacePage view="followups" /></RequirePermission>} />
        <Route path="call-center/confirmations" element={<RequirePermission permissions={['appointments.communication.manage']}><CallCenterWorkspacePage view="confirmations" /></RequirePermission>} />
        <Route path="call-center/patients" element={<RequirePermission permissions={['patients.view', 'patients.search']} requireAll><CallCenterPatientsPage /></RequirePermission>} />
        <Route path="call-center/leads" element={<RequirePermission permissions={['leads.view']}><CallCenterLeadsPage /></RequirePermission>} />
        <Route path="call-center/booking" element={<RequirePermission permissions={['appointments.create']}><BookingWorkspacePage /></RequirePermission>} />
        <Route path="call-center/waitlist" element={<RequirePermission permissions={['waitlist.view']}><WaitlistPage /></RequirePermission>} />
        <Route path="call-center/schedule" element={<RequirePermission permissions={['doctor_schedules.view']}><CallCenterSchedulePage /></RequirePermission>} />
        <Route path="doctor" element={<RequirePermission permissions={['visits.view', 'visits.start']} requireAll><DoctorWorklistPage /></RequirePermission>} />
        <Route path="doctor/appointments/:appointmentId" element={<RequirePermission permissions={['visits.view']}><DoctorVisitPage /></RequirePermission>} />
        <Route path="doctor/orthodontics/:appointmentId" element={<RequirePermission permissions={['visits.view']}><OrthodonticCasePage /></RequirePermission>} />
        <Route path="doctor/schedule" element={<RequirePermission permissions={['doctor_schedules.view_own']}><DoctorSchedulePage /></RequirePermission>} />
        <Route path="clinical" element={<Navigate to="/doctor" replace />} />
        <Route path="clinical/appointments/:appointmentId" element={<RequirePermission permissions={['visits.view']}><DoctorVisitPage /></RequirePermission>} />
        <Route path="inventory" element={<RequirePermission permissions={['inventory.view']}><InventoryPage /></RequirePermission>} />
        <Route path="inventory/daily-supplies" element={<RequirePermission permissions={['inventory.request']}><DailySuppliesPage /></RequirePermission>} />
        <Route path="suppliers" element={<RequirePermission permissions={['suppliers.view']}><SuppliersPage /></RequirePermission>} />
        <Route path="reports" element={<RequirePermission permissions={['reports.view']}><ReportsPage /></RequirePermission>} />
        <Route path="finance/viewer" element={<RequirePermission permissions={['finance.viewer.read']}><FinanceViewerPage /></RequirePermission>} />
        <Route path="users" element={<Navigate to="/team" replace />} />
        <Route path="team" element={<RequirePermission permissions={['employees.view']}><TeamPage /></RequirePermission>} />
        <Route path="team/:employeeId" element={<RequirePermission permissions={['employees.view']}><TeamProfilePage /></RequirePermission>} />
        <Route path="compensation" element={<RequirePermission permissions={['compensation.view']}><CompensationPage /></RequirePermission>} />
        <Route path="permissions" element={<Navigate to="/settings?tab=permissions" replace />} />
        <Route path="settings" element={<RequirePermission permissions={['settings.manage']}><SettingsPage /></RequirePermission>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes></Suspense>
  )
}
