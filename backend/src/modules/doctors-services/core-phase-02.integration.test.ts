import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import { errorMiddleware } from "../../shared/middleware/error.middleware";
import { notFoundMiddleware } from "../../shared/middleware/not-found.middleware";
import type { RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import type { AuthContext } from "../auth/auth.types";
import { DoctorService } from "../doctors/application/doctor.service";
import { createDoctorRouter } from "../doctors/doctor.routes";
import { KnexDoctorRepository } from "../doctors/infrastructure/knex-doctor.repository";
import { ServiceCatalogService } from "../services/application/service-catalog.service";
import { KnexServiceRepository } from "../services/infrastructure/knex-service.repository";
import { createServiceRouter } from "../services/service.routes";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } =
  require("../../../scripts/test-database-guard") as {
    assertSafeTestDatabase: () => string;
  };
if (enabled) assertSafeTestDatabase();

describe.skipIf(!enabled)("Doctor and Service PostgreSQL integration", () => {
  const clinicA = randomUUID();
  const clinicB = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const actorId = randomUUID();
  const employeeId = randomUUID();
  const otherUserId = randomUUID();
  const otherEmployeeId = randomUUID();
  const doctorService = new DoctorService(new KnexDoctorRepository(db));
  const catalog = new ServiceCatalogService(new KnexServiceRepository(db));
  let doctorId = "";
  let serviceId = "";
  const context = (
    permissions = [
      "doctors.view",
      "doctors.manage",
      "services.view",
      "services.manage",
    ],
  ): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null,
      id: actorId,
      username: "core2.owner",
      email: "core2.owner@example.invalid",
      name: "Core Owner",
      initials: "C",
      status: "ACTIVE",
    },
    clinic: { id: clinicA, name: "Core 2" },
    branches: [{ id: branchA, name: "Main" }],
    roles: ["OWNER"],
    permissions,
  });

  beforeAll(async () => {
    await db("clinics").insert([
      { id: clinicA, name: "Core 2 A", code: `CORE2A_${clinicA.slice(0, 8)}` },
      { id: clinicB, name: "Core 2 B", code: `CORE2B_${clinicB.slice(0, 8)}` },
    ]);
    await db("branches").insert([
      { id: branchA, clinic_id: clinicA, name: "Main", code: "MAIN" },
      { id: branchB, clinic_id: clinicB, name: "Other", code: "OTHER" },
    ]);
    await db("users").insert([
      {
        id: actorId,
        clinic_id: clinicA,
        username: "core2.owner",
        email: "core2.owner@example.invalid",
        display_name: "Core Owner",
        password_hash: "test",
        status: "ACTIVE",
      },
      {
        id: otherUserId,
        clinic_id: clinicB,
        username: "core2.other",
        email: "core2.other@example.invalid",
        display_name: "Other Employee",
        password_hash: "test",
        status: "ACTIVE",
      },
    ]);
    await db("employees").insert([
      {
        id: employeeId,
        clinic_id: clinicA,
        user_id: actorId,
        full_name: "Core Owner",
        employment_status: "ACTIVE",
        created_by: actorId,
        updated_by: actorId,
      },
      {
        id: otherEmployeeId,
        clinic_id: clinicB,
        user_id: otherUserId,
        full_name: "Other Employee",
        employment_status: "ACTIVE",
        created_by: otherUserId,
        updated_by: otherUserId,
      },
    ]);
    await db("employee_branches").insert([
      { clinic_id: clinicA, employee_id: employeeId, branch_id: branchA },
      { clinic_id: clinicB, employee_id: otherEmployeeId, branch_id: branchB },
    ]);
  });

  afterAll(async () => {
    await db("audit_logs").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("doctor_profiles")
      .whereIn("clinic_id", [clinicA, clinicB])
      .delete();
    await db("services").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("employee_branches")
      .whereIn("clinic_id", [clinicA, clinicB])
      .delete();
    await db("employees").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("users").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("branches").whereIn("clinic_id", [clinicA, clinicB]).delete();
    await db("clinics").whereIn("id", [clinicA, clinicB]).delete();
    await db.destroy();
  });

  it("creates one clinic-scoped DoctorProfile per linked Employee", async () => {
    const doctor = await doctorService.create(context(), {
      employeeId,
      specialty: "Orthodontics",
    });
    doctorId = doctor.id;
    expect(doctor).toMatchObject({
      employeeId,
      specialty: "Orthodontics",
      status: "ACTIVE",
    });
    await expect(
      doctorService.create(context(), { employeeId }),
    ).rejects.toMatchObject({ code: "DOCTOR_PROFILE_EXISTS" });
    await expect(
      doctorService.create(context(), { employeeId: otherEmployeeId }),
    ).rejects.toMatchObject({ code: "DOCTOR_EMPLOYEE_INVALID" });
  });

  it("scopes Doctor reads and excludes inactive Doctor or Employee from active list", async () => {
    expect(
      (await doctorService.list(context(), true)).map((doctor) => doctor.id),
    ).toContain(doctorId);
    await doctorService.deactivate(context(), doctorId);
    expect(
      (await doctorService.list(context(), true)).map((doctor) => doctor.id),
    ).not.toContain(doctorId);
    expect((await doctorService.get(context(), doctorId)).status).toBe(
      "INACTIVE",
    );
    await doctorService.reactivate(context(), doctorId);
    await db("employees")
      .where({ id: employeeId })
      .update({ employment_status: "INACTIVE" });
    expect(
      (await doctorService.list(context(), true)).map((doctor) => doctor.id),
    ).not.toContain(doctorId);
    await db("employees")
      .where({ id: employeeId })
      .update({ employment_status: "ACTIVE" });
    await expect(
      doctorService.get(
        { ...context(), clinic: { id: clinicB, name: "Other" } },
        doctorId,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("stores and returns exact EGP reference price without finance side effects", async () => {
    const item = await catalog.create(context(), {
      name: "خدمة اختبار",
      category: "GENERAL",
      referencePrice: "200.00",
      defaultDurationMinutes: 30,
    });
    serviceId = item.id;
    expect(item).toMatchObject({
      category: "GENERAL",
      referencePrice: "200.00",
      defaultDurationMinutes: 30,
      currency: "EGP",
      status: "ACTIVE",
    });
    await catalog.deactivate(context(), serviceId);
    expect(
      (await catalog.list(context())).map((service) => service.id),
    ).not.toContain(serviceId);
    expect((await catalog.get(context(), serviceId)).status).toBe("INACTIVE");
    await catalog.reactivate(context(), serviceId);
    await expect(
      catalog.get(
        { ...context(), clinic: { id: clinicB, name: "Other" } },
        serviceId,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(
      await db("audit_logs")
        .where({ entity_id: serviceId, entity_type: "SERVICE" })
        .count({ count: "id" })
        .first(),
    ).toBeTruthy();
  });

  it("enforces manage permissions and exposes no hard-delete routes", async () => {
    class Auth implements RequestAuthenticator {
      async authenticateRequest(token: string) {
        return {
          context: context(
            token === "view"
              ? ["doctors.view", "services.view"]
              : context().permissions,
          ),
          sessionId: token,
        };
      }
    }
    const app = express();
    app.use(express.json());
    app.use("/api/doctors", createDoctorRouter(new Auth(), doctorService));
    app.use("/api/services", createServiceRouter(new Auth(), catalog));
    app.use(notFoundMiddleware);
    app.use(errorMiddleware);
    expect(
      (
        await request(app)
          .post("/api/doctors")
          .set("Authorization", "Bearer view")
          .send({ employeeId })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post("/api/services")
          .set("Authorization", "Bearer view")
          .send({ name: "X", referencePrice: "1.00" })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/doctors/${doctorId}`)
          .set("Authorization", "Bearer all")
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/services/${serviceId}`)
          .set("Authorization", "Bearer all")
      ).status,
    ).toBe(404);
  });
});
