import { describe, expect, it } from 'vitest'
import { documentUploadSelection } from './documentUploadPolicy'

describe('documentUploadSelection', () => {
  it('uses only categories returned by the patient-scoped Backend policy', () => {
    expect(documentUploadSelection(
      ['RADIOGRAPH', 'DIAGNOSTIC_IMAGE'],
      'SIGNED_AGREEMENT',
    )).toEqual({
      categories: ['RADIOGRAPH', 'DIAGNOSTIC_IMAGE'],
      initialCategory: 'RADIOGRAPH',
    })
  })

  it('preserves a requested category only when the Backend policy permits it', () => {
    expect(documentUploadSelection(['RADIOGRAPH'], 'RADIOGRAPH').initialCategory).toBe('RADIOGRAPH')
    expect(documentUploadSelection([], 'RADIOGRAPH')).toEqual({ categories: [], initialCategory: null })
  })
})
