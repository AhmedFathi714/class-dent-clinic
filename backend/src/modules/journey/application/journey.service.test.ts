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
      user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: randomUUID(), username: "call.center.fixture", email: "call.center@example.invalid", name: "Call Center Fixture", initials: "C", status: "ACTIVE" },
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
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: randomUUID(), username: "fixture", email: "fixture@example.invalid", name: "Fixture", initials: "F", status: "ACTIVE" },
    clinic: { id: randomUUID(), name: "Fixture Clinic" },
    branches: [{ id: randomUUID(), name: "Fixture Branch" }],
    roles,
    permissions,
  } as AuthContext;
}

describe("JourneyService clinic operations rules", () => {
  it("keeps the Doctor patient timeline newest-first without exposing financial events or amounts", async () => {
    const context = contextWith(["patients.view", "visits.view", "patients.view_clinical"], ["DOCTOR"]);
    const patientId = randomUUID();
    const repository: any = {
      doctorCanAccessPatient: vi.fn().mockResolvedValue(true),
      patientHasBranchRelationship: vi.fn().mockResolvedValue(true),
      patientJourney: vi.fn().mockResolvedValue({
        appointments: [],
        visits: [
          {
            id: randomUUID(), patientId, doctorId: randomUUID(), doctorName: "Synthetic Doctor",
            startedAt: "2026-10-12T08:00:00.000Z", endedAt: "2026-10-12T08:30:00.000Z",
            serviceLines: [{ id: randomUUID(), serviceName: "Synthetic service", actualCharge: "900.00", referencePrice: "1000.00" }],
            treatmentPlan: null,
          },
          {
            id: randomUUID(), patientId, doctorId: randomUUID(), doctorName: "Synthetic Doctor",
            startedAt: "2026-10-13T08:00:00.000Z", endedAt: "2026-10-13T08:30:00.000Z",
            serviceLines: [{ id: randomUUID(), serviceName: "Later synthetic service", actualCharge: "500.00" }],
            treatmentPlan: null,
          },
        ],
        treatmentPlans: [],
        appointmentEvents: [],
        payments: [{ id: randomUUID(), amount: "1400.00", occurred_at: "2026-10-13T09:00:00.000Z" }],
        followUps: [], contactAttempts: [], appointmentDispositions: [],
        bookingContext: { classification: "RETURNING", lastCompletedVisit: null, activeFollowUp: null },
      }),
    };
    const service = new JourneyService(repository as never, {} as never);

    const result: any = await service.patientJourney(context, patientId);

    expect(result.timeline.map((event: any) => event.occurredAt)).toEqual([
      "2026-10-13T08:30:00.000Z",
      "2026-10-12T08:30:00.000Z",
    ]);
    expect(result.timeline.every((event: any) => event.type !== "PAYMENT")).toBe(true);
    expect(JSON.stringify(result)).not.toContain("actualCharge");
    expect(JSON.stringify(result)).not.toContain("referencePrice");
    expect(JSON.stringify(result)).not.toContain("1400.00");
  });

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

  it("removes monetary appointment and Visit fields from every Doctor projection", async () => {
    const context = contextWith(["visits.view", "patients.view_clinical"], ["DOCTOR"]);
    const doctorId = randomUUID();
    const appointmentId = randomUUID();
    const repository: any = {
      doctorContext: vi.fn().mockResolvedValue({ user_id: context.user.id }),
      visitByAppointment: vi.fn().mockResolvedValue({
        id: randomUUID(), appointmentId, patientId: randomUUID(), doctorId,
        branchId: context.branches[0].id, status: "DRAFT", version: 2,
        initialExamination: { feeAmount: "150.00", paid: "150.00", remaining: "0.00" },
        paymentNotes: "Private cashier note",
        serviceLines: [{
          id: randomUUID(), serviceId: randomUUID(), serviceName: "Synthetic service",
          actualCharge: "900.00", referencePrice: "1000.00", priceSource: "MANUAL",
          toothNumbers: [16], surfaces: ["OCCLUSAL"], note: "Clinical note",
          restoration: { mode: "SINGLE_CROWN", materialCode: "SYNTHETIC", prostheticUnitCount: 1, referenceUnitPrice: "700.00", authorizedUnitPrice: "900.00", acceptanceContext: { reason: "private" } },
        }],
        treatmentPlan: { id: randomUUID(), version: 1, items: [{
          id: randomUUID(), description: "Synthetic plan item", estimatedCost: "2500.00",
          billingUnit: { agreedTotal: "2500.00", terms: [{ amount: "1000.00" }] },
        }] },
      }),
    };
    const service = new JourneyService(repository as never, {} as never);

    const visit: any = await service.getVisit(context, appointmentId);

    expect(visit).not.toHaveProperty("initialExamination");
    expect(visit).not.toHaveProperty("paymentNotes");
    expect(visit.serviceLines[0]).toMatchObject({ serviceName: "Synthetic service", toothNumbers: [16], note: "Clinical note" });
    for (const field of ["actualCharge", "referencePrice", "priceSource"])
      expect(visit.serviceLines[0]).not.toHaveProperty(field);
    expect(visit.serviceLines[0].restoration).toEqual({ mode: "SINGLE_CROWN", materialCode: "SYNTHETIC", prostheticUnitCount: 1 });
    expect(visit.serviceLines[0].restoration).not.toHaveProperty("referenceUnitPrice");
    expect(visit.serviceLines[0].restoration).not.toHaveProperty("authorizedUnitPrice");
    expect(visit.treatmentPlan.items[0]).not.toHaveProperty("estimatedCost");
    expect(visit.treatmentPlan.items[0]).not.toHaveProperty("billingUnit");
  });

  it("rejects monetary fields in an authenticated Doctor Visit draft before persistence", async () => {
    const context = contextWith(["visits.edit", "treatment_plans.manage"], ["DOCTOR"]);
    const visitId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorVisitMutation: vi.fn().mockResolvedValue({ id: visitId, patient_id: randomUUID(), doctor_id: randomUUID(), status: "DRAFT" }),
      saveVisitDraft: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.saveVisit(context, visitId, {
      expectedVersion: 1,
      serviceLines: [{ serviceId: randomUUID(), clinicalStatus: "COMPLETED", actualCharge: "900.00" }],
    })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    await expect(service.saveVisit(context, visitId, {
      expectedVersion: 1,
      paymentNotes: "Cashier-only note",
      serviceLines: [],
    })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    await expect(service.saveVisit(context, visitId, {
      expectedVersion: 1,
      serviceLines: [],
      treatmentPlan: { expectedVersion: null, items: [{ description: "Synthetic proposal", approvalStatus: "APPROVED" }] },
    })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT" });
    expect(repository.saveVisitDraft).not.toHaveBeenCalled();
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
        pending_diagnostic_count: 1,
        waiting_review_count: 0,
        has_current_proposal: false,
      }]),
    };
    const service = new JourneyService(repository as never, {} as never);

    const result = await service.orthodonticFiles(context, { scope: "all" });

    expect(result.items[0]).toMatchObject({ patientName: "Synthetic Orthodontic Patient", fileNumber: "CD-000002", pendingDiagnosticCount: 1, waitingReviewCount: 0, nextAction: "استلام أو ربط نتيجة الأشعة" });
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

  it("limits Reception appointment operations to the current Cairo business date", async () => {
    const reception = contextWith(["appointments.view"], ["RECEPTION"]);
    const repository: any = {
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
      confirmationLeadHours: vi.fn().mockResolvedValue(24),
      listAppointments: vi.fn().mockResolvedValue([]),
    };
    const service = new JourneyService(
      repository as never,
      {} as never,
      () => new Date("2026-10-13T21:30:00.000Z"),
    );

    await expect(service.listAppointments(reception, { date: "2026-10-13" }))
      .rejects.toMatchObject({ code: "RECEPTION_APPOINTMENTS_TODAY_ONLY", statusCode: 403 });
    await expect(service.listAppointments(reception, { date: "2026-10-15" }))
      .rejects.toMatchObject({ code: "RECEPTION_APPOINTMENTS_TODAY_ONLY", statusCode: 403 });
    await expect(service.listAppointments(reception, { dateFrom: "2026-10-14", dateTo: "2026-10-15" }))
      .rejects.toMatchObject({ code: "RECEPTION_APPOINTMENTS_TODAY_ONLY", statusCode: 403 });

    await expect(service.listAppointments(reception, { date: "2026-10-14" }))
      .resolves.toMatchObject({ date: "2026-10-14", items: [] });
    expect(repository.listAppointments).toHaveBeenCalledTimes(1);
  });

  it("preserves historical Owner access and future Call Center scheduling access", async () => {
    const repository: any = {
      clinicTimezone: vi.fn().mockResolvedValue("Africa/Cairo"),
      confirmationLeadHours: vi.fn().mockResolvedValue(24),
      listAppointments: vi.fn().mockResolvedValue([]),
    };
    const service = new JourneyService(
      repository as never,
      {} as never,
      () => new Date("2026-10-13T21:30:00.000Z"),
    );

    await expect(service.listAppointments(contextWith(["appointments.view"], ["OWNER"]), { date: "2026-10-01" }))
      .resolves.toMatchObject({ date: "2026-10-01" });
    await expect(service.listAppointments(contextWith(["appointments.view"], ["CALL_CENTER"]), { date: "2026-10-20" }))
      .resolves.toMatchObject({ date: "2026-10-20" });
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
    expect(repository.financeList).toHaveBeenLastCalledWith(reception.clinic.id, "payments", expect.any(Date), expect.any(Date), [reception.branches[0].id], undefined);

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
      createOrthodonticCase: vi.fn().mockResolvedValue({ id: randomUUID(), origin_branch_id: context.branches[0].id, responsible_doctor_id: responsibleDoctorId }),
    };
    const service = new JourneyService(repository as never, {} as never);
    await expect(service.createOrthodonticCase(context, appointmentId, { diagnosisSummary: "Synthetic case" })).rejects.toMatchObject({ code: "ORTHODONTIC_CASE_DOCTOR_MISMATCH", statusCode: 403 });
  });

  it("starts an orthodontic case from the normal dental examination without requiring a separate orthodontic exam", async () => {
    const context = contextWith(["visits.edit"], ["DOCTOR"]); const appointmentId = randomUUID(); const doctorId = randomUUID(); const patientId = randomUUID();
    const created = { id: randomUUID(), origin_branch_id: context.branches[0].id, patient_id: patientId, responsible_doctor_id: doctorId, version: 1 };
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, clinic_id: context.clinic.id, branch_id: context.branches[0].id, patient_id: patientId, doctor_id: doctorId, purpose: "DENTAL_EXAM" }),
      createOrthodonticCase: vi.fn().mockResolvedValue({ ...created, source_visit_id: randomUUID() }),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.createOrthodonticCase(context, appointmentId, { diagnosisSummary: "Possible orthodontic case after general examination" })).resolves.toEqual(created);
    expect(repository.createOrthodonticCase).toHaveBeenCalledWith(expect.objectContaining({ patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id }));
  });

  it("records a diagnostic request through the authorized orthodontic appointment and case version", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID();
    const caseId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const created = { id: randomUUID(), case_id: caseId, requested_study: "Panoramic radiograph", clinical_reason: "Assess impacted teeth", status: "REQUESTED" };
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "ORTHODONTIC_EXAM" }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 2 }),
      createOrthodonticDiagnosticRequest: vi.fn().mockResolvedValue({ request: created, caseVersion: 3 }),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.requestOrthodonticDiagnostic(context, appointmentId, {
      expectedCaseVersion: 2,
      requestedStudy: "Panoramic radiograph",
      clinicalReason: "Assess impacted teeth",
    })).resolves.toMatchObject({ id: created.id, status: "REQUESTED", caseVersion: 3 });
    expect(repository.createOrthodonticDiagnosticRequest).toHaveBeenCalledWith(expect.objectContaining({ clinicId: context.clinic.id, caseId, expectedCaseVersion: 2, actorUserId: context.user.id, doctorId }));
  });

  it("records received paper diagnostic evidence separately from Doctor review", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID(); const requestId = randomUUID(); const caseId = randomUUID(); const patientId = randomUUID(); const doctorId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "DENTAL_EXAM" }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 3 }),
      diagnosticRequestForCase: vi.fn().mockResolvedValue({ id: requestId, status: "REQUESTED" }),
      createOrthodonticPaperDiagnosticResult: vi.fn().mockResolvedValue({ result: { id: randomUUID(), title: "Panoramic paper result", document_date: "2026-11-10", note: "Patient supplied original was reviewed in clinic" }, caseVersion: 4 }),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.recordOrthodonticPaperDiagnosticResult(context, appointmentId, requestId, {
      expectedCaseVersion: 3,
      title: "Panoramic paper result",
      documentDate: "2026-11-10",
      note: "Patient supplied original was reviewed in clinic",
    })).resolves.toMatchObject({ evidenceKind: "PAPER", title: "Panoramic paper result", caseVersion: 4 });
    expect(repository.createOrthodonticPaperDiagnosticResult).toHaveBeenCalledWith(expect.objectContaining({ caseId, requestId, expectedCaseVersion: 3, actorUserId: context.user.id }));
    expect(repository.reviewOrthodonticDiagnostic).toBeUndefined();
  });

  it("requires clinical document permission and exact case attachment identity before linking a result", async () => {
    const appointmentId = randomUUID();
    const requestId = randomUUID();
    const attachmentId = randomUUID();
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const repository: any = { transaction: vi.fn() };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.linkOrthodonticDiagnosticResult(context, appointmentId, requestId, {
      expectedCaseVersion: 3,
      attachmentId,
    })).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("rejects a same-branch document permission holder without the responsible Doctor live relationship", async () => {
    const context = contextWith(["patients.view_clinical", "patient_documents.list", "patient_documents.upload_clinical", "patient_documents.download_clinical"], ["OWNER"]);
    const appointmentId = randomUUID();
    const requestId = randomUUID();
    const attachmentId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const caseId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAppointment: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "ORTHODONTIC_EXAM" }),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue(undefined),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 4 }),
      diagnosticRequestForCase: vi.fn().mockResolvedValue({ id: requestId, status: "RESULT_ATTACHED" }),
      diagnosticAttachmentForCase: vi.fn().mockResolvedValue({ id: attachmentId }),
      linkOrthodonticDiagnosticResult: vi.fn().mockResolvedValue({ result: { id: randomUUID() }, caseVersion: 5 }),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.linkOrthodonticDiagnosticResult(context, appointmentId, requestId, {
      expectedCaseVersion: 4,
      attachmentId,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_WORKSPACE_NOT_FOUND", statusCode: 404 });
    expect(repository.lockAuthorizedDoctorAppointmentMutation).toHaveBeenCalledWith(
      context.clinic.id,
      appointmentId,
      context.user.id,
      [
        ["patients.view_clinical"],
        ["patient_documents.list"],
        ["patient_documents.upload_clinical"],
        ["patient_documents.download_clinical"],
      ],
    );
    expect(repository.linkOrthodonticDiagnosticResult).not.toHaveBeenCalled();
  });

  it("requires clinical document read permission before recording findings from a linked result", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const repository: any = { transaction: vi.fn() };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.reviewOrthodonticDiagnostic(context, randomUUID(), randomUUID(), {
      expectedCaseVersion: 4,
      findings: "Synthetic findings",
    })).rejects.toMatchObject({ code: "AUTH_FORBIDDEN", statusCode: 403 });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("fails closed when a linked diagnostic result is no longer available", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical", "patient_documents.list", "patient_documents.download_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID();
    const requestId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const caseId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "ORTHODONTIC_EXAM" }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 4 }),
      diagnosticRequestForCase: vi.fn().mockResolvedValue({ id: requestId, status: "RESULT_ATTACHED" }),
      availableDiagnosticResultForRequest: vi.fn().mockResolvedValue(undefined),
      reviewOrthodonticDiagnostic: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.reviewOrthodonticDiagnostic(context, appointmentId, requestId, {
      expectedCaseVersion: 4,
      findings: "Synthetic findings",
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED", statusCode: 409 });
    expect(repository.reviewOrthodonticDiagnostic).not.toHaveBeenCalled();
  });

  it("blocks a treatment proposal until every diagnostic request has Doctor findings", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const caseId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "ORTHODONTIC_EXAM" }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 4 }),
      lockDiagnosticEvidenceForCase: vi.fn().mockResolvedValue([]),
      orthodonticDiagnosticSummary: vi.fn().mockResolvedValue({ total: 2, reviewed: 1 }),
      createOrthodonticProposal: vi.fn(),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.proposeOrthodonticTreatment(context, appointmentId, {
      expectedCaseVersion: 4,
      proposedTreatment: "Fixed appliance treatment",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    })).rejects.toMatchObject({ code: "ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED", statusCode: 409 });
    expect(repository.createOrthodonticProposal).not.toHaveBeenCalled();
  });

  it("creates a clinical-only proposal after reviewed diagnostics without accepting financial fields", async () => {
    const context = contextWith(["visits.edit", "patients.view_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const caseId = randomUUID();
    const repository: any = {
      transaction: async (work: (repo: typeof repository) => Promise<unknown>) => work(repository),
      lockAuthorizedDoctorAppointmentMutation: vi.fn().mockResolvedValue({ id: appointmentId, patient_id: patientId, doctor_id: doctorId, branch_id: context.branches[0].id, purpose: "ORTHODONTIC_EXAM" }),
      lockActiveOrthodonticCase: vi.fn().mockResolvedValue({ id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, origin_branch_id: context.branches[0].id, version: 5 }),
      lockDiagnosticEvidenceForCase: vi.fn().mockResolvedValue([]),
      orthodonticDiagnosticSummary: vi.fn().mockResolvedValue({ total: 1, reviewed: 1 }),
      createOrthodonticProposal: vi.fn().mockResolvedValue({ proposal: { id: randomUUID(), case_id: caseId, version: 1, proposed_treatment: "Fixed appliance treatment", expected_duration_months: 18, follow_up_interval_days: 28, follow_up_duration_minutes: 15, status: "CURRENT" }, caseVersion: 6 }),
    };
    const service = new JourneyService(repository as never, {} as never);

    await expect(service.proposeOrthodonticTreatment(context, appointmentId, {
      expectedCaseVersion: 5,
      proposedTreatment: "Fixed appliance treatment",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
      agreedTotal: "10000.00",
    })).rejects.toMatchObject({ code: "JOURNEY_INVALID_INPUT", details: { fields: ["agreedTotal"] } });
    expect(repository.createOrthodonticProposal).not.toHaveBeenCalled();

    await expect(service.proposeOrthodonticTreatment(context, appointmentId, {
      expectedCaseVersion: 5,
      proposedTreatment: "Fixed appliance treatment",
      expectedDurationMonths: 18,
      followUpIntervalDays: 28,
      followUpDurationMinutes: 15,
    })).resolves.toBeTruthy();
    expect(repository.lockDiagnosticEvidenceForCase).toHaveBeenCalledWith(context.clinic.id, caseId, patientId, context.branches[0].id);
  });

  it("does not expose diagnostic attachment metadata through the workspace without document permissions", async () => {
    const context = contextWith(["visits.view", "patients.view_clinical"], ["DOCTOR"]);
    const appointmentId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const caseId = randomUUID();
    const repository: any = {
      doctorIdForUser: vi.fn().mockResolvedValue(doctorId),
      visitByAppointment: vi.fn().mockResolvedValue(null),
      orthodonticWorkspace: vi.fn().mockResolvedValue({
        appointment: { id: appointmentId, patient_id: patientId, patient_name: "Synthetic Patient", file_number: "CD-100001", doctor_id: doctorId, doctor_name: "Synthetic Doctor", branch_id: context.branches[0].id, planned_start_at: new Date(), journey_state: "WAITING", outcome: null, purpose: "ORTHODONTIC_EXAM", version: 1 },
        orthodonticCase: { id: caseId, patient_id: patientId, responsible_doctor_id: doctorId, responsible_doctor_name: "Synthetic Doctor", treatment_plan_id: null, diagnosis_summary: "Synthetic case", actual_start_date: null, clinical_stage: "ASSESSMENT", estimated_duration_months: null, status: "ACTIVE", version: 4, created_at: new Date() },
        diagnostics: [{ id: randomUUID(), case_id: caseId, requested_study: "Panoramic radiograph", clinical_reason: "Assess anatomy", status: "RESULT_ATTACHED", reviewed_findings: null, reviewed_at: null, created_at: new Date(), results: [{ id: randomUUID(), attachment_id: randomUUID(), title: "Private diagnostic title", category: "RADIOGRAPH", linked_at: new Date() }] }],
        diagnosticAttachments: [{ id: randomUUID(), title: "Private available title", category: "RADIOGRAPH", available_at: new Date() }],
        currentProposal: null,
        notes: [],
        total: 0,
      }),
    };
    const service = new JourneyService(repository as never, {} as never);

    const workspace: any = await service.orthodonticWorkspace(context, appointmentId, {});

    expect(workspace.diagnostics[0].results).toEqual([]);
    expect(workspace.diagnosticAttachments).toEqual([]);
    expect(JSON.stringify(workspace)).not.toContain("Private diagnostic title");
    expect(JSON.stringify(workspace)).not.toContain("Private available title");
    expect(repository.orthodonticWorkspace).toHaveBeenCalledWith(context.clinic.id, appointmentId, 10, 0, false);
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
      unresolvedCompletedServiceLines: vi.fn().mockResolvedValue([]),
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
    const plannedStartAt=new Date("2026-11-13T09:00:00.000Z");
    const repository:any={transaction:async(work:any)=>work(repository),lockAuthorizedDoctorVisitMutation:vi.fn().mockResolvedValue({id:visitId,appointment_id:appointmentId,patient_id:patientId,doctor_id:doctorId,status:"DRAFT",version:2}),doctorContext:vi.fn().mockResolvedValue({user_id:doctor.user.id}),lockAppointment:vi.fn(async()=>({id:appointmentId,branch_id:doctor.branches[0].id,journey_state:state,version})),cashierPayableAmount:vi.fn(async()=>remaining),updateAppointment:vi.fn(async(_c:string,_id:string,expected:number,fields:any)=>{if(expected!==version)return null;state=fields.journey_state;version+=1;return{id:appointmentId}}),appointment:vi.fn(async()=>({id:appointmentId,clinicId:doctor.clinic.id,branchId:doctor.branches[0].id,patientId,patientName:"Synthetic Patient",fileNumber:"CD-100",phone:"01000000000",email:"private@example.invalid",address:"Private address",doctorId,doctorName:"Synthetic Doctor",plannedStartAt,plannedEndAt:new Date(plannedStartAt.getTime()+30*60_000),durationMinutes:30,source:"RECEPTION",purpose:"TREATMENT_SESSION",journeyState:state,version,quotedAmount:"900.00",initialExamination:{feeAmount:"150.00"},communicationNote:"Private call note"})),visitById:vi.fn().mockResolvedValue({id:visitId,appointmentId,patientId,doctorId,status:"DRAFT",version:2,serviceLines:[]}),visitByAppointment:vi.fn(async()=>({id:visitId,appointmentId,patientId,doctorId,status:"DRAFT",version:2,serviceLines:[]}))};
    const service=new JourneyService(repository as never,{} as never);
    const handoff = await service.sendVisitToCashier(doctor,visitId,{expectedVisitVersion:2,expectedAppointmentVersion:3});
    expect(handoff).not.toHaveProperty("amountDue");
    expect(handoff.appointment).toMatchObject({id:appointmentId,patientId,journeyState:"AWAITING_PAYMENT"});
    expect(handoff.appointment).not.toHaveProperty("phone");
    expect(handoff.appointment).not.toHaveProperty("email");
    expect(handoff.appointment).not.toHaveProperty("address");
    expect(handoff.appointment).not.toHaveProperty("quotedAmount");
    expect(handoff.appointment).not.toHaveProperty("initialExamination");
    expect(handoff.appointment).not.toHaveProperty("communicationNote");
    const replay = await service.sendVisitToCashier(doctor,visitId,{expectedVisitVersion:2,expectedAppointmentVersion:4});
    expect(replay).toEqual(handoff);
    expect(state).toBe("AWAITING_PAYMENT");
    await expect(service.confirmCashierPayment(reception,appointmentId,{expectedAppointmentVersion:4})).rejects.toMatchObject({code:"CASHIER_PAYMENT_STILL_DUE"});
    remaining="0.00";
    await expect(service.confirmCashierPayment(reception,appointmentId,{expectedAppointmentVersion:4})).resolves.toBeTruthy();
    expect(state).toBe("READY_TO_RETURN_TO_DOCTOR");
    expect(repository.lockAuthorizedDoctorVisitMutation).toHaveBeenCalledTimes(2);
    expect(repository.visitByAppointment).toHaveBeenCalledTimes(2);
  });

});
