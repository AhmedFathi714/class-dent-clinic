import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { AuthContext } from "../auth/auth.types";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { PatientService } from "./application/patient.service";
import type { PatientAuditEvent, PatientAuditWriter } from "./contracts/patient-audit-writer";
import type { PatientRepository } from "./contracts/patient.repository";
import type { PatientHistoryReader } from "./contracts/patient-history-reader";
import type { PatientTransaction, PatientUnitOfWork } from "./contracts/patient-unit-of-work";
import { createPatientRouter } from "./patient.routes";
import type {
  DuplicatePatientCandidate,
  Patient,
  PatientHistoryPage,
  PatientPage,
  PatientSearchCriteria,
  PatientUpdateFields,
  PatientWriteFields,
} from "./patient.types";

const CLINIC_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLINIC_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const BRANCH_A = "33333333-3333-4333-8333-333333333333";
const ALL_PERMISSIONS = [
  "patients.search",
  "patients.view",
  "patients.create",
  "patients.update",
  "patients.deactivate",
  "patients.reactivate",
  "patients.view_clinical",
  "clinical.visit.edit",
];

function context(clinicId: string, userId: string, permissions = ALL_PERMISSIONS): AuthContext {
  return {
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: userId, username: "tester", email: "test@example.com", name: "Tester", initials: "T", status: "ACTIVE" },
    clinic: { id: clinicId, name: "Clinic" },
    branches: [{ id: BRANCH_A, name: "Main" }],
    roles: ["OWNER"],
    permissions,
  };
}

class TestAuthenticator implements RequestAuthenticator {
  async authenticateRequest(token: string) {
    if (token === "all") return { context: context(CLINIC_A, USER_A), sessionId: "session-a" };
    if (token === "clinic-b") return { context: context(CLINIC_B, USER_B), sessionId: "session-b" };
    if (token === "limited") return { context: context(CLINIC_A, USER_A, []), sessionId: "session-limited" };
    if (token === "call-center") {
      return {
        context: { ...context(CLINIC_A, USER_A, ["patients.search", "patients.view", "patients.create"]), roles: ["CALL_CENTER"] as AuthContext["roles"] },
        sessionId: "session-call-center",
      };
    }
    if (token === "doctor") {
      return {
        context: { ...context(CLINIC_A, USER_A, ["patients.view", "patients.view_clinical", "clinical.visit.edit"]), roles: ["DOCTOR"] as AuthContext["roles"] },
        sessionId: "session-doctor",
      };
    }
    if (token === "doctor-expanded") {
      return {
        context: {
          ...context(CLINIC_A, USER_A, ["patients.search", "patients.view", "patients.create", "patients.update", "patients.view_clinical", "clinical.visit.edit"]),
          roles: ["DOCTOR"] as AuthContext["roles"],
        },
        sessionId: "session-doctor-expanded",
      };
    }
    if (token === "doctor-reception-expanded") {
      return {
        context: {
          ...context(CLINIC_A, USER_A, ["patients.search", "patients.view", "patients.create", "patients.update", "patients.view_clinical", "clinical.visit.edit"]),
          roles: ["DOCTOR", "RECEPTION"] as AuthContext["roles"],
        },
        sessionId: "session-doctor-reception-expanded",
      };
    }
    throw new Error("bad token");
  }
}

class MemoryAudit implements PatientAuditWriter, PatientHistoryReader {
  events: PatientAuditEvent[] = [];
  async record(event: PatientAuditEvent) { this.events.push(event); }

  async list(clinicId: string, patientId: string, page: number, limit: number, actions: PatientAuditEvent["action"][]): Promise<PatientHistoryPage> {
    const matching = this.events.filter((event) => event.clinicId === clinicId && event.patientId === patientId && actions.includes(event.action)).reverse();
    const items = matching.slice((page - 1) * limit, page * limit).map((event, index) => ({
      id: `audit-${index}`,
      type: event.action,
      occurredAt: new Date(),
      actor: { id: event.actorUserId, displayName: "Tester" },
      changes: Object.entries(event.metadata?.changes ?? {}).map(([field, change]) => ({
        field,
        from: change.before,
        to: change.after,
      })),
      reason: event.reason ?? null,
    }));
    return {
      items,
      page,
      limit,
      total: matching.length,
      totalPages: matching.length ? Math.ceil(matching.length / limit) : 0,
    };
  }
}

class MemoryUnitOfWork implements PatientUnitOfWork {
  constructor(private readonly patients: PatientRepository, private readonly audit: PatientAuditWriter) {}
  execute<T>(work: (transaction: PatientTransaction) => Promise<T>): Promise<T> {
    return work({ patients: this.patients, audit: this.audit });
  }
}

class MemoryPatients implements PatientRepository {
  private registrationOrigins = new Map<string, { patientId: string; branchId: string }>();
  async lockRegistration() {}
  async findByRegistrationKey(clinicId: string, actorUserId: string, idempotencyKey: string) {
    const origin = this.registrationOrigins.get(`${clinicId}:${actorUserId}:${idempotencyKey}`);
    if (!origin) return null;
    const patient = await this.findById(clinicId, origin.patientId);
    return patient ? { patient, branchId: origin.branchId } : null;
  }
  async recordRegistrationOrigin(clinicId: string, patientId: string, branchId: string, actorUserId: string, idempotencyKey: string) {
    this.registrationOrigins.set(`${clinicId}:${actorUserId}:${idempotencyKey}`, { patientId, branchId });
  }
  branchAccess = true;
  async patientHasBranchRelationship() { return this.branchAccess; }
  clinicalAccess = true;
  doctorSearchPatientIds = new Set<string>();
  async doctorCanAccessPatient() { return this.clinicalAccess; }
  async findByIdForDoctor(clinicId: string, _userId: string, patientId: string) {
    return this.clinicalAccess ? this.findById(clinicId, patientId) : null;
  }
  async appointmentBelongsToPatientInBranches() { return true; }
  async healthIntakes() { return []; }
  async createHealthIntake() { return null; }
  async lockHealthIntake() { return null; }
  async confirmHealthIntake() { return null; }
  blockers = { inProgressVisits: 0, futureAppointments: 0, activeTreatmentPlans: 0, financialBalance: "0.00", availableCredit: "0.00", openFollowUps: 0 };
  medical = new Map<string, { allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }>; version: number; updatedAt: Date; lastReviewedAt: Date; reviewedBy: string; history: Array<{ version: number; reviewedAt: Date; reviewedBy: string }> }>();
  async deactivationBlockers() { return this.blockers; }
  async medicalSafety(clinicId: string, patientId: string) { return this.medical.get(`${clinicId}:${patientId}`) ?? null; }
  async saveMedicalSafety(clinicId: string, patientId: string, _actorUserId: string, expectedVersion: number, input: { allergies: string | null; chronicConditions: string | null; currentMedications: string | null; importantMedicalNotes: string | null; questionnaire: Record<string, { answer: "YES" | "NO" | "NOT_RECORDED"; details: string | null }> }) {
    const key = `${clinicId}:${patientId}`; const current = this.medical.get(key); if ((current?.version ?? 0) !== expectedVersion) return null;
    const reviewedAt = new Date(); const value = { ...input, version: expectedVersion + 1, updatedAt: reviewedAt, lastReviewedAt: reviewedAt, reviewedBy: "Doctor", history: [{ version: expectedVersion + 1, reviewedAt, reviewedBy: "Doctor" }] }; this.medical.set(key, value); return value;
  }
  async dentalChart() { return []; }
  async addDentalChartEvent(_clinicId: string, _patientId: string, actorUserId: string, _branchIds: string[], input: { toothNumber: number; eventType: string; condition: string; surfaces: string[]; notes: string | null; visitId: string | null; treatmentPlanItemId: string | null }) { return { id: "dental-event", recordedBy: actorUserId, recordedAt: new Date(), ...input }; }
  patients: Patient[] = [];
  private ids = 0;

  async create(clinicId: string, actorUserId: string, input: PatientWriteFields): Promise<Patient> {
    const now = new Date();
    const suffix = String(++this.ids).padStart(12, "0");
    const patient: Patient = {
      id: `00000000-0000-4000-8000-${suffix}`,
      clinicId,
      fileNumber: null,
      fileNumberIssuedAt: null,
      fileNumberIssuedBy: null,
      ...input,
      status: "ACTIVE",
      createdBy: actorUserId,
      updatedBy: actorUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.patients.push(patient);
    return patient;
  }

  async search(clinicId: string, criteria: PatientSearchCriteria): Promise<PatientPage> {
    const query = criteria.query?.toLowerCase();
    const filtered = this.patients.filter((patient) => patient.clinicId === clinicId)
      .filter((patient) => !criteria.status || patient.status === criteria.status)
      .filter((patient) => !query
        || patient.fullName.toLowerCase().includes(query)
        || patient.fileNumber?.toLowerCase().includes(query)
        || patient.normalizedPhone.includes(criteria.normalizedPhoneQuery ?? query));
    const start = (criteria.page - 1) * criteria.limit;
    return {
      items: filtered.slice(start, start + criteria.limit),
      page: criteria.page,
      limit: criteria.limit,
      total: filtered.length,
      totalPages: filtered.length ? Math.ceil(filtered.length / criteria.limit) : 0,
    };
  }

  async searchForDoctor(clinicId: string, _userId: string, _branchIds: string[], criteria: PatientSearchCriteria): Promise<PatientPage> {
    const query = criteria.query?.toLowerCase();
    const filtered = this.patients.filter((patient) => patient.clinicId === clinicId && this.doctorSearchPatientIds.has(patient.id))
      .filter((patient) => !criteria.status || patient.status === criteria.status)
      .filter((patient) => !query
        || patient.fullName.toLowerCase().includes(query)
        || patient.fileNumber?.toLowerCase().includes(query));
    const start = (criteria.page - 1) * criteria.limit;
    return {
      items: filtered.slice(start, start + criteria.limit),
      page: criteria.page,
      limit: criteria.limit,
      total: filtered.length,
      totalPages: filtered.length ? Math.ceil(filtered.length / criteria.limit) : 0,
    };
  }

  async findById(clinicId: string, patientId: string) {
    return this.patients.find((patient) => patient.clinicId === clinicId && patient.id === patientId) ?? null;
  }

  async update(clinicId: string, patientId: string, actorUserId: string, input: PatientUpdateFields) {
    const patient = await this.findById(clinicId, patientId);
    if (!patient) return null;
    Object.assign(patient, input, { updatedBy: actorUserId, updatedAt: new Date() });
    return patient;
  }

  async setActiveState(clinicId: string, patientId: string, actorUserId: string, active: boolean) {
    const patient = await this.findById(clinicId, patientId);
    if (!patient) return null;
    const status = active ? "ACTIVE" : "INACTIVE";
    if (patient.status === status) return { patient, changed: false };
    patient.status = status;
    patient.updatedBy = actorUserId;
    patient.updatedAt = new Date();
    return { patient, changed: true };
  }

  async findDuplicateCandidates(clinicId: string, input: PatientWriteFields): Promise<DuplicatePatientCandidate[]> {
    return this.patients.filter((patient) => patient.clinicId === clinicId).flatMap((patient) => {
      const reasons: DuplicatePatientCandidate["reasons"] = [];
      if (patient.normalizedPhone === input.normalizedPhone) reasons.push("SAME_PHONE");
      if (patient.fullName.toLowerCase() === input.fullName.toLowerCase()) reasons.push("SAME_NAME");
      if (input.dateOfBirth && patient.dateOfBirth === input.dateOfBirth) reasons.push("SAME_DATE_OF_BIRTH");
      return reasons.length ? [{ patient, reasons }] : [];
    });
  }
}

const validPatient = (overrides: Record<string, unknown> = {}) => ({
  fullName: "سارة محمد علي",
  phone: "0101 234 5678",
  ...overrides,
});

describe("Patient core API", () => {
  let repository: MemoryPatients;
  let audit: MemoryAudit;
  let app: express.Express;

  beforeEach(() => {
    repository = new MemoryPatients();
    audit = new MemoryAudit();
    app = express();
    app.use(express.json());
    app.use("/api/patients", createPatientRouter(
      new TestAuthenticator(),
      new PatientService(repository, new MemoryUnitOfWork(repository, audit), audit),
    ));
    app.use(notFoundMiddleware);
    app.use(errorMiddleware);
  });

  const api = () => request(app);
  const auth = (token = "all") => ({ Authorization: `Bearer ${token}` });
  const create = (body: Record<string, unknown> = validPatient(), token = "all") => api().post("/api/patients").set(auth(token)).send(body);

  it("returns 401 without authentication", async () => {
    expect((await api().get("/api/patients")).status).toBe(401);
  });

  it("returns 403 when a permission is missing", async () => {
    expect((await api().get("/api/patients").set(auth("limited"))).status).toBe(403);
  });

  it("allows Call Center to search and view but not update a patient", async () => {
    const patient = (await create(validPatient({ email: "patient.fixture@example.invalid", address: "Synthetic address" }), "call-center")).body.data.patient;
    const search = await api().get("/api/patients?q=سارة").set(auth("call-center"));
    const profile = await api().get(`/api/patients/${patient.id}`).set(auth("call-center"));
    expect(search.status).toBe(200);
    expect(profile.status).toBe(200);
    expect(profile.body.data).toEqual(expect.objectContaining({ id: patient.id, fullName: patient.fullName, phone: patient.phone }));
    expect(profile.body.data).not.toHaveProperty("email");
    expect(profile.body.data).not.toHaveProperty("address");
    expect(search.body.data.items[0]).not.toHaveProperty("email");
    expect((await api().patch(`/api/patients/${patient.id}`).set(auth("call-center")).send({ fullName: "غير مسموح" })).status).toBe(403);
  });

  it("projects an assigned Doctor patient profile without contact or non-clinical personal data", async () => {
    const patient = (await create(validPatient({
      secondaryPhone: "01111111111",
      email: "patient.fixture@example.invalid",
      dateOfBirth: "1994-04-12",
      gender: "female",
      address: "Synthetic address",
      emergencyContactName: "Synthetic contact",
      emergencyContactPhone: "01222222222",
      emergencyContactRelationship: "Relative",
      occupation: "Synthetic occupation",
      referralSource: "OTHER",
      referralSourceNote: "Synthetic referral",
    }))).body.data.patient;

    const response = await api().get(`/api/patients/${patient.id}`).set(auth("doctor"));

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: patient.id,
      fileNumber: null,
      fullName: patient.fullName,
      dateOfBirth: "1994-04-12",
      gender: "female",
      status: "ACTIVE",
    });
    for (const field of [
      "phone",
      "normalizedPhone",
      "secondaryPhone",
      "email",
      "address",
      "emergencyContactName",
      "emergencyContactPhone",
      "emergencyContactRelationship",
      "occupation",
      "referralSource",
      "referralSourceNote",
    ]) expect(response.body.data).not.toHaveProperty(field);
  });

  it("fails closed when a Doctor with expanded permissions searches outside the assigned clinical relationship", async () => {
    const assigned = (await create(validPatient({ fullName: "مريض مسند", phone: "01011112222" }))).body.data.patient;
    await create(validPatient({ fullName: "مريض غير مسند", phone: "01099998888" }));
    repository.doctorSearchPatientIds.add(assigned.id);

    const forbiddenPhoneLookup = await api().get("/api/patients?q=01099998888").set(auth("doctor-expanded"));
    const assignedPhoneLookup = await api().get("/api/patients?q=01011112222").set(auth("doctor-expanded"));
    const allowedNameLookup = await api().get("/api/patients?q=مريض مسند").set(auth("doctor-expanded"));

    expect(forbiddenPhoneLookup.status).toBe(200);
    expect(forbiddenPhoneLookup.body.data.total).toBe(0);
    expect(assignedPhoneLookup.body.data.total).toBe(0);
    expect(allowedNameLookup.body.data.items).toHaveLength(1);
    expect(allowedNameLookup.body.data.items[0]).toMatchObject({ id: assigned.id, fullName: "مريض مسند" });
    expect(allowedNameLookup.body.data.items[0]).not.toHaveProperty("phone");
  });

  it("denies Doctor identity creation and mutation even when administrative permissions are added accidentally", async () => {
    const patient = (await create(validPatient({ fullName: "مريض تعديل", phone: "01033334444" }))).body.data.patient;
    repository.doctorSearchPatientIds.add(patient.id);

    const duplicate = await create(validPatient({
      fullName: "مريض آخر",
      phone: "01033334444",
      allowPossibleDuplicate: true,
      idempotencyKey: "doctor-expanded-duplicate",
    }), "doctor-expanded");
    const updated = await api().patch(`/api/patients/${patient.id}`).set(auth("doctor-expanded")).send({ fullName: "مريض تعديل آمن" });

    expect(duplicate.status).toBe(403);
    expect(duplicate.body.error.code).toBe("AUTH_FORBIDDEN");
    expect(updated.status).toBe(403);
    expect(updated.body.error.code).toBe("AUTH_FORBIDDEN");
  });

  it("preserves authorized Patient identity work for a mixed Doctor and Reception account", async () => {
    repository.clinicalAccess = false;
    const created = await create(validPatient({
      fullName: "مريض دور مركب",
      phone: "01077778888",
      idempotencyKey: "doctor-reception-create",
    }), "doctor-reception-expanded");
    const updated = await api().patch(`/api/patients/${created.body.data.patient.id}`)
      .set(auth("doctor-reception-expanded"))
      .send({ fullName: "مريض دور مركب معدل" });

    expect(created.status).toBe(201);
    expect(created.body.data.patient.phone).toBe("01077778888");
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ fullName: "مريض دور مركب معدل", phone: "01077778888" });
  });

  it("keeps mixed Doctor and Reception clinical reads Doctor-scoped while preserving the Reception profile", async () => {
    const patient = (await create(validPatient({ fullName: "مريض دور سريري مركب", phone: "01088889999" }))).body.data.patient;
    await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 8, eventType: "FINDING", condition: "CARIES", surfaces: [] });
    repository.clinicalAccess = false;

    const profile = await api().get(`/api/patients/${patient.id}`).set(auth("doctor-reception-expanded"));
    const medical = await api().get(`/api/patients/${patient.id}/medical-safety`).set(auth("doctor-reception-expanded"));
    const intakes = await api().get(`/api/patients/${patient.id}/health-intakes`).set(auth("doctor-reception-expanded"));
    const chart = await api().get(`/api/patients/${patient.id}/dental-chart`).set(auth("doctor-reception-expanded"));
    const history = await api().get(`/api/patients/${patient.id}/history`).set(auth("doctor-reception-expanded"));

    expect(profile.status).toBe(200);
    expect(profile.body.data.phone).toBe("01088889999");
    expect(medical.status).toBe(403);
    expect(medical.body.error.code).toBe("PATIENT_CLINICAL_ACCESS_FORBIDDEN");
    expect(intakes.status).toBe(403);
    expect(intakes.body.error.code).toBe("PATIENT_CLINICAL_ACCESS_FORBIDDEN");
    expect(chart.status).toBe(403);
    expect(chart.body.error.code).toBe("PATIENT_CLINICAL_ACCESS_FORBIDDEN");
    expect(history.status).toBe(200);
    expect(history.body.data.items.map((item: { type: string }) => item.type)).toEqual(["PATIENT_CREATED"]);
  });

  it("rejects a Doctor mutation outside the assigned clinical relationship", async () => {
    const patient = (await create(validPatient({ fullName: "مريض غير مسند", phone: "01055556666" }))).body.data.patient;
    repository.clinicalAccess = false;

    const response = await api().patch(`/api/patients/${patient.id}`).set(auth("doctor-expanded")).send({ fullName: "تعديل غير مسموح" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("AUTH_FORBIDDEN");
  });

  it("registers a patient without issuing an official clinic file", async () => {
    const response = await create();
    expect(response.status).toBe(201);
    expect(response.body.data.patient.fileNumber).toBeNull();
    expect(response.body.data.patient.fileNumberIssuedAt).toBeNull();
    expect(response.body.data.patient.fileNumberIssuedBy).toBeNull();
    expect(response.body.data.patient.clinicId).toBe(CLINIC_A);
    expect(response.body.data.patient.phone).toBe("0101 234 5678");
    expect(response.body.data.patient.normalizedPhone).toBe("201012345678");
  });

  it("validates required fields", async () => {
    const response = await create({ fullName: "س" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("PATIENT_INVALID_INPUT");
  });

  it.each([
    ["invalid email", validPatient({ email: "not-an-email" })],
    ["invalid date", validPatient({ dateOfBirth: "2024-02-30" })],
    ["future date", validPatient({ dateOfBirth: "2999-01-01" })],
  ])("rejects %s", async (_case, body) => {
    const response = await create(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("PATIENT_INVALID_INPUT");
  });

  it.each(["page=0", "limit=0", "limit=101", "status=UNKNOWN"])("rejects invalid list query %s", async (query) => {
    const response = await api().get(`/api/patients?${query}`).set(auth());
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("PATIENT_INVALID_INPUT");
  });

  it("persists optional demographic and emergency fields", async () => {
    const response = await create(validPatient({
      secondaryPhone: "01111111111", email: "Sara@Example.com", dateOfBirth: "1994-04-12",
      gender: "female", address: "الشيخ زايد", emergencyContactName: "محمد علي", emergencyContactPhone: "01222222222",
    }));
    expect(response.status).toBe(201);
    expect(response.body.data.patient).toMatchObject({ email: "sara@example.com", dateOfBirth: "1994-04-12", gender: "female" });
  });

  it("rejects client-controlled clinic and file number fields", async () => {
    const response = await create(validPatient({ clinicId: CLINIC_B, fileNumber: "EVIL-1" }));
    expect(response.status).toBe(400);
  });

  it("searches by patient name", async () => {
    await create();
    const response = await api().get("/api/patients?q=سارة").set(auth());
    expect(response.body.data.total).toBe(1);
  });

  it("searches by normalized phone", async () => {
    await create();
    const response = await api().get("/api/patients?q=01012345678").set(auth());
    expect(response.body.data.total).toBe(1);
  });

  it("searches by file number", async () => {
    const patient = (await create()).body.data.patient;
    const stored = repository.patients.find((item) => item.id === patient.id)!;
    stored.fileNumber = "CA-000001";
    stored.fileNumberIssuedAt = new Date();
    stored.fileNumberIssuedBy = USER_A;
    const response = await api().get("/api/patients?q=CA-000001").set(auth());
    expect(response.body.data.total).toBe(1);
  });

  it("filters by status", async () => {
    const patient = (await create()).body.data.patient;
    await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({});
    const response = await api().get("/api/patients?status=ACTIVE").set(auth());
    expect(response.body.data.total).toBe(0);
  });

  it("paginates search results", async () => {
    await create();
    await create(validPatient({ fullName: "مريض ثان", phone: "01000000002" }));
    const response = await api().get("/api/patients?page=2&limit=1").set(auth());
    expect(response.body.data).toMatchObject({ page: 2, limit: 1, total: 2, totalPages: 2 });
    expect(response.body.data.items).toHaveLength(1);
  });

  it("gets a patient by id", async () => {
    const patient = (await create()).body.data.patient;
    expect((await api().get(`/api/patients/${patient.id}`).set(auth())).body.data.id).toBe(patient.id);
  });

  it("fails closed when a full patient workspace has no relationship to an authorized branch", async () => {
    const patient = (await create()).body.data.patient;
    repository.branchAccess = false;
    const denied = await api().get(`/api/patients/${patient.id}`).set(auth());
    const missing = await api().get("/api/patients/99999999-9999-4999-8999-999999999999").set(auth());
    expect(denied.status).toBe(404);
    expect(denied.body.error.code).toBe("PATIENT_NOT_FOUND");
    expect(denied.body.error).toMatchObject(missing.body.error);
    expect((await api().get(`/api/patients/${patient.id}`).set(auth("call-center"))).status).toBe(200);
  });

  it("does not expose a patient across clinics", async () => {
    const patient = (await create()).body.data.patient;
    expect((await api().get(`/api/patients/${patient.id}`).set(auth("clinic-b"))).status).toBe(404);
  });

  it("updates allowed patient fields", async () => {
    const patient = (await create()).body.data.patient;
    const response = await api().patch(`/api/patients/${patient.id}`).set(auth()).send({ fullName: "سارة محمد حسن" });
    expect(response.body.data.fullName).toBe("سارة محمد حسن");
  });

  it("does not update a patient across clinics", async () => {
    const patient = (await create()).body.data.patient;
    const response = await api().patch(`/api/patients/${patient.id}`).set(auth("clinic-b")).send({ fullName: "غير مسموح" });
    expect(response.status).toBe(404);
  });

  it("does not deactivate or reactivate a patient across clinics", async () => {
    const patient = (await create()).body.data.patient;
    const deactivate = await api().post(`/api/patients/${patient.id}/deactivate`).set(auth("clinic-b")).send({});
    const reactivate = await api().post(`/api/patients/${patient.id}/reactivate`).set(auth("clinic-b")).send({});
    expect(deactivate.status).toBe(404);
    expect(reactivate.status).toBe(404);
    expect(repository.patients[0].status).toBe("ACTIVE");
  });

  it("deactivates without deleting the patient", async () => {
    const patient = (await create()).body.data.patient;
    const response = await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({ reason: "duplicate record" });
    expect(response.body.data.status).toBe("INACTIVE");
    expect(repository.patients).toHaveLength(1);
  });

  it("blocks deactivation while operational obligations remain", async () => {
    const patient = (await create()).body.data.patient; repository.blockers = { inProgressVisits: 0, futureAppointments: 2, activeTreatmentPlans: 1, financialBalance: "400.00", availableCredit: "0.00", openFollowUps: 1 };
    const response = await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({ reason: "requested" });
    expect(response.status).toBe(409); expect(response.body.error.code).toBe("PATIENT_DEACTIVATION_BLOCKED"); expect(response.body.error.details.blockers).toMatchObject({ futureAppointments: 2, financialBalance: "400.00" }); expect(repository.patients[0].status).toBe("ACTIVE");
  });

  it("blocks deactivation while authoritative prepaid credit remains available", async () => {
    const patient = (await create()).body.data.patient;
    repository.blockers = { inProgressVisits: 0, futureAppointments: 0, activeTreatmentPlans: 0, financialBalance: "0.00", availableCredit: "250.00", openFollowUps: 0 };
    const response = await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({ reason: "requested" });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({ code: "PATIENT_DEACTIVATION_BLOCKED", details: { blockers: { financialBalance: "0.00", availableCredit: "250.00" } } });
    expect(repository.patients[0].status).toBe("ACTIVE");
  });

  it("reactivates an inactive patient", async () => {
    const patient = (await create()).body.data.patient;
    await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({});
    const response = await api().post(`/api/patients/${patient.id}/reactivate`).set(auth()).send({});
    expect(response.body.data.status).toBe("ACTIVE");
  });

  it("does not expose a hard-delete route", async () => {
    const patient = (await create()).body.data.patient;
    expect((await api().delete(`/api/patients/${patient.id}`).set(auth())).status).toBe(404);
  });

  it("returns a structured conflict before inserting a possible duplicate", async () => {
    await create();
    const response = await create(validPatient({ fullName: "منى إبراهيم" }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("POSSIBLE_PATIENT_DUPLICATE");
    expect(response.body.error.details.duplicateCandidates[0]).toMatchObject({
      patient: { fileNumber: null, fullName: "سارة محمد علي" },
      reasons: ["SAME_PHONE"],
    });
    expect(repository.patients).toHaveLength(1);
  });

  it("creates a shared-phone patient only after explicit duplicate override", async () => {
    await create();
    const response = await create(validPatient({ fullName: "منى إبراهيم", allowPossibleDuplicate: true }));
    expect(response.status).toBe(201);
    expect(response.body.data.duplicateCandidates[0].reasons).toContain("SAME_PHONE");
    expect(repository.patients).toHaveLength(2);
  });

  it("reports matching name and date of birth as duplicate signals", async () => {
    await create(validPatient({ dateOfBirth: "1994-04-12" }));
    const response = await create(validPatient({ phone: "01111111111", dateOfBirth: "1994-04-12" }));
    expect(response.status).toBe(409);
    expect(response.body.error.details.duplicateCandidates[0].reasons)
      .toEqual(expect.arrayContaining(["SAME_NAME", "SAME_DATE_OF_BIRTH"]));
  });

  it("audits an explicit duplicate override without copying patient PII", async () => {
    await create();
    await create(validPatient({ fullName: "منى إبراهيم", allowPossibleDuplicate: true }));
    const metadata = audit.events[1].metadata;
    expect(metadata?.duplicateOverride).toEqual({ confirmed: true, candidateCount: 1, reasons: ["SAME_PHONE"] });
    expect(metadata).not.toHaveProperty("phone");
    expect(metadata).not.toHaveProperty("fullName");
  });

  it("audits create, update, deactivate and reactivate with the actor", async () => {
    const patient = (await create()).body.data.patient;
    await api().patch(`/api/patients/${patient.id}`).set(auth()).send({ address: "القاهرة" });
    await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({});
    await api().post(`/api/patients/${patient.id}/reactivate`).set(auth()).send({});
    expect(audit.events.map((event) => event.action)).toEqual([
      "PATIENT_CREATED", "PATIENT_UPDATED", "PATIENT_DEACTIVATED", "PATIENT_REACTIVATED",
    ]);
    expect(audit.events.every((event) => event.actorUserId === USER_A)).toBe(true);
    expect(audit.events[1].metadata?.changes).toEqual({ address: { before: null, after: "القاهرة" } });
  });

  it("keeps medical safety information behind clinical permissions and uses optimistic concurrency", async () => {
    const patient = (await create()).body.data.patient;
    expect((await api().get(`/api/patients/${patient.id}/medical-safety`).set(auth("call-center"))).status).toBe(403);
    const initial = await api().get(`/api/patients/${patient.id}/medical-safety`).set(auth());
    expect(initial.body.data).toMatchObject({ allergies: null, version: 0 });
    const saved = await api().put(`/api/patients/${patient.id}/medical-safety`).set(auth()).send({ allergies: "Test allergy", chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ allergies: "Test allergy", version: 1 });
    expect((await api().put(`/api/patients/${patient.id}/medical-safety`).set(auth()).send({ allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 })).status).toBe(409);
    expect(audit.events.at(-1)?.metadata).toEqual({ changedFields: ["allergies", "chronicConditions", "currentMedications", "importantMedicalNotes", "questionnaire"] });
    expect(JSON.stringify(audit.events.at(-1)?.metadata)).not.toContain("Test allergy");
  });

  it("keeps the 1–32 dental chart clinical, append-only, and validates tooth numbers", async () => {
    const patient = (await create()).body.data.patient;
    const denied = await api().get(`/api/patients/${patient.id}/dental-chart`).set(auth("call-center"));
    expect(denied.status).toBe(403);
    const invalid = await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 33, eventType: "FINDING", condition: "CARIES", surfaces: [] });
    expect(invalid.status).toBe(400);
    const otherWithoutNote = await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 16, eventType: "FINDING", condition: "OTHER", surfaces: [] });
    expect(otherWithoutNote.status).toBe(400);
    const saved = await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 32, eventType: "FINDING", condition: "CARIES", surfaces: ["OCCLUSAL"], notes: "Fixture only" });
    expect(saved.status).toBe(201);
    expect(saved.body.data).toMatchObject({ toothNumber: 32, eventType: "FINDING", condition: "CARIES", surfaces: ["OCCLUSAL"] });
    expect(audit.events.at(-1)).toMatchObject({ action: "DENTAL_CHART_EVENT_ADDED", metadata: { toothNumber: 32 } });
  });

  it("denies a Doctor direct clinical access when the patient is not assigned in an allowed branch", async () => {
    const patient = (await create()).body.data.patient;
    repository.clinicalAccess = false;
    const deniedMedical = await api().get(`/api/patients/${patient.id}/medical-safety`).set(auth("doctor"));
    const missingMedical = await api().get("/api/patients/99999999-9999-4999-8999-999999999999/medical-safety").set(auth("doctor"));
    const deniedChart = await api().get(`/api/patients/${patient.id}/dental-chart`).set(auth("doctor"));
    const missingChart = await api().get("/api/patients/99999999-9999-4999-8999-999999999999/dental-chart").set(auth("doctor"));
    expect(deniedMedical.status).toBe(404);
    expect(deniedMedical.body.error).toEqual(missingMedical.body.error);
    expect(deniedChart.status).toBe(404);
    expect(deniedChart.body.error).toEqual(missingChart.body.error);
  });

  it("filters clinical audit events out of the Call Center patient history projection", async () => {
    const patient = (await create()).body.data.patient;
    await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 8, eventType: "FINDING", condition: "CARIES", surfaces: [] });
    const response = await api().get(`/api/patients/${patient.id}/history`).set(auth("call-center"));
    expect(response.status).toBe(200);
    expect(response.body.data.items.map((item: { type: string }) => item.type)).toEqual(["PATIENT_CREATED"]);
  });

  it("projects historical patient changes to the minimal Call Center field allowlist", async () => {
    const patient = (await create(validPatient({
      email: "old-private@example.invalid",
      address: "Old private address",
      emergencyContactName: "Old private contact",
      emergencyContactPhone: "01222222222",
      emergencyContactRelationship: "Relative",
    }))).body.data.patient;
    await api().patch(`/api/patients/${patient.id}`).set(auth()).send({
      phone: "01099999999",
      email: "new-private@example.invalid",
      address: "New private address",
      emergencyContactName: "New private contact",
      emergencyContactPhone: "01111111111",
      emergencyContactRelationship: "Guardian",
    });

    const response = await api().get(`/api/patients/${patient.id}/history`).set(auth("call-center"));

    expect(response.status).toBe(200);
    expect(response.body.data.items[0]).toMatchObject({
      type: "PATIENT_UPDATED",
      changes: [{ field: "phone", from: "0101 234 5678", to: "01099999999" }],
    });
    const serialized = JSON.stringify(response.body.data);
    for (const forbidden of [
      "old-private@example.invalid",
      "new-private@example.invalid",
      "Old private address",
      "New private address",
      "Old private contact",
      "New private contact",
      "01222222222",
      "01111111111",
      "emergencyContactName",
      "emergencyContactPhone",
      "emergencyContactRelationship",
      "address",
      "email",
    ]) expect(serialized).not.toContain(forbidden);
  });

  it("filters contact-bearing administrative audit events out of Doctor history", async () => {
    const patient = (await create()).body.data.patient;
    await api().patch(`/api/patients/${patient.id}`).set(auth()).send({ phone: "01099999999", address: "Synthetic changed address" });
    await api().post(`/api/patients/${patient.id}/dental-chart/events`).set(auth()).send({ toothNumber: 8, eventType: "FINDING", condition: "CARIES", surfaces: [] });

    const response = await api().get(`/api/patients/${patient.id}/history`).set(auth("doctor"));

    expect(response.status).toBe(200);
    expect(response.body.data.items.map((item: { type: string }) => item.type)).toEqual(["DENTAL_CHART_EVENT_ADDED"]);
    expect(JSON.stringify(response.body.data)).not.toContain("01099999999");
    expect(JSON.stringify(response.body.data)).not.toContain("Synthetic changed address");
  });

  it("returns paginated frontend-friendly administrative history", async () => {
    const patient = (await create()).body.data.patient;
    await api().patch(`/api/patients/${patient.id}`).set(auth()).send({ address: "القاهرة" });
    await api().post(`/api/patients/${patient.id}/deactivate`).set(auth()).send({ reason: "طلب إداري" });
    const response = await api().get(`/api/patients/${patient.id}/history?page=1&limit=2`).set(auth());
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2 });
    expect(response.body.data.items[0]).toMatchObject({
      type: "PATIENT_DEACTIVATED",
      actor: { id: USER_A, displayName: "Tester" },
      reason: "طلب إداري",
      changes: [],
    });
    expect(response.body.data.items[1].changes).toEqual([
      { field: "address", from: null, to: "القاهرة" },
    ]);
  });

  it("requires patients.view and prevents cross-clinic history access", async () => {
    const patient = (await create()).body.data.patient;
    expect((await api().get(`/api/patients/${patient.id}/history`).set(auth("limited"))).status).toBe(403);
    expect((await api().get(`/api/patients/${patient.id}/history`).set(auth("clinic-b"))).status).toBe(404);
  });

  it("registers distinct patients concurrently without issuing file numbers", async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      create(validPatient({ fullName: `مريض ${index}`, phone: `0100000${String(index).padStart(4, "0")}` }))));
    expect(responses.every((response) => response.status === 201)).toBe(true);
    expect(responses.every((response) => response.body.data.patient.fileNumber === null)).toBe(true);
    expect(new Set(responses.map((response) => response.body.data.patient.id)).size).toBe(20);
  });
});
