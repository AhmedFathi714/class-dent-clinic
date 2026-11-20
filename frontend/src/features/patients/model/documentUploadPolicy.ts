import type { DocumentCategory } from '../api/documentApi'

const KNOWN_CATEGORIES: readonly DocumentCategory[] = [
  'RADIOGRAPH',
  'DIAGNOSTIC_IMAGE',
  'PRESCRIPTION',
  'CLINICAL_PHOTO',
  'PATIENT_DOCUMENT',
  'SIGNED_AGREEMENT',
  'ADMINISTRATIVE_OTHER',
]

export function documentUploadSelection(categories: readonly DocumentCategory[], requested?: string | null) {
  const allowed = [...new Set(categories.filter((category) => KNOWN_CATEGORIES.includes(category)))]
  return {
    categories: allowed,
    initialCategory: allowed.find((category) => category === requested) ?? allowed[0] ?? null,
  }
}
