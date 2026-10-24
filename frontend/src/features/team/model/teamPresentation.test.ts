import { describe, expect, it } from 'vitest'
import { calculateAge, matchesTeamFilter } from './teamPresentation'
import type { Employee } from './types'

const employee = {
  id: 'employee-1',
  employmentStatus: 'ACTIVE',
  account: { roles: [{ id: 'role-1', code: 'RECEPTION' }] },
} as Employee

describe('Team presentation', () => {
  it('keeps Doctor classification separate from Auth roles', () => {
    expect(matchesTeamFilter(employee, new Set(['employee-1']), 'DOCTORS')).toBe(true)
    expect(matchesTeamFilter(employee, new Set(), 'DOCTORS')).toBe(false)
    expect(matchesTeamFilter(employee, new Set(), 'RECEPTION')).toBe(true)
  })

  it('filters inactive employment independently from account state', () => {
    expect(matchesTeamFilter({ ...employee, employmentStatus: 'INACTIVE' }, new Set(), 'INACTIVE')).toBe(true)
    expect(matchesTeamFilter(employee, new Set(), 'INACTIVE')).toBe(false)
    expect(matchesTeamFilter({ ...employee, employmentStatus: 'INACTIVE' }, new Set(), 'ALL')).toBe(false)
    expect(matchesTeamFilter({ ...employee, employmentStatus: 'INACTIVE' }, new Set(), 'RECEPTION')).toBe(false)
  })

  it('calculates age instead of persisting it', () => {
    expect(calculateAge('2000-10-12', new Date('2026-10-11T12:00:00Z'))).toBe(25)
    expect(calculateAge('2000-10-11', new Date('2026-10-11T12:00:00Z'))).toBe(26)
    expect(calculateAge(null)).toBeNull()
  })
})
