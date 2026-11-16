import type {
  DuplicateCandidate,
  Patient,
  PatientFormInput,
  PatientHistoryPage,
  PatientPage,
  PatientStatus,
} from '../model/types'

interface ApiEnvelope<T> { success: boolean; data: T }
interface ApiErrorEnvelope {
  error?: {
    code?: string
    message?: string
    details?: { duplicateCandidates?: DuplicateCandidate[]; field?: string; blockers?: { inProgressVisits:number;futureAppointments:number;activeTreatmentPlans:number;financialBalance:string;availableCredit:string;openFollowUps:number } }
  }
}

type PatientApiErrorDetails = NonNullable<ApiErrorEnvelope['error']>['details']

export class PatientApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly details?: PatientApiErrorDetails,
  ) {
    super(code)
  }
}

async function request<T>(accessToken: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/patients${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as ApiErrorEnvelope
    if (response.status === 401) {
      window.dispatchEvent(new Event('classdent:session-expired'))
      throw new Error('انتهت جلستك، سجّل الدخول مرة أخرى.')
    }
    throw new PatientApiError(
      response.status,
      body.error?.code ?? 'PATIENT_REQUEST_FAILED',
      body.error?.details,
    )
  }
  return ((await response.json()) as ApiEnvelope<T>).data
}

export const patientApi = {
  list: (accessToken: string, input: { q?: string; page: number; limit: number; status?: PatientStatus }) => {
    const query = new URLSearchParams({ page: String(input.page), limit: String(input.limit) })
    if (input.q) query.set('q', input.q)
    if (input.status) query.set('status', input.status)
    return request<PatientPage>(accessToken, `?${query}`)
  },
  get: (accessToken: string, patientId: string) => request<Patient>(accessToken, `/${patientId}`),
  create: (accessToken: string, input: PatientFormInput & { registrationBranchId?: string; idempotencyKey?: string; allowPossibleDuplicate?: boolean }) => request<{
    patient: Patient
    duplicateCandidates: DuplicateCandidate[]
  }>(accessToken, '', { method: 'POST', body: JSON.stringify(input) }),
  update: (accessToken: string, patientId: string, input: PatientFormInput) => request<Patient>(accessToken, `/${patientId}`, {
    method: 'PATCH', body: JSON.stringify(input),
  }),
  deactivate: (accessToken: string, patientId: string, reason?: string) => request<Patient>(accessToken, `/${patientId}/deactivate`, {
    method: 'POST', body: JSON.stringify({ ...(reason ? { reason } : {}) }),
  }),
  reactivate: (accessToken: string, patientId: string) => request<Patient>(accessToken, `/${patientId}/reactivate`, {
    method: 'POST', body: JSON.stringify({}),
  }),
  history: (accessToken: string, patientId: string, page: number, limit: number) => request<PatientHistoryPage>(
    accessToken,
    `/${patientId}/history?page=${page}&limit=${limit}`,
  ),
  medicalSafety: (accessToken: string, patientId: string) => request<MedicalSafety>(accessToken, `/${patientId}/medical-safety`),
  saveMedicalSafety: (accessToken: string, patientId: string, input: Pick<MedicalSafety, 'allergies' | 'chronicConditions' | 'currentMedications' | 'importantMedicalNotes' | 'questionnaire' | 'version'>) => {
    const { version, ...fields } = input
    return request<MedicalSafety>(accessToken, `/${patientId}/medical-safety`, { method: 'PUT', body: JSON.stringify({ ...fields, expectedVersion: version }) })
  },
  healthIntakes: (accessToken: string, patientId: string) => request<PatientHealthIntake[]>(accessToken, `/${patientId}/health-intakes`),
  createHealthIntake: (accessToken: string, patientId: string, input: CreateHealthIntakeInput) => request<PatientHealthIntake>(accessToken, `/${patientId}/health-intakes`, { method: 'POST', body: JSON.stringify(input) }),
  confirmHealthIntake: (accessToken: string, patientId: string, intakeId: string, input: ConfirmHealthIntakeInput) => request<{ intake: PatientHealthIntake; medicalSafety: MedicalSafety }>(accessToken, `/${patientId}/health-intakes/${intakeId}/confirm`, { method: 'POST', body: JSON.stringify(input) }),
  dentalChart: (accessToken: string, patientId: string) => request<DentalChartEvent[]>(accessToken, `/${patientId}/dental-chart`),
  addDentalChartEvent: (accessToken: string, patientId: string, input: DentalChartEventInput) => request<DentalChartEvent>(accessToken, `/${patientId}/dental-chart/events`, { method: 'POST', body: JSON.stringify(input) }),
}

export type PatientReportedAnswer = { answer: 'YES' | 'NO' | 'UNKNOWN'; details: string | null }

export interface PatientHealthIntake {
  id: string
  patientId: string
  appointmentId: string
  visitId: string | null
  complaint: string | null
  changeStatus: 'FIRST_VISIT' | 'NO_CHANGE' | 'CHANGE_REPORTED' | 'UNKNOWN'
  questionnaire: Record<string, PatientReportedAnswer>
  source: 'PATIENT_REPORTED'
  reviewState: 'PENDING_DOCTOR_REVIEW' | 'DOCTOR_CONFIRMED'
  capturedBy: string
  capturedByName: string
  capturedAt: string
  reviewedBy: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  officialMedicalHistoryVersion: number | null
}

export interface CreateHealthIntakeInput {
  appointmentId: string
  complaint: string | null
  changeStatus: PatientHealthIntake['changeStatus']
  questionnaire: Record<string, PatientReportedAnswer>
}

export interface ConfirmHealthIntakeInput {
  expectedMedicalVersion: number
  allergies?: string | null
  chronicConditions?: string | null
  currentMedications?: string | null
  importantMedicalNotes?: string | null
  questionnaire?: MedicalSafety['questionnaire']
}

export interface MedicalSafety {
  allergies: string | null
  chronicConditions: string | null
  currentMedications: string | null
  importantMedicalNotes: string | null
  questionnaire: Record<string, { answer: 'YES' | 'NO' | 'NOT_RECORDED'; details: string | null }>
  version: number
  updatedAt: string | null
  lastReviewedAt: string | null
  reviewedBy: string | null
  history: Array<{ version: number; reviewedAt: string; reviewedBy: string }>
}

export interface DentalChartEvent {
  id: string
  toothNumber: number
  eventType: 'FINDING' | 'WORK_COMPLETED' | 'PLANNED_TREATMENT'
  condition: 'HEALTHY' | 'CARIES' | 'FILLED' | 'MISSING' | 'FRACTURE' | 'CROWN' | 'ROOT_CANAL' | 'IMPLANT' | 'OTHER'
  surfaces: Array<'MESIAL' | 'DISTAL' | 'OCCLUSAL' | 'BUCCAL' | 'LINGUAL'>
  notes: string | null
  visitId: string | null
  treatmentPlanItemId: string | null
  recordedBy: string
  recordedByName: string
  recordedAt: string
}

export type DentalChartEventInput = Pick<DentalChartEvent, 'toothNumber' | 'eventType' | 'condition' | 'surfaces' | 'notes'> & { visitId?: string; treatmentPlanItemId?: string }
