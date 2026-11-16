import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import type { DoctorRepository } from "../contracts/doctor.repository";
import { DoctorFutureAppointmentsConflictError, DoctorProfileConflictError } from "../infrastructure/knex-doctor.repository";

export class DoctorService {
  constructor(private readonly repository: DoctorRepository, private readonly now: () => Date = () => new Date()) {}

  list(context: AuthContext, activeOnly: boolean, employeeId?: string) {
    if (employeeId) this.uuid(employeeId);
    return this.repository.list(context.clinic.id, { activeOnly, employeeId });
  }

  async get(context: AuthContext, id: string) {
    this.uuid(id);
    const doctor = await this.repository.findById(context.clinic.id, id);
    if (!doctor) throw new AppError("Doctor was not found", 404, "DOCTOR_NOT_FOUND");
    return doctor;
  }

  async create(context: AuthContext, input: Record<string, unknown>) {
    const employeeId = String(input.employeeId ?? ""); this.uuid(employeeId);
    const specialty = this.specialty(input.specialty);
    if (!await this.repository.employeeCanBecomeDoctor(context.clinic.id, employeeId)) throw new AppError("Active linked employee is required", 400, "DOCTOR_EMPLOYEE_INVALID");
    try { return await this.repository.create(context.clinic.id, employeeId, specialty, context.user.id); }
    catch (error) { if (error instanceof DoctorProfileConflictError) throw new AppError("Employee already has a Doctor profile", 409, "DOCTOR_PROFILE_EXISTS"); throw error; }
  }

  async update(context: AuthContext, id: string, input: Record<string, unknown>) {
    this.uuid(id);
    if (!("specialty" in input)) throw this.invalid("specialty");
    const doctor = await this.repository.update(context.clinic.id, id, this.specialty(input.specialty), context.user.id);
    if (!doctor) throw new AppError("Doctor was not found", 404, "DOCTOR_NOT_FOUND");
    return doctor;
  }

  deactivate(context: AuthContext, id: string) { return this.status(context, id, "INACTIVE"); }
  reactivate(context: AuthContext, id: string) { return this.status(context, id, "ACTIVE"); }

  private async status(context: AuthContext, id: string, status: "ACTIVE" | "INACTIVE") {
    this.uuid(id);
    let doctor;
    try {
      doctor = await this.repository.setStatus(context.clinic.id, id, status, context.user.id, this.now());
    } catch (error) {
      if (error instanceof DoctorFutureAppointmentsConflictError) {
        throw new AppError("Doctor has future appointments", 409, "DOCTOR_HAS_FUTURE_APPOINTMENTS", error.details);
      }
      throw error;
    }
    if (!doctor) throw new AppError("Doctor was not found", 404, "DOCTOR_NOT_FOUND");
    return doctor;
  }
  private specialty(value: unknown) { if (value === undefined || value === null || value === "") return null; if (typeof value !== "string" || value.trim().length > 160) throw this.invalid("specialty"); return value.trim(); }
  private uuid(value: string) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw this.invalid("id"); }
  private invalid(field: string) { return new AppError(`Invalid ${field}`, 400, "DOCTOR_INVALID_INPUT", { field }); }
}
