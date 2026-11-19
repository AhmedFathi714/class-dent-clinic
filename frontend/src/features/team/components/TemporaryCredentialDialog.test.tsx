import { renderToString } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { TemporaryCredentialDialog } from './TemporaryCredentialDialog'
vi.mock('../../auth/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'synthetic-token' }) }))
vi.mock('../../../shared/components/ui/Dialog', () => ({ Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
it('requires verified mailbox and protected handoff confirmation before issuance', () => {
  const html = renderToString(<TemporaryCredentialDialog account={{ id: 'synthetic', email: 'synthetic@example.invalid' }} onClose={() => {}} onUpdated={async () => {}} />)
  expect(html).toContain('تحققت من ملكية البريد الإلكتروني')
  expect(html).toContain('سأسلّمها للموظف عبر قناة خاصة')
  expect(html).toContain('سبب الإصدار')
  expect(html).toMatch(/disabled=""/)
  expect(html).not.toContain('type="password"')
})
