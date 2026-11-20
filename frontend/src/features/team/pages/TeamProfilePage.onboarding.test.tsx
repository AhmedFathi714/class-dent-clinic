import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { TeamProfilePage } from './TeamProfilePage'
import { EmployeeFormDialog } from '../components/EmployeeFormDialog'

const state = vi.hoisted(() => ({
  status: 'INVITED', mustChangePassword: false, onboardingMethod: 'TEMPORARY_PASSWORD' as string | null, canResendInvitation: false,
  emailDeliveryMode: 'SMTP' as 'SMTP' | 'MANUAL_ONLY',
  branches: [{ id: 'branch-a', name: 'Authorized A' }],
}))
vi.mock('../../auth/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'synthetic', currentUser: { branches: state.branches }, can: (p: string) => p !== 'doctors.view' && p !== 'doctors.manage' }) }))
const reference = { emailDeliveryMode: 'SMTP' as const, branches: [{ id: 'branch-a', name: 'Authorized A' }, { id: 'branch-b', name: 'Unauthorized B' }], roles: [{ id: 'role', code: 'RECEPTION', name: 'Reception' }] }
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
  useMutation: () => ({ mutate: () => {}, isPending: false }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => queryKey[0] === 'employee' ? { data: {
    id: 'employee', fullName: 'Synthetic employee', workBranches: [reference.branches[0]], employmentStatus: 'ACTIVE',
    account: { id: 'account', username: 'synthetic', email: 'synthetic@example.invalid', name: 'Synthetic', status: state.status, mustChangePassword: state.mustChangePassword, onboardingMethod: state.onboardingMethod, canResendInvitation: state.canResendInvitation, roles: [], branches: [reference.branches[0]] },
  } } : queryKey[0] === 'account-reference' ? { data: { ...reference, emailDeliveryMode: state.emailDeliveryMode } } : { data: [] },
}))
vi.mock('../../../shared/components/ui/Dialog', () => ({ Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, DialogActions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
beforeEach(() => { state.status = 'INVITED'; state.mustChangePassword = false; state.onboardingMethod = 'TEMPORARY_PASSWORD'; state.canResendInvitation = false; state.emailDeliveryMode = 'SMTP' })
const profile = () => renderToString(<MemoryRouter><TeamProfilePage /></MemoryRouter>)

it('manual pending identity Save does not advertise or offer invitation delivery', () => {
  const html = profile()
  expect(html).toContain('حفظ التصحيح')
  expect(html).not.toContain('حفظ التصحيح وإرسال')
  expect(html).not.toContain('إعادة إرسال الدعوة')
  expect(html).toContain('بدون إرسال بريد')
})
it('issued manual credential remains editable before first password change', () => {
  state.status = 'ACTIVE'; state.mustChangePassword = true
  const html = profile()
  expect(html).toContain('اسم المستخدم المصحح')
  expect(html).not.toContain('إعادة إرسال الدعوة')
})
it('intentional invitation accounts retain a separate explicit resend action', () => {
  state.onboardingMethod = 'INVITATION'
  state.canResendInvitation = true
  expect(profile()).toContain('إعادة إرسال الدعوة')
  expect(profile()).not.toContain('حفظ التصحيح وإرسال')
})
it('only server-evidenced legacy invitations expose explicit resend; unknown intent stays closed', () => {
  state.onboardingMethod = null
  expect(profile()).not.toContain('إعادة إرسال الدعوة')
  state.canResendInvitation = true
  expect(profile()).toContain('إعادة إرسال الدعوة')
})
it('both creation branch selectors exclude branches outside the current authenticated scope', () => {
  const html = renderToString(<EmployeeFormDialog reference={reference} busy={false} feedback={null} onClose={() => {}} onSubmit={() => {}} />)
  expect(html.match(/Authorized A/g)).toHaveLength(2)
  expect(html).not.toContain('Unauthorized B')
})
it('manual-only production mode offers internal identity without requiring or advertising email delivery', () => {
  const html = renderToString(<EmployeeFormDialog reference={{ ...reference, emailDeliveryMode: 'MANUAL_ONLY' }} busy={false} feedback={null} onClose={() => {}} onSubmit={() => {}} />)
  expect(html).toContain('هوية دخول داخلية')
  expect(html).toContain('البريد الإلكتروني (اختياري)')
  expect(html).not.toContain('دعوة بالبريد الإلكتروني')
  expect(html).not.toMatch(/id="employee-email"[^>]*required/)
})
it('manual-only accounts can correct the internal username without being blocked by an email field', () => {
  state.emailDeliveryMode = 'MANUAL_ONLY'
  const html = profile()
  expect(html).toContain('اسم المستخدم المصحح')
  expect(html).not.toContain('البريد الإلكتروني المصحح')
  expect(html).not.toContain('إعادة إرسال الدعوة')
})
it('manual-only mode exposes audited temporary-password recovery after the employee chose a final password', () => {
  state.status = 'ACTIVE'
  state.mustChangePassword = false
  state.emailDeliveryMode = 'MANUAL_ONLY'
  expect(profile()).toContain('إصدار كلمة مرور مؤقتة جديدة')
  state.emailDeliveryMode = 'SMTP'
  expect(profile()).not.toContain('إصدار كلمة مرور مؤقتة جديدة')
})
it('profile account branch selector excludes out-of-scope reference data', () => {
  expect(profile()).not.toContain('Unauthorized B')
})
