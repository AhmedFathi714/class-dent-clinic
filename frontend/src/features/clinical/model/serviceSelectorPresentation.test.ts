import { describe, expect, it } from 'vitest'
import { filterClinicalServices, nextServiceIndex } from './serviceSelectorPresentation'

const services = [
  { id: '1', name: 'حشو تجميلي طويل جدًا للسن الأمامي', businessCode: 'REST-1', category: 'RESTORATIVE' },
  { id: '2', name: 'تنظيف', businessCode: 'PREV-1', category: 'PREVENTIVE' },
]

describe('clinical service selector presentation', () => {
  it('searches Arabic name and category without changing clinical data', () => {
    expect(filterClinicalServices(services, 'تجميلي', 'ALL').map(item => item.id)).toEqual(['1'])
    expect(filterClinicalServices(services, '', 'PREVENTIVE').map(item => item.id)).toEqual(['2'])
  })

  it('keeps keyboard navigation bounded and wraps intentionally', () => {
    expect(nextServiceIndex(-1, 'ArrowDown', 2)).toBe(0)
    expect(nextServiceIndex(1, 'ArrowDown', 2)).toBe(0)
    expect(nextServiceIndex(0, 'ArrowUp', 2)).toBe(1)
    expect(nextServiceIndex(0, 'Escape', 2)).toBe(-1)
  })
})
