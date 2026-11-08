import { afterEach, describe, expect, it, vi } from 'vitest'
import { journeyApi } from './journeyApi'

const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
describe('journeyApi', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('creates an Appointment using the authenticated real endpoint', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({id:'a1'}));vi.stubGlobal('fetch',fetchMock);await journeyApi.createAppointment('token',{patientId:'p1',idempotencyKey:'key-12345'});expect(fetchMock).toHaveBeenCalledWith('/api/appointments',expect.objectContaining({method:'POST',credentials:'include',headers:expect.objectContaining({Authorization:'Bearer token'})})) })
  it('sends optimistic versions for check-in and Visit completion', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({id:'x'}));vi.stubGlobal('fetch',fetchMock);await journeyApi.checkIn('token','a1',3);await journeyApi.completeVisit('token','v1',4,5);expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({expectedVersion:3});expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({expectedVisitVersion:4,expectedAppointmentVersion:5}) })
  it('posts Checkout without any Finance mutation payload', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({id:'a1'}));vi.stubGlobal('fetch',fetchMock);const input={expectedAppointmentVersion:6,idempotencyKey:'checkout-key'};await journeyApi.checkout('token','a1',input);expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual(input);expect(String(fetchMock.mock.calls[0][1]?.body)).not.toContain('payment') })
  it('loads the clinic-scoped Patient Journey endpoint', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({appointments:[],visits:[],account:{}}));vi.stubGlobal('fetch',fetchMock);await journeyApi.patientJourney('token','patient-1');expect(fetchMock.mock.calls[0][0]).toBe('/api/patients/patient-1/journey') })
  it('loads aggregate Owner and own Doctor projections without client-selected identity', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({}));vi.stubGlobal('fetch',fetchMock);await journeyApi.ownerToday('token');await journeyApi.ownDoctorSchedule('token');expect(fetchMock.mock.calls.map((call)=>call[0])).toEqual(['/api/operations/today-summary','/api/operations/doctor-schedule']) })
  it('loads and updates orthodontic records without accepting a client-selected doctor', async () => { const fetchMock=vi.fn<typeof fetch>(()=>ok({}));vi.stubGlobal('fetch',fetchMock);await journeyApi.orthodonticFiles('token','2026-10-14');await journeyApi.createOrthodonticCase('token','appointment-1',{diagnosisSummary:'Fixture'});await journeyApi.addOrthodonticAddendum('token','note-1',{clarification:'Fixture clarification',reason:'Fixture reason'});expect(fetchMock.mock.calls.map(call=>call[0])).toEqual(['/api/operations/orthodontic-files?date=2026-10-14','/api/appointments/appointment-1/orthodontic-case','/api/orthodontic-notes/note-1/addenda']);expect(String(fetchMock.mock.calls[1][1]?.body)).not.toContain('doctorId') })
  it('keeps the orthodontic diagnostic and proposal API clinical-only and versioned', async () => {
    const fetchMock=vi.fn<typeof fetch>(()=>ok({}))
    vi.stubGlobal('fetch',fetchMock)
    await journeyApi.requestOrthodonticDiagnostic('token','appointment-1',{expectedCaseVersion:2,requestedStudy:'Panoramic radiograph',clinicalReason:'Assess impacted teeth'})
    await journeyApi.linkOrthodonticDiagnosticResult('token','appointment-1','request-1',{expectedCaseVersion:3,attachmentId:'attachment-1'})
    await journeyApi.reviewOrthodonticDiagnostic('token','appointment-1','request-1',{expectedCaseVersion:4,findings:'Supports fixed appliance treatment'})
    await journeyApi.proposeOrthodonticTreatment('token','appointment-1',{expectedCaseVersion:5,proposedTreatment:'Fixed appliance treatment',expectedDurationMonths:18,followUpIntervalDays:28,followUpDurationMinutes:15})
    await journeyApi.transitionOrthodonticCase('token','appointment-1',{expectedCaseVersion:6,clinicalProgressStatus:'ACTIVE_TREATMENT',reason:'Clinical preparation is complete'})
    expect(fetchMock.mock.calls.map(call=>call[0])).toEqual([
      '/api/appointments/appointment-1/orthodontic-diagnostics',
      '/api/appointments/appointment-1/orthodontic-diagnostics/request-1/results',
      '/api/appointments/appointment-1/orthodontic-diagnostics/request-1/review',
      '/api/appointments/appointment-1/orthodontic-proposals',
      '/api/appointments/appointment-1/orthodontic-case/progress',
    ])
    const payloads=fetchMock.mock.calls.map(call=>String(call[1]?.body))
    expect(payloads.join(' ')).not.toMatch(/price|amount|balance|installment|contact|phone/i)
    expect(JSON.parse(payloads[3])).toEqual({expectedCaseVersion:5,proposedTreatment:'Fixed appliance treatment',expectedDurationMonths:18,followUpIntervalDays:28,followUpDurationMinutes:15})
    expect(JSON.parse(payloads[4])).toEqual({expectedCaseVersion:6,clinicalProgressStatus:'ACTIVE_TREATMENT',reason:'Clinical preparation is complete'})
  })
})
