import type { AuthContext } from "../../auth/auth.types";
import { randomUUID } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import { moneyToCents } from "../../../shared/money";
import type { PatientRepository } from "../contracts/patient.repository";
import type { PatientUnitOfWork } from "../contracts/patient-unit-of-work";
import type { PatientHistoryReader } from "../contracts/patient-history-reader";
import type { PatientAuditAction } from "../contracts/patient-audit-writer";
import {
  PATIENT_GENDERS,
  PATIENT_STATUSES,
  type Patient,
  type PatientGender,
  type PatientSearchCriteria,
  type PatientStatus,
  type PatientUpdateFields,
  type PatientWriteFields,
} from "../patient.types";

export type PatientInput = {
  fullName?: unknown;
  phone?: unknown;
  secondaryPhone?: unknown;
  email?: unknown;
  dateOfBirth?: unknown;
  gender?: unknown;
  address?: unknown;
  emergencyContactName?: unknown;
  emergencyContactPhone?: unknown;
  emergencyContactRelationship?: unknown;
  occupation?: unknown;
  referralSource?: unknown;
  referralSourceNote?: unknown;
  allowPossibleDuplicate?: unknown;
  registrationBranchId?: unknown;
  idempotencyKey?: unknown;
};

export class PatientService {
  constructor(
    private readonly repository: PatientRepository,
    private readonly unitOfWork: PatientUnitOfWork,
    private readonly historyReader: PatientHistoryReader,
  ) {}

  async create(context: AuthContext, input: PatientInput) {
    this.assertDoctorIdentityMutationDenied(context);
    const fields = this.validateCreate(input);
    const allowPossibleDuplicate = this.duplicateOverride(input.allowPossibleDuplicate);
    const registrationBranchId = this.registrationBranch(context, input.registrationBranchId);
    const idempotencyKey = input.idempotencyKey === undefined
      ? randomUUID()
      : this.requiredString(input.idempotencyKey, "idempotencyKey", 8, 120);
    return this.unitOfWork.execute(async ({ patients, audit }) => {
      await patients.lockRegistration(context.clinic.id, context.user.id, idempotencyKey, fields.normalizedPhone);
      const retry = await patients.findByRegistrationKey(context.clinic.id, context.user.id, idempotencyKey);
      if (retry) {
        if (retry.branchId !== registrationBranchId || !this.sameRegistration(retry.patient, fields)) {
          throw new AppError("Patient registration idempotency key was already used", 409, "PATIENT_IDEMPOTENCY_KEY_REUSED");
        }
        return { patient: this.patientProjection(context, retry.patient), duplicateCandidates: [] };
      }
      const duplicateCandidates = await patients.findDuplicateCandidates(context.clinic.id, fields);
      if (duplicateCandidates.length > 0 && !allowPossibleDuplicate) {
        throw new AppError(
          "Possible duplicate patient requires explicit confirmation",
          409,
          "POSSIBLE_PATIENT_DUPLICATE",
          { duplicateCandidates },
        );
      }
      const patient = await patients.create(context.clinic.id, context.user.id, fields);
      await patients.recordRegistrationOrigin(context.clinic.id, patient.id, registrationBranchId, context.user.id, idempotencyKey);
      const duplicateOverride = duplicateCandidates.length > 0
        ? {
            confirmed: true as const,
            candidateCount: duplicateCandidates.length,
            reasons: [...new Set(duplicateCandidates.flatMap((candidate) => candidate.reasons))],
          }
        : undefined;
      await audit.record({
        clinicId: context.clinic.id,
        branchId: registrationBranchId,
        actorUserId: context.user.id,
        patientId: patient.id,
        action: "PATIENT_CREATED",
        metadata: { fileNumber: patient.fileNumber, ...(duplicateOverride ? { duplicateOverride } : {}) },
      });
      return { patient: this.patientProjection(context, patient), duplicateCandidates };
    });
  }

  private registrationBranch(context: AuthContext, value: unknown): string {
    const branchId = value === undefined && context.branches.length === 1
      ? context.branches[0].id
      : this.uuidValue(value, "registrationBranchId");
    if (!context.branches.some((branch) => branch.id === branchId)) {
      throw new AppError("Registration branch is outside the authenticated scope", 403, "AUTH_BRANCH_FORBIDDEN");
    }
    return branchId;
  }

  private sameRegistration(patient: Patient, fields: PatientWriteFields): boolean {
    return (Object.entries(fields) as Array<[keyof PatientWriteFields, PatientWriteFields[keyof PatientWriteFields]]>)
      .every(([field, value]) => patient[field] === value);
  }

  async search(context: AuthContext, criteria: PatientSearchCriteria) {
    const page = this.isDoctorOnly(context)
      ? await this.repository.searchForDoctor(
          context.clinic.id,
          context.user.id,
          context.branches.map((branch) => branch.id),
          criteria,
        )
      : await this.repository.search(context.clinic.id, criteria);
    return {
      ...page,
      items: page.items.map((patient) => this.patientReadProjection(context, patient)),
    };
  }

  async get(context: AuthContext, patientId: string) {
    this.assertUuid(patientId);
    const doctorOnly = this.isDoctorOnly(context);
    const patient = doctorOnly
      ? await this.repository.findByIdForDoctor(
          context.clinic.id,
          context.user.id,
          patientId,
          context.branches.map((branch) => branch.id),
        )
      : await this.repository.findById(context.clinic.id, patientId);
    if (!patient) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
    if (!doctorOnly && !this.isMinimalClinicWideRole(context)) await this.assertPatientBranchAccess(context, patientId);
    return this.patientProjection(context, patient);
  }

  async history(context: AuthContext, patientId: string, page: number, limit: number) {
    await this.get(context, patientId);
    const administrativeActions: PatientAuditAction[] = ["PATIENT_CREATED", "PATIENT_FILE_ISSUED", "PATIENT_UPDATED", "PATIENT_DEACTIVATED", "PATIENT_REACTIVATED"];
    const clinicalActions: PatientAuditAction[] = ["PATIENT_MEDICAL_SAFETY_UPDATED", "PATIENT_HEALTH_INTAKE_CAPTURED", "PATIENT_HEALTH_INTAKE_CONFIRMED", "DENTAL_CHART_EVENT_ADDED"];
    const actions = this.isDoctorOnly(context) ? clinicalActions : administrativeActions;
    if (!this.isDoctorOnly(context)
      && context.permissions.includes("patients.view_clinical")
      && await this.doctorHasPatientAccess(context, patientId)) actions.push(...clinicalActions);
    const history = await this.historyReader.list(context.clinic.id, patientId, page, limit, actions);
    if (!this.isMinimalClinicWideRole(context)) return history;
    const visibleFields = new Set(["fullName", "phone", "fileNumber", "status"]);
    return {
      ...history,
      items: history.items.map((item) => ({
        ...item,
        changes: item.changes.filter((change) => visibleFields.has(change.field)),
      })),
    };
  }

  async medicalSafety(context: AuthContext, patientId: string) {
    await this.get(context, patientId);
    await this.assertDoctorPatientAccess(context, patientId);
    return (await this.repository.medicalSafety(context.clinic.id, patientId)) ?? {
      allergies: null,
      chronicConditions: null,
      currentMedications: null,
      importantMedicalNotes: null,
      questionnaire: {},
      version: 0,
      updatedAt: null,
      lastReviewedAt: null,
      reviewedBy: null,
      history: [],
    };
  }

  async healthIntakes(context: AuthContext, patientId: string) { await this.get(context, patientId); await this.assertDoctorPatientAccess(context, patientId); return this.repository.healthIntakes(context.clinic.id, patientId, context.branches.map((branch) => branch.id)); }

  async createHealthIntake(context: AuthContext, patientId: string, input: Record<string, unknown>) {
    await this.get(context, patientId); const appointmentId = this.uuidValue(input.appointmentId, "appointmentId");
    if (!(await this.repository.appointmentBelongsToPatientInBranches(context.clinic.id, patientId, appointmentId, context.branches.map((branch) => branch.id)))) throw new AppError("Appointment was not found for this patient", 404, "APPOINTMENT_NOT_FOUND");
    const complaint = this.optionalString(input.complaint, "complaint", 2000); const changeStatus = this.enumValue(input.changeStatus, ["FIRST_VISIT", "NO_CHANGE", "CHANGE_REPORTED", "UNKNOWN"] as const, "changeStatus"); const questionnaire = this.patientReportedQuestionnaire(input.questionnaire);
    try { return await this.unitOfWork.execute(async ({ patients, audit }) => { const intake = await patients.createHealthIntake(context.clinic.id, patientId, context.user.id, { appointmentId, complaint, changeStatus, questionnaire }); if (!intake) throw new AppError("Appointment was not found for this patient", 404, "APPOINTMENT_NOT_FOUND"); await audit.record({ clinicId: context.clinic.id, actorUserId: context.user.id, patientId, action: "PATIENT_HEALTH_INTAKE_CAPTURED", metadata: { appointmentId, changeStatus, source: "PATIENT_REPORTED" } }); return intake; }); }
    catch (error) { if (typeof error === "object" && error && "constraint" in error && String((error as { constraint?: string }).constraint) === "patient_health_intakes_appointment_unique") throw new AppError("Health intake already exists for appointment", 409, "PATIENT_HEALTH_INTAKE_EXISTS"); throw error; }
  }

  async confirmHealthIntake(context: AuthContext, patientId: string, intakeId: string, input: Record<string, unknown>) {
    await this.get(context, patientId); await this.assertDoctorPatientAccess(context, patientId); this.assertUuid(intakeId); const expectedVersion = input.expectedMedicalVersion; if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 0) throw this.invalid("expectedMedicalVersion");
    return this.unitOfWork.execute(async ({ patients, audit }) => { const branchIds = context.branches.map((branch) => branch.id); const intake = await patients.lockHealthIntake(context.clinic.id, patientId, intakeId, branchIds); if (!intake) throw new AppError("Health intake was not found", 404, "PATIENT_HEALTH_INTAKE_NOT_FOUND"); if (intake.review_state !== "PENDING_DOCTOR_REVIEW") { const rows = await patients.healthIntakes(context.clinic.id, patientId, branchIds); return rows.find((row) => row.id === intakeId) ?? null; }
      const current = await patients.medicalSafety(context.clinic.id, patientId);
      if (intake.change_status === "NO_CHANGE") {
        if (!current || current.version !== expectedVersion) throw new AppError("Medical safety information changed on another screen", 409, "PATIENT_MEDICAL_SAFETY_CONFLICT");
        const confirmed = await patients.confirmHealthIntake(context.clinic.id, patientId, intakeId, context.user.id, current.version);
        if (!confirmed) throw new AppError("Health intake changed on another screen", 409, "PATIENT_HEALTH_INTAKE_CONFLICT");
        await audit.record({ clinicId: context.clinic.id, actorUserId: context.user.id, patientId, action: "PATIENT_HEALTH_INTAKE_CONFIRMED", metadata: { intakeId, officialMedicalHistoryVersion: current.version } });
        return { intake: confirmed, medicalSafety: current };
      }
      const fields = ["allergies", "chronicConditions", "currentMedications", "importantMedicalNotes"] as const; const values = { ...Object.fromEntries(fields.map((field) => [field, input[field] === undefined ? current?.[field] ?? null : this.optionalString(input[field], field, 5000)])), questionnaire: input.questionnaire === undefined ? Object.fromEntries(Object.entries(intake.questionnaire ?? {}).map(([key, value]) => { const answer = (value as { answer?: string }).answer; return [key, { ...(value as object), answer: answer === "UNKNOWN" ? "NOT_RECORDED" : answer }]; })) : this.questionnaire(input.questionnaire) } as { allergies: string|null; chronicConditions:string|null; currentMedications:string|null; importantMedicalNotes:string|null; questionnaire: Record<string,{answer:"YES"|"NO"|"NOT_RECORDED";details:string|null}> };
      const saved = await patients.saveMedicalSafety(context.clinic.id, patientId, context.user.id, expectedVersion, values); if (!saved) throw new AppError("Medical safety information changed on another screen", 409, "PATIENT_MEDICAL_SAFETY_CONFLICT"); const confirmed = await patients.confirmHealthIntake(context.clinic.id, patientId, intakeId, context.user.id, saved.version); if (!confirmed) throw new AppError("Health intake changed on another screen", 409, "PATIENT_HEALTH_INTAKE_CONFLICT"); await audit.record({ clinicId: context.clinic.id, actorUserId: context.user.id, patientId, action: "PATIENT_HEALTH_INTAKE_CONFIRMED", metadata: { intakeId, officialMedicalHistoryVersion: saved.version } }); return { intake: confirmed, medicalSafety: saved }; });
  }

  async saveMedicalSafety(context: AuthContext, patientId: string, input: Record<string, unknown>) {
    await this.get(context, patientId);
    await this.assertDoctorPatientAccess(context, patientId);
    const expectedVersion = input.expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 0) throw this.invalid("expectedVersion");
    const fields = ["allergies", "chronicConditions", "currentMedications", "importantMedicalNotes"] as const;
    const values = { ...Object.fromEntries(fields.map((field) => [field, this.optionalString(input[field], field, 5000)])), questionnaire: this.questionnaire(input.questionnaire) } as { allergies: string|null; chronicConditions:string|null; currentMedications:string|null; importantMedicalNotes:string|null; questionnaire: Record<string,{answer:"YES"|"NO"|"NOT_RECORDED";details:string|null}> };
    return this.unitOfWork.execute(async ({ patients, audit }) => {
      const saved = await patients.saveMedicalSafety(context.clinic.id, patientId, context.user.id, expectedVersion, values);
      if (!saved) throw new AppError("Medical safety information changed on another screen", 409, "PATIENT_MEDICAL_SAFETY_CONFLICT");
      await audit.record({ clinicId: context.clinic.id, actorUserId: context.user.id, patientId, action: "PATIENT_MEDICAL_SAFETY_UPDATED", metadata: { changedFields: [...fields, "questionnaire"] } });
      return saved;
    });
  }

  async dentalChart(context: AuthContext, patientId: string) {
    await this.get(context, patientId);
    await this.assertDoctorPatientAccess(context, patientId);
    return this.repository.dentalChart(context.clinic.id, patientId, context.branches.map((branch) => branch.id));
  }

  async addDentalChartEvent(context: AuthContext, patientId: string, input: Record<string, unknown>) {
    await this.get(context, patientId);
    await this.assertDoctorPatientAccess(context, patientId);
    const toothNumber = Number(input.toothNumber);
    if (!Number.isInteger(toothNumber) || toothNumber < 1 || toothNumber > 32) throw this.invalid("toothNumber");
    const eventType = this.enumValue(input.eventType, ["FINDING", "WORK_COMPLETED", "PLANNED_TREATMENT"] as const, "eventType");
    const condition = this.enumValue(input.condition, ["HEALTHY", "CARIES", "FILLED", "MISSING", "FRACTURE", "CROWN", "ROOT_CANAL", "IMPLANT", "OTHER"] as const, "condition");
    const surfaces = Array.isArray(input.surfaces) ? input.surfaces.map((surface) => this.enumValue(surface, ["MESIAL", "DISTAL", "OCCLUSAL", "BUCCAL", "LINGUAL"] as const, "surfaces")) : [];
    const visitId = input.visitId ? this.uuidValue(input.visitId, "visitId") : null;
    const treatmentPlanItemId = input.treatmentPlanItemId ? this.uuidValue(input.treatmentPlanItemId, "treatmentPlanItemId") : null;
    const notes = this.optionalString(input.notes, "notes", 2000);
    if (condition === "OTHER" && !notes) throw this.invalid("notes");
    return this.unitOfWork.execute(async ({ patients, audit }) => {
      const event = await patients.addDentalChartEvent(context.clinic.id, patientId, context.user.id, context.branches.map((branch) => branch.id), { toothNumber, eventType, condition, surfaces, notes, visitId, treatmentPlanItemId });
      if (!event) throw new AppError("Dental chart link does not belong to this patient", 400, "PATIENT_INVALID_INPUT");
      await audit.record({ clinicId: context.clinic.id, actorUserId: context.user.id, patientId, action: "DENTAL_CHART_EVENT_ADDED", metadata: { toothNumber, eventType, condition } });
      return event;
    });
  }

  async update(context: AuthContext, patientId: string, input: PatientInput) {
    this.assertDoctorIdentityMutationDenied(context);
    this.assertUuid(patientId);
    await this.assertPatientBranchAccess(context, patientId);
    const fields = this.validateUpdate(input);
    return this.unitOfWork.execute(async ({ patients, audit }) => {
      const before = await patients.findById(context.clinic.id, patientId);
      if (!before) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
      const beforeSnapshot = { ...before };
      const patient = await patients.update(context.clinic.id, patientId, context.user.id, fields);
      if (!patient) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
      const changes = this.changes(beforeSnapshot, patient, Object.keys(fields));
      await audit.record({
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        patientId,
        action: "PATIENT_UPDATED",
        metadata: { changes },
      });
      return this.patientProjection(context, patient);
    });
  }

  deactivate(context: AuthContext, patientId: string, reason?: string) {
    return this.setActive(context, patientId, false, reason);
  }

  reactivate(context: AuthContext, patientId: string, reason?: string) {
    return this.setActive(context, patientId, true, reason);
  }

  private async setActive(context: AuthContext, patientId: string, active: boolean, reason?: string): Promise<Patient> {
    this.assertUuid(patientId);
    if (!context.roles.includes("OWNER")) throw new AppError("Only Owner can change patient status", 403, "AUTH_FORBIDDEN");
    await this.assertPatientBranchAccess(context, patientId);
    const cleanReason = reason === undefined ? undefined : this.optionalString(reason, "reason", 500);
    return this.unitOfWork.execute(async ({ patients, audit }) => {
      if (!active) {
        const blockers = await patients.deactivationBlockers(context.clinic.id, patientId, new Date());
        if (blockers.inProgressVisits || blockers.futureAppointments || blockers.activeTreatmentPlans || moneyToCents(blockers.financialBalance) > 0n || moneyToCents(blockers.availableCredit) > 0n || blockers.openFollowUps) throw new AppError("Patient cannot be deactivated while obligations are unresolved", 409, "PATIENT_DEACTIVATION_BLOCKED", { blockers });
      }
      const result = await patients.setActiveState(
        context.clinic.id,
        patientId,
        context.user.id,
        active,
      );
      if (!result) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
      if (result.changed) {
        await audit.record({
          clinicId: context.clinic.id,
          actorUserId: context.user.id,
          patientId,
          action: active ? "PATIENT_REACTIVATED" : "PATIENT_DEACTIVATED",
          reason: cleanReason || undefined,
          metadata: { status: result.patient.status },
        });
      }
      return result.patient;
    });
  }

  private validateCreate(input: PatientInput): PatientWriteFields {
    return {
      fullName: this.requiredString(input.fullName, "fullName", 2, 200),
      phone: this.requiredString(input.phone, "phone", 7, 50),
      normalizedPhone: this.normalizePhone(this.requiredString(input.phone, "phone", 7, 50)),
      secondaryPhone: this.optionalString(input.secondaryPhone, "secondaryPhone", 50),
      email: this.email(input.email),
      dateOfBirth: this.date(input.dateOfBirth),
      gender: this.gender(input.gender),
      address: this.optionalString(input.address, "address", 1000),
      emergencyContactName: this.optionalString(input.emergencyContactName, "emergencyContactName", 200),
      emergencyContactPhone: this.optionalString(input.emergencyContactPhone, "emergencyContactPhone", 50),
      emergencyContactRelationship: this.optionalString(input.emergencyContactRelationship, "emergencyContactRelationship", 100),
      occupation: this.optionalString(input.occupation, "occupation", 160),
      referralSource: this.referralSource(input.referralSource),
      referralSourceNote: this.optionalString(input.referralSourceNote, "referralSourceNote", 240),
    };
  }

  private patientProjection(context: AuthContext, patient: Patient) {
    if (this.isDoctorOnly(context)) return this.doctorPatientProjection(patient);
    if (this.isMinimalClinicWideRole(context)) return this.minimalPatientProjection(patient);
    return patient;
  }

  private patientReadProjection(context: AuthContext, patient: Patient) {
    if (this.isDoctorOnly(context)) return this.doctorPatientProjection(patient);
    return this.minimalPatientProjection(patient);
  }

  private doctorPatientProjection(patient: Patient) {
    return {
      id: patient.id,
      clinicId: patient.clinicId,
      fileNumber: patient.fileNumber,
      fileNumberIssuedAt: patient.fileNumberIssuedAt,
      fullName: patient.fullName,
      dateOfBirth: patient.dateOfBirth,
      gender: patient.gender,
      status: patient.status,
      createdAt: patient.createdAt,
      updatedAt: patient.updatedAt,
    };
  }

  private minimalPatientProjection(patient: Patient) {
    return {
      id: patient.id,
      fileNumber: patient.fileNumber,
      fullName: patient.fullName,
      phone: patient.phone,
      normalizedPhone: patient.normalizedPhone,
      status: patient.status,
    };
  }

  private isMinimalClinicWideRole(context: AuthContext) {
    return context.roles.some((role) => role === "CALL_CENTER" || role === "CONFIRMATION_AGENT")
      && !context.roles.some((role) => role === "OWNER" || role === "RECEPTION" || role === "DOCTOR");
  }

  private isDoctorOnly(context: AuthContext) {
    return context.roles.includes("DOCTOR")
      && !context.roles.some((role) => role === "OWNER" || role === "RECEPTION" || role === "CALL_CENTER" || role === "CONFIRMATION_AGENT");
  }

  private assertDoctorIdentityMutationDenied(context: AuthContext) {
    if (this.isDoctorOnly(context)) {
      throw new AppError("Doctor cannot change administrative patient identity", 403, "AUTH_FORBIDDEN");
    }
  }

  private async assertPatientBranchAccess(context: AuthContext, patientId: string) {
    const allowed = await this.repository.patientHasBranchRelationship(
      context.clinic.id,
      patientId,
      context.branches.map((branch) => branch.id),
    );
    if (!allowed) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
  }

  private async assertDoctorPatientAccess(context: AuthContext, patientId: string) {
    if (await this.doctorHasPatientAccess(context, patientId)) return;
    throw new AppError("Patient clinical record is not assigned to this Doctor", 403, "PATIENT_CLINICAL_ACCESS_FORBIDDEN");
  }

  private async doctorHasPatientAccess(context: AuthContext, patientId: string) {
    if (!context.roles.includes("DOCTOR") || context.roles.includes("OWNER")) return true;
    return this.repository.doctorCanAccessPatient(
      context.clinic.id,
      context.user.id,
      patientId,
      context.branches.map((branch) => branch.id),
    );
  }

  private validateUpdate(input: PatientInput): PatientUpdateFields {
    const fields: PatientUpdateFields = {};
    if ("fullName" in input) fields.fullName = this.requiredString(input.fullName, "fullName", 2, 200);
    if ("phone" in input) {
      fields.phone = this.requiredString(input.phone, "phone", 7, 50);
      fields.normalizedPhone = this.normalizePhone(fields.phone);
    }
    if ("secondaryPhone" in input) fields.secondaryPhone = this.optionalString(input.secondaryPhone, "secondaryPhone", 50);
    if ("email" in input) fields.email = this.email(input.email);
    if ("dateOfBirth" in input) fields.dateOfBirth = this.date(input.dateOfBirth);
    if ("gender" in input) fields.gender = this.gender(input.gender);
    if ("address" in input) fields.address = this.optionalString(input.address, "address", 1000);
    if ("emergencyContactName" in input) fields.emergencyContactName = this.optionalString(input.emergencyContactName, "emergencyContactName", 200);
    if ("emergencyContactPhone" in input) fields.emergencyContactPhone = this.optionalString(input.emergencyContactPhone, "emergencyContactPhone", 50);
    if ("emergencyContactRelationship" in input) fields.emergencyContactRelationship = this.optionalString(input.emergencyContactRelationship, "emergencyContactRelationship", 100);
    if ("occupation" in input) fields.occupation = this.optionalString(input.occupation, "occupation", 160);
    if ("referralSource" in input) fields.referralSource = this.referralSource(input.referralSource);
    if ("referralSourceNote" in input) fields.referralSourceNote = this.optionalString(input.referralSourceNote, "referralSourceNote", 240);
    if (Object.keys(fields).length === 0) {
      throw new AppError("At least one patient field is required", 400, "PATIENT_INVALID_INPUT");
    }
    return fields;
  }

  private requiredString(value: unknown, field: string, min: number, max: number): string {
    if (typeof value !== "string") throw this.invalid(field);
    const clean = value.trim().replace(/\s+/g, " ");
    if (clean.length < min || clean.length > max) throw this.invalid(field);
    return clean;
  }

  private optionalString(value: unknown, field: string, max: number): string | null {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string") throw this.invalid(field);
    const clean = value.trim().replace(/\s+/g, " ");
    if (clean.length > max) throw this.invalid(field);
    return clean || null;
  }

  private normalizePhone(phone: string): string {
    let digits = phone.replace(/\D/g, "");
    if (digits.startsWith("0020")) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith("0")) digits = `20${digits.slice(1)}`;
    if (digits.length < 7 || digits.length > 15) throw this.invalid("phone");
    return digits;
  }

  private email(value: unknown): string | null {
    const email = this.optionalString(value, "email", 320)?.toLowerCase() ?? null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw this.invalid("email");
    return email;
  }

  private date(value: unknown): string | null {
    const date = this.optionalString(value, "dateOfBirth", 10);
    if (!date) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw this.invalid("dateOfBirth");
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || parsed > new Date()) {
      throw this.invalid("dateOfBirth");
    }
    return date;
  }

  private gender(value: unknown): PatientGender | null {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !PATIENT_GENDERS.includes(value as PatientGender)) throw this.invalid("gender");
    return value as PatientGender;
  }

  private referralSource(value: unknown): PatientWriteFields["referralSource"] {
    if (value === undefined || value === null || value === "") return null;
    const values = ["GOOGLE", "INSTAGRAM", "FACEBOOK", "ADVERTISEMENT", "PERSON_REFERRAL", "OTHER"] as const;
    if (typeof value !== "string" || !values.includes(value as (typeof values)[number])) throw this.invalid("referralSource");
    return value as PatientWriteFields["referralSource"];
  }

  private questionnaire(value: unknown) {
    if (value === undefined || value === null) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw this.invalid("questionnaire");
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 40) throw this.invalid("questionnaire");
    return Object.fromEntries(entries.map(([code, raw]) => {
      if (!/^[A-Z0-9_]{2,60}$/.test(code) || !raw || typeof raw !== "object" || Array.isArray(raw)) throw this.invalid("questionnaire");
      const row = raw as Record<string, unknown>;
      return [code, { answer: this.enumValue(row.answer, ["YES", "NO", "NOT_RECORDED"] as const, "questionnaire.answer"), details: this.optionalString(row.details, "questionnaire.details", 1000) }];
    }));
  }

  private patientReportedQuestionnaire(value: unknown) {
    if (value === undefined || value === null) return {};
    if (typeof value !== "object" || Array.isArray(value)) throw this.invalid("questionnaire");
    const entries = Object.entries(value as Record<string, unknown>); if (entries.length > 40) throw this.invalid("questionnaire");
    return Object.fromEntries(entries.map(([code, raw]) => { if (!/^[A-Z0-9_]{2,60}$/.test(code) || !raw || typeof raw !== "object" || Array.isArray(raw)) throw this.invalid("questionnaire"); const row = raw as Record<string, unknown>; return [code, { answer: this.enumValue(row.answer, ["YES", "NO", "UNKNOWN"] as const, "questionnaire.answer"), details: this.optionalString(row.details, "questionnaire.details", 1000) }]; }));
  }

  private enumValue<T extends string>(value: unknown, values: readonly T[], field: string): T { if (typeof value !== "string" || !values.includes(value as T)) throw this.invalid(field); return value as T; }
  private uuidValue(value: unknown, field: string): string { if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw this.invalid(field); return value; }

  private duplicateOverride(value: unknown): boolean {
    if (value === undefined) return false;
    if (typeof value !== "boolean") throw this.invalid("allowPossibleDuplicate");
    return value;
  }

  private assertUuid(value: string): void {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
      throw new AppError("Patient id is invalid", 400, "PATIENT_INVALID_INPUT");
    }
  }

  private invalid(field: string): AppError {
    return new AppError(`Invalid ${field}`, 400, "PATIENT_INVALID_INPUT", { field });
  }

  private changes(before: Patient, after: Patient, fields: string[]) {
    const changes: Record<string, { before: unknown; after: unknown }> = {};
    for (const field of fields) {
      const publicField = field === "normalizedPhone" ? null : field as keyof Patient;
      if (publicField && before[publicField] !== after[publicField]) {
        changes[publicField] = { before: before[publicField], after: after[publicField] };
      }
    }
    return changes;
  }
}

export function parsePatientSearch(query: Record<string, unknown>): PatientSearchCriteria {
  const page = positiveInteger(query.page, 1, "page");
  const limit = positiveInteger(query.limit, 25, "limit");
  if (limit > 100) throw new AppError("Invalid limit", 400, "PATIENT_INVALID_INPUT", { field: "limit" });
  const text = typeof query.q === "string" ? query.q.trim().slice(0, 200) : undefined;
  let status: PatientStatus | undefined;
  if (query.status !== undefined) {
    if (typeof query.status !== "string" || !PATIENT_STATUSES.includes(query.status as PatientStatus)) {
      throw new AppError("Invalid status", 400, "PATIENT_INVALID_INPUT", { field: "status" });
    }
    status = query.status as PatientStatus;
  }
  return {
    page,
    limit,
    status,
    ...(text ? { query: text, normalizedPhoneQuery: text.replace(/\D/g, "") || text } : {}),
  };
}

export function parsePatientHistoryPagination(query: Record<string, unknown>): { page: number; limit: number } {
  const page = positiveInteger(query.page, 1, "page");
  const limit = positiveInteger(query.limit, 25, "limit");
  if (limit > 100) throw new AppError("Invalid limit", 400, "PATIENT_INVALID_INPUT", { field: "limit" });
  return { page, limit };
}

function positiveInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new AppError(`Invalid ${field}`, 400, "PATIENT_INVALID_INPUT", { field });
  }
  return parsed;
}
