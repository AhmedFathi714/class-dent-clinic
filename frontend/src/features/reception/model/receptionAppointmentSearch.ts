type ReceptionAppointmentIdentity = {
  id: string
  patientName: string
  fileNumber: string | null
  phone?: string
}

function normalizeSearchValue(value: string) {
  return value.trim().toLocaleLowerCase('ar-EG').replace(/[\s()-]/g, '')
}

export function appointmentReference(appointmentId: string) {
  return `APT-${appointmentId.slice(0, 8).toUpperCase()}`
}

export function matchesReceptionAppointment(item: ReceptionAppointmentIdentity, query: string) {
  const normalizedQuery = normalizeSearchValue(query)
  if (!normalizedQuery) return true

  return [item.patientName, item.fileNumber ?? '', item.phone ?? '', item.id, appointmentReference(item.id)]
    .some((value) => normalizeSearchValue(value).includes(normalizedQuery))
}
