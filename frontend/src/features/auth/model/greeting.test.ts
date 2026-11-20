import { describe, expect, it } from 'vitest'
import { personalizedGreeting } from './greeting'

describe('personalizedGreeting', () => {
  it('uses Cairo local time around the noon boundary', () => {
    expect(personalizedGreeting('بسملة محمد', 'الاستقبال', new Date('2026-11-20T09:30:00.000Z'))).toEqual({
      headline: 'صباح الخير يا بسملة محمد',
      workspace: 'مساحة عمل الاستقبال',
    })
    expect(personalizedGreeting('بسملة محمد', 'خدمة العملاء', new Date('2026-11-20T10:30:00.000Z'))).toEqual({
      headline: 'مساء الخير يا بسملة محمد',
      workspace: 'مساحة عمل خدمة العملاء',
    })
  })
})
