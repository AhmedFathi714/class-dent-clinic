import { describe, expect, it } from 'vitest'
import { defaultWorkspace, workspaceAfterAuthorizationTransition } from './workspaceRouting'

describe('defaultWorkspace',()=>{
  it('lands Owner on the system dashboard',()=>expect(defaultWorkspace(['reports.view','appointments.view'])).toBe('/dashboard'))
  it('lands Reception on Reception Today',()=>expect(defaultWorkspace(['appointments.view','appointments.check_in'])).toBe('/reception/today'))
  it('lands Call Center on its workspace',()=>expect(defaultWorkspace(['followups.manage','appointments.create'])).toBe('/call-center'))
  it('lands Confirmation Agent on the canonical Call Center confirmation section',()=>expect(defaultWorkspace(['appointments.view','appointments.communication.manage'])).toBe('/call-center?section=confirmations'))
  it('lands Doctor on the Doctor workspace',()=>expect(defaultWorkspace(['visits.view','visits.start'])).toBe('/doctor'))
  it('lands Finance Viewer on the dedicated read-only workspace',()=>expect(defaultWorkspace(['finance.viewer.read'])).toBe('/finance/viewer'))
})

describe('workspaceAfterAuthorizationTransition', () => {
  it('routes a verified role change to the newly authorized workspace', () => {
    expect(workspaceAfterAuthorizationTransition(
      'user|clinic|branch-a|RECEPTION|appointments.check_in',
      'user|clinic|branch-a|CONFIRMATION_AGENT|appointments.communication.manage',
      ['appointments.communication.manage'],
    )).toBe('/call-center?section=confirmations')
  })

  it('does not redirect while the verified authorization scope is unchanged', () => {
    expect(workspaceAfterAuthorizationTransition(
      'user|clinic|branch-a|RECEPTION|appointments.check_in',
      'user|clinic|branch-a|RECEPTION|appointments.check_in',
      ['appointments.view', 'appointments.check_in'],
    )).toBeNull()
  })

  it('fails closed when the changed scope has no authorized landing page', () => {
    expect(workspaceAfterAuthorizationTransition(
      'user|clinic|branch-a|RECEPTION|appointments.check_in',
      'user|clinic||UNKNOWN|',
      [],
    )).toBe('/unauthorized')
  })
})
