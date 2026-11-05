import { describe, expect, it } from 'vitest'
import { V1_REPORT_TABS } from './reportReleaseSurface'

describe('Core V1 report surface', () => {
  it('keeps deferred team and inventory reporting out of the active report tabs', () => {
    expect(V1_REPORT_TABS.map(([, label]) => label)).not.toContain('الفريق والمخزون')
    expect(V1_REPORT_TABS.map(([key]) => key)).not.toContain('team-inventory')
  })
})
