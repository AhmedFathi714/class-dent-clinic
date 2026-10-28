import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../../auth/auth.types";
import { JourneyService } from "./journey.service";

describe("JourneyService contact separation", () => {
  it("requires a Confirmation Agent contact attempt to reference an appointment before any write", async () => {
    const context = contextWith(["contact_attempts.create"], ["CONFIRMATION_AGENT"]);
    const repository: any = {
      employeeIdForUser: vi.fn(),
      transaction: vi.fn(),
      createContactAttempt: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.recordPatientContactAttempt(context, randomUUID(), {
      attemptId: randomUUID(),
      channel: "CALL",
      result: "CONTACTED",
    })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { field: "appointmentId" } });

    expect(repository.employeeIdForUser).not.toHaveBeenCalled();
    expect(repository.transaction).not.toHaveBeenCalled();
    expect(repository.createContactAttempt).not.toHaveBeenCalled();
  });

  it("preserves an authorized Call Center patient-level contact workflow for a multi-role user", async () => {
    const context = contextWith(["contact_attempts.create"], ["CALL_CENTER", "CONFIRMATION_AGENT"]);
    const patientId = randomUUID();
    const attemptId = randomUUID();
    const repository: any = {
      employeeIdForUser: vi.fn().mockResolvedValue(randomUUID()),
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      contactAttempt: vi.fn().mockResolvedValue(undefined),
      patientExists: vi.fn().mockResolvedValue(true),
      createContactAttempt: vi.fn(async (input: Record<string, unknown>) => input),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.recordPatientContactAttempt(context, patientId, {
      attemptId,
      channel: "CALL",
      result: "CONTACTED",
    })).resolves.toMatchObject({ id: attemptId, patient_id: patientId, appointment_id: null });
  });

  it("rolls back the contact attempt when appointment disposition fails", async () => {
    const clinicId = randomUUID();
    const branchId = randomUUID();
    const patientId = randomUUID();
    const appointmentId = randomUUID();
    const attemptId = randomUUID();
    const attempts = new Map<string, Record<string, unknown>>();
    const repository: any = {
      employeeIdForUser: vi.fn().mockResolvedValue(randomUUID()),
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => {
        const snapshot = new Map(attempts);
        try {
          return await work(repository);
        } catch (error) {
          attempts.clear();
          for (const [key, value] of snapshot) attempts.set(key, value);
          throw error;
        }
      },
      patientExists: vi.fn().mockResolvedValue(true),
      lockAppointment: vi.fn().mockResolvedValue({ patient_id: patientId, branch_id: branchId }),
      contactAttempt: vi.fn(async (_clinicId: string, id: string) => attempts.get(id)),
      failedContactAttempts: vi.fn().mockResolvedValue(0),
      createContactAttempt: vi.fn(async (input: Record<string, unknown>) => {
        const existing = attempts.get(String(input.id));
        if (existing) return existing;
        attempts.set(String(input.id), input);
        return input;
      }),
      setCommunication: vi.fn().mockRejectedValue(new Error("simulated projection failure")),
    };
    const service = new JourneyService(repository as never, {} as never, () => new Date("2026-10-13T10:00:00.000Z"));
    const context: AuthContext = {
      user: { id: randomUUID(), username: "call.center.fixture", email: "call.center@example.invalid", name: "Call Center Fixture", initials: "C", status: "ACTIVE" },
      clinic: { id: clinicId, name: "Fixture Clinic" },
      branches: [{ id: branchId, name: "Fixture Branch" }],
      roles: ["CALL_CENTER"],
      permissions: ["contact_attempts.create"],
    };
    const input = { attemptId, appointmentId, channel: "CALL", result: "CONTACTED", appointmentDisposition: "CONFIRMED" };

    await expect(service.recordPatientContactAttempt(context, patientId, input)).rejects.toThrow("simulated projection failure");
    await expect(service.recordPatientContactAttempt(context, patientId, input)).rejects.toThrow("simulated projection failure");

    expect(attempts).toHaveLength(0);
    expect(repository.createContactAttempt).toHaveBeenCalledTimes(2);
  });
});

function contextWith(permissions: string[], roles: AuthContext["roles"] = ["OWNER"]): AuthContext {
  return {
    user: { id: randomUUID(), username: "fixture", email: "fixture@example.invalid", name: "Fixture", initials: "F", status: "ACTIVE" },
    clinic: { id: randomUUID(), name: "Fixture Clinic" },
    branches: [{ id: randomUUID(), name: "Fixture Branch" }],
    roles,
    permissions,
  } as AuthContext;
}

describe("JourneyService clinic operations rules", () => {
  it("omits patient contact data from an assigned Doctor appointment worklist", async () => {
    const context = contextWith(["visits.view"], ["DOCTOR"]);
    const doctorId = randomUUID();
    const repository: any = {
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
      doctorIdForUser: vi.fn().mockResolvedValue(doctorId),
      confirmationLeadHours: vi.fn().mockResolvedValue(24),
      listAppointments: vi.fn().mockResolvedValue([{
        id: randomUUID(),
        branchId: context.branches[0].id,
        patientId: randomUUID(),
        patientName: "Synthetic Patient",
        fileNumber: "CD-000001",
        phone: "01000000000",
        doctorId,
        doctorName: "Synthetic Doctor",
        plannedStartAt: "2026-10-14T11:00:00.000Z",
        journeyState: "WAITING",
        outcome: null,
        communicationStatus: "NOT_CONTACTED",
        communicationNote: "Private contact note",
        lastContactResult: "CONTACTED",
        lastContactAt: "2026-10-14T09:00:00.000Z",
        lastContactActor: "Synthetic Caller",
        lastContactNote: "Private call note",
        nextRetryAt: "2026-10-15T09:00:00.000Z",
        contactAttemptCount: 2,
        failedContactAttemptCount: 0,
      }]),
    };
    const service = new JourneyService(repository as never, {} as never, () => new Date("2026-10-14T10:00:00.000Z"));

    const result = await service.listAppointments(context, { date: "2026-10-14" });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ patientName: "Synthetic Patient", fileNumber: "CD-000001", doctorId });
    for (const field of [
      "phone",
      "communicationStatus",
      "communicationNote",
      "lastContactResult",
      "lastContactAt",
      "lastContactActor",
      "lastContactNote",
      "nextRetryAt",
      "contactAttemptCount",
      "failedContactAttemptCount",
      "confirmationLeadHours",
      "confirmationDueAt",
      "confirmationQueueBucket",
    ]) expect(result.items[0]).not.toHaveProperty(field);
  });

  it("omits patient contact data from the Doctor orthodontic case directory", async () => {
    const context = contextWith(["visits.view"], ["DOCTOR"]);
    const doctorId = randomUUID();
    const repository: any = {
      doctorIdForUser: vi.fn().mockResolvedValue(doctorId),
      orthodonticCasesForDoctor: vi.fn().mockResolvedValue([{
        case_id: randomUUID(),
        appointment_id: randomUUID(),
        patient_id: randomUUID(),
        patient_name: "Synthetic Orthodontic Patient",
        file_number: "CD-000002",
        phone: "01111111111",
        clinical_stage: "ALIGNMENT",
        status: "ACTIVE",
        actual_start_date: "2026-10-01",
        next_appointment_at: null,
        last_follow_up_at: null,
      }]),
    };
    const service = new JourneyService(repository as never, {} as never);

    const result = await service.orthodonticFiles(context, { scope: "all" });

    expect(result.items[0]).toMatchObject({ patientName: "Synthetic Orthodontic Patient", fileNumber: "CD-000002" });
    expect(result.items[0]).not.toHaveProperty("phone");
  });

  it("uses the clinic confirmation lead time and keeps future appointments outside the actionable queue", async () => {
    const context = contextWith(["appointments.view"], ["CALL_CENTER"]);
    const base = { id: randomUUID(), branchId: context.branches[0].id, doctorId: randomUUID(), doctorName: "Doctor Fixture", journeyState: "NOT_STARTED", outcome: null, communicationStatus: "NOT_CONTACTED", failedContactAttemptCount: 0, quotedAmount: "750.00", quotedAt: new Date(), quoteSource: "SERVICE_CATALOG_REFERENCE" };
    const repository: any = {
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
      confirmationLeadHours: vi.fn().mockResolvedValue(24),
      listAppointments: vi.fn().mockResolvedValue([
        { ...base, id: randomUUID(), plannedStartAt: "2026-10-14T11:00:00.000Z" },
        { ...base, id: randomUUID(), plannedStartAt: "2026-10-15T11:00:00.000Z" },
      ]),
    };
    const service = new JourneyService(repository as never, {} as never, () => new Date("2026-10-13T12:00:00.000Z"));
    const result = await service.listAppointments(context, { dateFrom: "2026-10-14", dateTo: "2026-10-15" });
    expect(result.items.map((item: any) => item.confirmationQueueBucket)).toEqual(["ACTIONABLE", "UPCOMING"]);
    expect(result.items[0].confirmationLeadHours).toBe(24);
    expect(result.items[0]).not.toHaveProperty("quotedAmount");
    expect(result.items[0]).not.toHaveProperty("quotedAt");
  });

  it("rejects financial and file-number fields added to a booking request", async () => {
    const context = contextWith(["appointments.create"], ["CALL_CENTER"]);
    const service = new JourneyService({} as never, {} as never);
    await expect(service.createAppointment(context, { quotedAmount: "1.00" })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { fields: ["quotedAmount"] } });
    await expect(service.createAppointment(context, { fileNumber: "CD-999999" })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { fields: ["fileNumber"] } });
  });

  it("limits Reception branch finance to the server clinic date while Owner keeps history", async () => {
    const reception = contextWith(["payments.view", "cash_day.view", "cash_day.open", "cash_day.close"], ["RECEPTION"]);
    const repository: any = { clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"), financeList: vi.fn().mockResolvedValue([]) };
    const service = new JourneyService(repository, {} as never, () => new Date("2026-10-13T21:30:00.000Z"));
    await expect(service.financeList(reception, "payments", { branchId: reception.branches[0].id, date: "2026-10-13" })).rejects.toMatchObject({ code: "RECEPTION_FINANCE_TODAY_ONLY", statusCode: 403 });
    await expect(service.dailySummary(reception, { branchId: reception.branches[0].id, date: "2026-10-13" })).rejects.toMatchObject({ code: "RECEPTION_FINANCE_TODAY_ONLY", statusCode: 403 });
    await expect(service.openCashDay(reception, { branchId: reception.branches[0].id, date: "2026-10-13", openingCash: "0.00" })).rejects.toMatchObject({ code: "RECEPTION_FINANCE_TODAY_ONLY", statusCode: 403 });
    await expect(service.closeCashDay(reception, { branchId: reception.branches[0].id, date: "2026-10-13", actualCountedCash: "0.00" })).rejects.toMatchObject({ code: "RECEPTION_FINANCE_TODAY_ONLY", statusCode: 403 });
    await expect(service.financeList(reception, "payments", { branchId: reception.branches[0].id })).resolves.toEqual([]);
    expect(repository.financeList).toHaveBeenLastCalledWith(reception.clinic.id, "payments", expect.any(Date), expect.any(Date), reception.branches[0].id, undefined);

    const owner = { ...reception, roles: ["OWNER"] as AuthContext["roles"] };
    await expect(service.financeList(owner, "payments", { date: "2026-10-13" })).resolves.toEqual([]);
  });

  it("requires a note on the third failed contact and blocks any fourth failed attempt", async () => {
    const context = contextWith(["contact_attempts.create"], ["CALL_CENTER"]); const patientId = randomUUID(); const appointmentId = randomUUID(); let failed = 2; const attempts = new Map<string, any>();
    const repository: any = {
      employeeIdForUser: vi.fn().mockResolvedValue(randomUUID()), transaction: async (work: any) => work(repository),
      contactAttempt: vi.fn(async (_clinicId: string, id: string) => attempts.get(id)), patientExists: vi.fn().mockResolvedValue(true),
      lockAppointment: vi.fn().mockResolvedValue({ patient_id: patientId, branch_id: context.branches[0].id }), failedContactAttempts: vi.fn(async () => failed),
      createContactAttempt: vi.fn(async (input: any) => { attempts.set(input.id, input); failed += 1; return input }),
    };
    const service = new JourneyService(repository as never, {} as never, () => new Date("2026-10-13T12:00:00.000Z"));
    const base = { appointmentId, channel: "CALL", result: "NO_ANSWER" };
    await expect(service.recordPatientContactAttempt(context, patientId, { ...base, attemptId: randomUUID() })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    await expect(service.recordPatientContactAttempt(context, patientId, { ...base, attemptId: randomUUID(), note: "المحاولة الثالثة بدون رد" })).resolves.toBeTruthy();
    await expect(service.recordPatientContactAttempt(context, patientId, { ...base, attemptId: randomUUID(), note: "محاولة رابعة" })).rejects.toMatchObject({ code: "CONTACT_ATTEMPTS_EXHAUSTED" });
    expect(repository.createContactAttempt).toHaveBeenCalledTimes(1);
  });

  it("keeps a future doctor follow-up in Upcoming until its three-day contact window", async () => {
    const context = contextWith(["followups.view"], ["CALL_CENTER"]);
    const repository: any = {
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
      employeeIdForUser: vi.fn().mockResolvedValue(randomUUID()),
      listFollowUps: vi.fn().mockResolvedValue([{ id: randomUUID(), patient_id: randomUUID(), patient_name: "Patient Fixture", file_number: "CD-900001", phone: "01000000000", source_visit_id: randomUUID(), source_appointment_id: null, reason_type: "CLINICAL_RECOMMENDATION", preferred_doctor_id: randomUUID(), preferred_doctor_name: "Doctor Fixture", linked_appointment_id: null, due_date: "2026-11-10", reason: "متابعة", suggested_duration_minutes: 30, administrative_note: null, status: "OPEN", contact_attempt_count: 0 }]),
    };
    const service = new JourneyService(repository as never, {} as never, () => new Date("2026-10-13T10:00:00.000Z"));
    const [task] = await service.listFollowUps(context, {});
    expect(task).toMatchObject({ dueDate: "2026-11-10", contactFromDate: "2026-11-07", queueBucket: "UPCOMING" });
  });

  it("blocks visit completion without a clinical diagnosis before creating charges", async () => {
    const context = contextWith(["visits.complete"], ["DOCTOR"]); const visitId = randomUUID(); const appointmentId = randomUUID(); const doctorId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorVisitMutation: vi.fn().mockResolvedValue({ id: visitId, appointment_id: appointmentId, doctor_id: doctorId, status: "DRAFT" }),
      doctorContext: vi.fn().mockResolvedValue({ user_id: context.user.id }),
      lockAppointment: vi.fn().mockResolvedValue({ id: appointmentId, version: 2, journey_state: "WITH_DOCTOR", purpose: "CONSULTATION" }),
      visitById: vi.fn().mockResolvedValue({ id: visitId, diagnosis: null, outcome: "CONSULTATION_NO_PROCEDURE", serviceLines: [] }),
      completeVisit: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);
    await expect(service.completeVisit(context, visitId, { expectedVisitVersion: 1, expectedAppointmentVersion: 2 })).rejects.toMatchObject({ code: "VISIT_DIAGNOSIS_REQUIRED" });
    expect(repository.completeVisit).not.toHaveBeenCalled();
  });

  it("does not let an assigned appointment silently take over another Doctor's active orthodontic case", async () => {
    const context = contextWith(["visits.edit"], ["DOCTOR"]); const appointmentId = randomUUID(); const appointmentDoctorId = randomUUID(); const responsibleDoctorId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, clinic_id: context.clinic.id, branch_id: context.branches[0].id, patient_id: randomUUID(), doctor_id: appointmentDoctorId, purpose: "ORTHODONTIC_FOLLOW_UP" }),
      doctorContext: vi.fn().mockResolvedValue({ user_id: context.user.id }),
      createOrthodonticCase: vi.fn().mockResolvedValue({ id: randomUUID(), responsible_doctor_id: responsibleDoctorId }),
    };
    const service = new JourneyService(repository as never, {} as never);
    await expect(service.createOrthodonticCase(context, appointmentId, { diagnosisSummary: "Synthetic case" })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_DOCTOR_MISMATCH", statusCode: 403 });
  });

  it("completes an established orthodontic follow-up from reviewed case context without fabricated general diagnosis or outcome", async () => {
    const context = contextWith(["visits.complete"], ["DOCTOR"]); const visitId = randomUUID(); const appointmentId = randomUUID(); const doctorId = randomUUID(); const caseId = randomUUID();
    const completed = { id: visitId, status: "COMPLETED", serviceLines: [], needsFollowUp: false };
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorVisitMutation: vi.fn().mockResolvedValue({ id: visitId, appointment_id: appointmentId, patient_id: randomUUID(), doctor_id: doctorId, status: "DRAFT" }),
      doctorContext: vi.fn().mockResolvedValue({ user_id: context.user.id }),
      lockAppointment: vi.fn().mockResolvedValue({ id: appointmentId, version: 2, journey_state: "WITH_DOCTOR", purpose: "ORTHODONTIC_FOLLOW_UP" }),
      visitById: vi.fn().mockResolvedValue({ id: visitId, diagnosis: null, outcome: null, serviceLines: [], needsFollowUp: false, reviewedCaseId: caseId, reviewedCaseVersion: 3, reviewedPlanId: null, reviewedPlanVersion: null }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, version: 3, responsible_doctor_id: doctorId }),
      lockActiveTreatmentPlan: vi.fn().mockResolvedValue(null),
      completeVisit: vi.fn().mockResolvedValue(completed),
      updateAppointment: vi.fn().mockResolvedValue({ id: appointmentId, journey_state: "READY_FOR_CHECKOUT" }),
    };
    const service = new JourneyService(repository as never, {} as never);
    await expect(service.completeVisit(context, visitId, { expectedVisitVersion: 1, expectedAppointmentVersion: 2 })).resolves.toBeTruthy();
    expect(repository.completeVisit).toHaveBeenCalledOnce();
  });

  it("requires the current case and plan versions before completing an orthodontic follow-up", async () => {
    const context = contextWith(["visits.complete"], ["DOCTOR"]); const visitId = randomUUID(); const appointmentId = randomUUID(); const doctorId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorVisitMutation: vi.fn().mockResolvedValue({ id: visitId, appointment_id: appointmentId, patient_id: randomUUID(), doctor_id: doctorId, status: "DRAFT" }),
      doctorContext: vi.fn().mockResolvedValue({ user_id: context.user.id }),
      lockAppointment: vi.fn().mockResolvedValue({ id: appointmentId, version: 2, journey_state: "WITH_DOCTOR", purpose: "ORTHODONTIC_FOLLOW_UP" }),
      visitById: vi.fn().mockResolvedValue({ id: visitId, serviceLines: [], needsFollowUp: false, reviewedCaseId: null, reviewedCaseVersion: null, reviewedPlanId: null, reviewedPlanVersion: null }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: randomUUID(), version: 1, responsible_doctor_id: doctorId }),
      lockActiveTreatmentPlan: vi.fn().mockResolvedValue(null),
      completeVisit: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);
    await expect(service.completeVisit(context, visitId, { expectedVisitVersion: 1, expectedAppointmentVersion: 2 })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_CONTEXT_REVIEW_REQUIRED" });
    expect(repository.completeVisit).not.toHaveBeenCalled();
  });

  it("adds a general addendum only through the authenticated Doctor identity", async () => {
    const context = contextWith(["visits.edit"], ["DOCTOR"]); const visitId = randomUUID(); const doctorId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorVisitMutation: vi.fn().mockResolvedValue({ id: visitId, doctor_id: doctorId, status: "COMPLETED" }),
      addVisitAddendum: vi.fn().mockResolvedValue({ id: randomUUID(), visit_id: visitId, author_doctor_id: doctorId }),
    };
    const service = new JourneyService(repository as never, {} as never);
    await service.addVisitAddendum(context, visitId, { clarification: "Synthetic clarification", reason: "Documentation correction" });
    expect(repository.addVisitAddendum).toHaveBeenCalledWith(context.clinic.id, visitId, doctorId, context.user.id, "Synthetic clarification", "Documentation correction");
    await expect(service.addVisitAddendum({ ...context, permissions: [] }, visitId, { clarification: "X", reason: "Y" })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("schedules exactly one provider-pending review invitation 30 minutes after successful checkout", async () => {
    const context = contextWith(["checkout.complete"], ["RECEPTION"]); const appointmentId = randomUUID(); const visitId = randomUUID(); const now = new Date("2026-10-15T10:00:00.000Z");
    const appointment = { id: appointmentId, branch_id: context.branches[0].id, patient_id: randomUUID(), journey_state: "READY_FOR_CHECKOUT", checkout_idempotency_key: null, version: 4, outcome: null };
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAppointment: vi.fn().mockResolvedValue(appointment),
      visitByAppointment: vi.fn().mockResolvedValue({ id: visitId, status: "COMPLETED", completionType: "NORMAL" }),
      updateAppointment: vi.fn().mockResolvedValue({ id: appointmentId, journeyState: "COMPLETED" }),
      audit: vi.fn(), scheduleReviewInvitation: vi.fn().mockResolvedValue({ id: randomUUID() }),
    };
    const service = new JourneyService(repository as never, {} as never, () => now);
    await service.checkout(context, appointmentId, { expectedAppointmentVersion: 4, idempotencyKey: "checkout-review-fixture" });
    expect(repository.scheduleReviewInvitation).toHaveBeenCalledWith(expect.objectContaining({ clinic_id: context.clinic.id, appointment_id: appointmentId, visit_id: visitId, status: "PENDING_PROVIDER_CONFIGURATION", checkout_at: now, scheduled_for: new Date("2026-10-15T10:30:00.000Z") }));
  });

  it("keeps cashier collection inside the same draft Visit and refuses a return while money is still due", async () => {
    const doctor = contextWith(["visits.edit"], ["DOCTOR"]); const reception = { ...doctor, roles:["RECEPTION"] as AuthContext["roles"],permissions:["payments.create"] }; const appointmentId=randomUUID();const visitId=randomUUID();const doctorId=randomUUID();const patientId=randomUUID();
    let state="WITH_DOCTOR",version=3,remaining="900.00";
    const repository:any={transaction:async(work:any)=>work(repository),lockAuthorizedDoctorVisitMutation:vi.fn().mockResolvedValue({id:visitId,appointment_id:appointmentId,patient_id:patientId,doctor_id:doctorId,status:"DRAFT",version:2}),doctorContext:vi.fn().mockResolvedValue({user_id:doctor.user.id}),lockAppointment:vi.fn(async()=>({id:appointmentId,branch_id:doctor.branches[0].id,journey_state:state,version})),cashierPayableAmount:vi.fn(async()=>remaining),updateAppointment:vi.fn(async(_c:string,_id:string,expected:number,fields:any)=>{if(expected!==version)return null;state=fields.journey_state;version+=1;return{id:appointmentId}}),appointment:vi.fn(async()=>({id:appointmentId,journeyState:state,version})),visitById:vi.fn().mockResolvedValue({id:visitId,appointmentId,patientId,doctorId,status:"DRAFT",version:2,serviceLines:[]}),visitByAppointment:vi.fn(async()=>({id:visitId,appointmentId,patientId,doctorId,status:"DRAFT",version:2,serviceLines:[]}))};
    const service=new JourneyService(repository as never,{} as never);
    await expect(service.sendVisitToCashier(doctor,visitId,{expectedVisitVersion:2,expectedAppointmentVersion:3})).resolves.toMatchObject({amountDue:"900.00"});
    expect(state).toBe("AWAITING_PAYMENT");
    await expect(service.confirmCashierPayment(reception,appointmentId,{expectedAppointmentVersion:4})).rejects.toMatchObject({code:"CASHIER_PAYMENT_STILL_DUE"});
    remaining="0.00";
    await expect(service.confirmCashierPayment(reception,appointmentId,{expectedAppointmentVersion:4})).resolves.toBeTruthy();
    expect(state).toBe("READY_TO_RETURN_TO_DOCTOR");
    expect(repository.lockAuthorizedDoctorVisitMutation).toHaveBeenCalledOnce();
    expect(repository.visitByAppointment).toHaveBeenCalledTimes(2);
  });

});
