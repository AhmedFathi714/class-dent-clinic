import { describe, expect, it } from 'vitest'
import { availableWorkspaces, defaultWorkspace, resolveActiveWorkspace, workspaceAfterAuthorizationTransition } from './workspaceRouting'

describe('defaultWorkspace',()=>{
  it('lands Owner on the system dashboard',()=>expect(defaultWorkspace(['reports.view','appointments.view'])).toBe('/dashboard'))
  it('lands Reception on Reception Today',()=>expect(defaultWorkspace(['appointments.view','appointments.check_in'])).toBe('/reception/today'))
  it('lands Call Center on its workspace',()=>expect(defaultWorkspace(['followups.manage','appointments.create'])).toBe('/call-center'))
  it('lands Confirmation Agent on the canonical Call Center confirmation section',()=>expect(defaultWorkspace(['appointments.view','appointments.communication.manage'])).toBe('/call-center?section=confirmations'))
  it('lands Doctor on the Doctor workspace',()=>expect(defaultWorkspace(['visits.view','visits.start'])).toBe('/doctor'))
  it('lands Finance Viewer on the dedicated read-only workspace',()=>expect(defaultWorkspace(['finance.viewer.read'])).toBe('/finance/viewer'))
})

describe('active workspace selection', () => {
  const receptionAndCallCenterPermissions = [
    'appointments.view',
    'appointments.check_in',
    'appointments.create',
    'followups.manage',
  ] as const

  it('offers Basmala one Reception and one Call Center workspace from the same account', () => {
    expect(availableWorkspaces(['RECEPTION', 'CALL_CENTER'], receptionAndCallCenterPermissions).map((workspace) => workspace.id)).toEqual([
      'RECEPTION',
      'CALL_CENTER',
    ])
  })

  it('retains a valid session selection but never substitutes the first role for a missing or stale multi-role choice', () => {
    expect(resolveActiveWorkspace(['RECEPTION', 'CALL_CENTER'], receptionAndCallCenterPermissions, 'CALL_CENTER')?.id).toBe('CALL_CENTER')
    expect(resolveActiveWorkspace(['RECEPTION', 'CALL_CENTER'], receptionAndCallCenterPermissions, null)).toBeNull()
    expect(resolveActiveWorkspace(['RECEPTION', 'CALL_CENTER'], receptionAndCallCenterPermissions, 'DOCTOR')).toBeNull()
  })

  it('gives a single-role user its only authorized workspace directly', () => {
    expect(resolveActiveWorkspace(['RECEPTION'], receptionAndCallCenterPermissions, null)).toMatchObject({ id: 'RECEPTION', path: '/reception/today' })
  })

  it.each([
    [['OWNER'] as const, ['reports.view'] as const, 'OWNER', '/dashboard'],
    [['DOCTOR'] as const, ['visits.view', 'visits.start'] as const, 'DOCTOR', '/doctor'],
    [['CONFIRMATION_AGENT'] as const, ['appointments.communication.manage'] as const, 'CONFIRMATION_AGENT', '/call-center?section=confirmations'],
  ])('keeps the existing single-role %s landing behavior', (roles, permissions, id, path) => {
    expect(resolveActiveWorkspace(roles, permissions, null)).toMatchObject({ id, path })
  })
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
