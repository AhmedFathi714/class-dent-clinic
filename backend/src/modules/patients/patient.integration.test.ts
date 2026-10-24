import { afterAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { KnexPatientRepository } from "./infrastructure/knex-patient.repository";
import { KnexPatientUnitOfWork } from "./infrastructure/knex-patient-unit-of-work";
import { PostgresPatientHistoryReader } from "./infrastructure/postgres-patient-history-reader";
import { PatientService } from "./application/patient.service";
import type { AuthContext } from "../auth/auth.types";

const runDatabaseTests = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (runDatabaseTests) assertSafeTestDatabase();

describe.skipIf(!runDatabaseTests)("Patient PostgreSQL integration", () => {
  const createdPatientIds: string[] = [];
  let clinicId: string | undefined;
  let initialCounter: string | undefined;

  afterAll(async () => {
    if (createdPatientIds.length > 0) await db("patient_medical_safety_history").whereIn("patient_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("patient_medical_safety").whereIn("patient_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("audit_logs").whereIn("entity_id", createdPatientIds).delete();
    if (createdPatientIds.length > 0) await db("patients").whereIn("id", createdPatientIds).delete();
    if (clinicId) {
      if (initialCounter === undefined) await db("patient_file_counters").where("clinic_id", clinicId).delete();
      else await db("patient_file_counters").where("clinic_id", clinicId).update({ last_value: initialCounter });
    }
    await db.destroy();
  });

  it("registers concurrent patient identities without issuing clinic file numbers", async () => {
    const user = await db("users")
      .select("id", "clinic_id")
      .where("status", "ACTIVE")
      .orderBy("created_at", "asc")
      .first<{ id: string; clinic_id: string }>();
    expect(user).toBeTruthy();
    clinicId = user!.clinic_id;
    const counter = await db("patient_file_counters")
      .select("last_value")
      .where("clinic_id", clinicId)
      .first<{ last_value: string }>();
    initialCounter = counter?.last_value;

    const repository = new KnexPatientRepository(db);
    const patients = await Promise.all(Array.from({ length: 20 }, (_, index) => repository.create(
      user!.clinic_id,
      user!.id,
      {
        fullName: `اختبار تزامن ${index}`,
        phone: `0109000${String(index).padStart(4, "0")}`,
        normalizedPhone: `20109000${String(index).padStart(4, "0")}`,
        secondaryPhone: null,
        email: null,
        dateOfBirth: null,
        gender: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        occupation: null,
        referralSource: null,
        referralSourceNote: null,
      },
    )));
    createdPatientIds.push(...patients.map((patient) => patient.id));

    expect(patients.every((patient) => patient.fileNumber === null)).toBe(true);
    expect(patients.every((patient) => patient.fileNumberIssuedAt === null && patient.fileNumberIssuedBy === null)).toBe(true);
    expect(patients.every((patient) => patient.clinicId === user!.clinic_id)).toBe(true);
  });

  it("rolls back the patient mutation when the atomic unit of work fails", async () => {
    const user = await db("users").select("id", "clinic_id").where("status", "ACTIVE").first<{ id: string; clinic_id: string }>();
    expect(user).toBeTruthy();
    let attemptedPatientId: string | undefined;

    await expect(new KnexPatientUnitOfWork(db).execute(async ({ patients }) => {
      const patient = await patients.create(user!.clinic_id, user!.id, {
        fullName: "اختبار تراجع المعاملة",
        phone: "01098887777",
        normalizedPhone: "201098887777",
        secondaryPhone: null,
        email: null,
        dateOfBirth: null,
        gender: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
        occupation: null,
        referralSource: null,
        referralSourceNote: null,
      });
      attemptedPatientId = patient.id;
      throw new Error("simulate audit failure");
    })).rejects.toThrow("simulate audit failure");

    expect(attemptedPatientId).toBeTruthy();
    const persisted = await db("patients").where("id", attemptedPatientId!).first();
    expect(persisted).toBeUndefined();
  });

  it("reads administrative history from audit data and keeps it clinic scoped", async () => {
    const user = await db("users").select("id", "clinic_id", "username", "email", "display_name")
      .where("status", "ACTIVE").first<{
        id: string; clinic_id: string; username: string; email: string; display_name: string;
      }>();
    expect(user).toBeTruthy();
    const context: AuthContext = {
      user: {
        id: user!.id,
        username: user!.username,
        email: user!.email,
        name: user!.display_name,
        initials: user!.display_name.slice(0, 1),
        status: "ACTIVE",
      },
      clinic: { id: user!.clinic_id, name: "Integration Clinic" },
      branches: [],
      roles: ["OWNER"],
      permissions: ["patients.view", "patients.create", "patients.update"],
    };
    const service = new PatientService(
      new KnexPatientRepository(db),
      new KnexPatientUnitOfWork(db),
      new PostgresPatientHistoryReader(db),
    );
    const created = await service.create(context, { fullName: "اختبار السجل الإداري", phone: "01097776666" });
    createdPatientIds.push(created.patient.id);
    await service.update(context, created.patient.id, { address: "القاهرة" });

    const history = await service.history(context, created.patient.id, 1, 10);
    expect(history.items.map((item) => item.type)).toEqual(["PATIENT_UPDATED", "PATIENT_CREATED"]);
    expect(history.items[0].changes).toEqual([{ field: "address", from: null, to: "القاهرة" }]);
    expect(history.items[0].actor).toEqual({ id: user!.id, displayName: user!.display_name });

    const otherClinic = { ...context, clinic: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Other" } };
    await expect(service.history(otherClinic, created.patient.id, 1, 10)).rejects.toMatchObject({
      statusCode: 404,
      code: "PATIENT_NOT_FOUND",
    });
  });

  it("persists medical safety information with clinic scope and optimistic concurrency", async () => {
    const user = await db("users").select("id", "clinic_id", "username", "email", "display_name").where("status", "ACTIVE").first<any>();
    const context: AuthContext = { user: { id: user.id, username: user.username, email: user.email, name: user.display_name, initials: "I", status: "ACTIVE" }, clinic: { id: user.clinic_id, name: "Integration Clinic" }, branches: [], roles: ["OWNER"], permissions: ["patients.view", "patients.view_clinical", "clinical.visit.edit"] };
    const service = new PatientService(new KnexPatientRepository(db), new KnexPatientUnitOfWork(db), new PostgresPatientHistoryReader(db));
    const repository = new KnexPatientRepository(db);
    const patient = await repository.create(user.clinic_id, user.id, { fullName: "اختبار السلامة الطبية", phone: "01096665555", normalizedPhone: "201096665555", secondaryPhone: null, email: null, dateOfBirth: null, gender: null, address: null, emergencyContactName: null, emergencyContactPhone: null, emergencyContactRelationship: null, occupation: null, referralSource: null, referralSourceNote: null });
    createdPatientIds.push(patient.id);
    const saved = await service.saveMedicalSafety(context, patient.id, { allergies: "Fixture allergy", chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 });
    expect(saved).toMatchObject({ allergies: "Fixture allergy", version: 1, reviewedBy: user.display_name });
    expect(saved.lastReviewedAt).toBeInstanceOf(Date);
    expect(saved.history).toEqual([expect.objectContaining({ version: 1, reviewedBy: user.display_name })]);
    await expect(service.saveMedicalSafety(context, patient.id, { allergies: null, chronicConditions: null, currentMedications: null, importantMedicalNotes: null, expectedVersion: 0 })).rejects.toMatchObject({ code: "PATIENT_MEDICAL_SAFETY_CONFLICT" });
    const otherClinic = { ...context, clinic: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Other" } };
    await expect(service.medicalSafety(otherClinic, patient.id)).rejects.toMatchObject({ code: "PATIENT_NOT_FOUND" });
    const audit = await db("audit_logs").where({ entity_id: patient.id, action: "PATIENT_MEDICAL_SAFETY_UPDATED" }).first();
    expect(JSON.stringify(audit.metadata)).not.toContain("Fixture allergy");
  });
});
