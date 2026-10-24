import type { Knex } from "knex";
import { db } from "../../shared/database/knex";
import { AppError } from "../../shared/errors/appError";
import type { AuthContext } from "../auth/auth.types";

type BookingWindowInput = {
  expectedCurrentRevision?: unknown;
  effectiveFrom?: unknown;
  startMinute?: unknown;
  endMinute?: unknown;
};

const dateOnly = (value: unknown) => value instanceof Date
  ? value.toISOString().slice(0, 10)
  : String(value).slice(0, 10);

export class BookingWindowService {
  async get(context: AuthContext) {
    this.assertOwner(context);
    const timezone = await this.timezone(context.clinic.id);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
    const [effective, latest] = await Promise.all([
      db("clinic_booking_window_versions")
        .where({ clinic_id: context.clinic.id })
        .whereNull("cancelled_at")
        .andWhere("effective_from", "<=", today)
        .orderBy("effective_from", "desc")
        .first(),
      db("clinic_booking_window_versions")
        .where({ clinic_id: context.clinic.id })
        .whereNull("cancelled_at")
        .orderBy("revision", "desc")
        .first(),
    ]);
    return {
      effective: effective ? this.map(effective) : null,
      latestRevision: Number(latest?.revision ?? 0),
      latestEffectiveFrom: latest ? dateOnly(latest.effective_from) : null,
    };
  }

  async createVersion(context: AuthContext, input: BookingWindowInput) {
    this.assertOwner(context);
    const expectedCurrentRevision = this.integer(input.expectedCurrentRevision, "expectedCurrentRevision");
    const effectiveFrom = this.date(input.effectiveFrom);
    const startMinute = this.minute(input.startMinute, "startMinute");
    const endMinute = this.minute(input.endMinute, "endMinute");
    if (startMinute >= endMinute) throw this.invalid("endMinute");

    const timezone = await this.timezone(context.clinic.id);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
    if (effectiveFrom < today) throw this.invalid("effectiveFrom");

    return db.transaction(async (trx) => {
      await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [`booking-window:${context.clinic.id}`]);
      const latest = await trx("clinic_booking_window_versions")
        .where({ clinic_id: context.clinic.id })
        .whereNull("cancelled_at")
        .orderBy("revision", "desc")
        .first();
      const currentRevision = Number(latest?.revision ?? 0);
      if (currentRevision !== expectedCurrentRevision) {
        throw new AppError("Booking window changed since it was loaded", 409, "BOOKING_WINDOW_REVISION_CONFLICT");
      }
      const sameDate = await trx("clinic_booking_window_versions")
        .where({ clinic_id: context.clinic.id, effective_from: effectiveFrom })
        .whereNull("cancelled_at")
        .first();
      if (sameDate) throw new AppError("A booking window already starts on this date", 409, "BOOKING_WINDOW_DATE_CONFLICT");

      const [row] = await trx("clinic_booking_window_versions").insert({
        clinic_id: context.clinic.id,
        effective_from: effectiveFrom,
        revision: currentRevision + 1,
        start_minute: startMinute,
        end_minute: endMinute,
        created_by: context.user.id,
      }).returning("*");
      await this.audit(trx, context, row.id, {
        changedFields: ["effectiveFrom", "startMinute", "endMinute"],
        effectiveFrom,
        revision: currentRevision + 1,
      });
      return this.map(row);
    });
  }

  private map(row: Record<string, unknown>) {
    return {
      id: String(row.id),
      effectiveFrom: dateOnly(row.effective_from),
      revision: Number(row.revision),
      startMinute: Number(row.start_minute),
      endMinute: Number(row.end_minute),
    };
  }

  private assertOwner(context: AuthContext) {
    if (!context.roles.includes("OWNER") || !context.permissions.includes("settings.manage")) {
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
    }
  }

  private async timezone(clinicId: string) {
    const clinic = await db("clinics").select("timezone").where({ id: clinicId }).first();
    if (!clinic?.timezone) throw new AppError("Clinic timezone is not configured", 409, "CLINIC_TIMEZONE_REQUIRED");
    return String(clinic.timezone);
  }

  private integer(value: unknown, field: string) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw this.invalid(field);
    return parsed;
  }

  private minute(value: unknown, field: string) {
    const parsed = this.integer(value, field);
    if (parsed > 1440) throw this.invalid(field);
    return parsed;
  }

  private date(value: unknown) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw this.invalid("effectiveFrom");
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) throw this.invalid("effectiveFrom");
    return value;
  }

  private invalid(field: string) {
    return new AppError(`Invalid ${field}`, 400, "BOOKING_WINDOW_INVALID_INPUT", { field });
  }

  private audit(trx: Knex.Transaction, context: AuthContext, entityId: string, metadata: Record<string, unknown>) {
    return trx("audit_logs").insert({
      clinic_id: context.clinic.id,
      actor_user_id: context.user.id,
      action: "CLINIC_BOOKING_WINDOW_CREATED",
      entity_type: "CLINIC_BOOKING_WINDOW",
      entity_id: entityId,
      metadata: JSON.stringify(metadata),
    });
  }
}
