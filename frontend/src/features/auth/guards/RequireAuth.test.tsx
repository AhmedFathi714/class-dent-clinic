import { describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { RequireAuth } from './RequireAuth'
const auth = vi.hoisted(() => ({ currentUser: { id: 'synthetic', mustChangePassword: true }, isLoading: false, authorizationFreshness: 'FRESH', retryAuthorization: () => {} }))
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }))
vi.mock('../pages/ChangePasswordPage', () => ({ ChangePasswordPage: () => <main>mandatory-password-screen</main> }))
describe('restricted onboarding session', () => {
  it('does not mount business content even when a workspace URL is entered directly', () => {
    auth.currentUser.mustChangePassword = true
    const html = renderToString(<MemoryRouter initialEntries={['/finance']}><RequireAuth><div>private-business-data</div></RequireAuth></MemoryRouter>)
    expect(html).not.toContain('private-business-data')
    expect(html).toContain('mandatory-password-screen')
  })
  it('preserves normal authorized rendering after onboarding', () => {
    auth.currentUser.mustChangePassword = false
    expect(renderToString(<MemoryRouter><RequireAuth><div>permitted-workspace</div></RequireAuth></MemoryRouter>)).toContain('permitted-workspace')
  })
})
