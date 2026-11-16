import { AppError } from "../../shared/errors/appError";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { localDateAt } from "../schedules/domain/clinic-time";
import { MonthlyCompensationReadModel } from "./monthly-compensation.read-model";
import { nextFinanceReference } from "../../shared/finance-reference";
import { moneyToCents, normalizeMoney } from "../../shared/money";
import { assertDeferredV1FeatureUnavailable } from "../../shared/features/v1-feature-gate";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONEY = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/;
const ADJUSTMENT_TYPES = ["BONUS", "DEDUCTION", "ADVANCE", "ADVANCE_RECOVERY", "OVERTIME_ADJUSTMENT", "SALARY_PAYMENT", "MANUAL_ADJUSTMENT"] as const;

export class CompensationService {
  constructor(
    private readonly monthlyReadModel = new MonthlyCompensationReadModel(),
    private readonly assertAvailable: () => void = () => assertDeferredV1FeatureUnavailable("COMPENSATION"),
  ) {}

  async monthly(context: AuthContext, monthValue: unknown) {
    this.assertAvailable();
    this.require(context, "compensation.view");
    if (typeof monthValue !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthValue)) throw this.bad("month");
    return this.monthlyReadModel.read(context.clinic.id, monthValue);
  }
  async list(context: AuthContext) {
    this.assertAvailable();
    this.require(context, "compensation.view");
    const rows = await db("employees as employee")
      .leftJoin("employee_compensation as compensation", "compensation.employee_id", "employee.id")
      .leftJoin("users as account", function joinAccount() { this.on("account.id", "=", "employee.user_id").andOn("account.clinic_id", "=", "employee.clinic_id"); })
      .leftJoin("user_roles", function joinUserRoles() { this.on("user_roles.user_id", "=", "employee.user_id").andOn("user_roles.clinic_id", "=", "employee.clinic_id"); })
      .leftJoin("roles", function joinRoles() { this.on("roles.id", "=", "user_roles.role_id").andOn("roles.clinic_id", "=", "employee.clinic_id"); })
      .where("employee.clinic_id", context.clinic.id)
      .select(
        "employee.id as employeeId", "employee.full_name as employeeName", "employee.employment_status as employmentStatus", "account.status as accountStatus",
        db.raw("COALESCE(array_agg(DISTINCT roles.code) FILTER (WHERE roles.code IS NOT NULL), ARRAY[]::text[]) AS roles"),
        db.raw("COALESCE(jsonb_agg(DISTINCT jsonb_build_object('id',compensation.id,'amount',compensation.amount,'currency',compensation.currency,'effectiveFrom',compensation.effective_from,'effectiveTo',compensation.effective_to)) FILTER (WHERE compensation.id IS NOT NULL),'[]'::jsonb) AS history"),
      )
      .groupBy("employee.id", "account.status")
      .orderBy("employee.full_name");
    const adjustments = await db("employee_compensation_adjustments as adjustment")
      .select("adjustment.*", "users.display_name as actor_name")
      .join("users", "users.id", "adjustment.created_by")
      .where("adjustment.clinic_id", context.clinic.id)
      .orderBy([{ column: "adjustment.business_date", order: "desc" }, { column: "adjustment.created_at", order: "desc" }]);
    return rows.map((row) => ({ ...row, adjustments: adjustments.filter((item) => item.employee_id === row.employeeId).map((item) => ({ id: item.id, type: item.adjustment_type, amount: normalizeMoney(item.amount), businessDate: item.business_date, reason: item.reason, actorName: item.actor_name, sourceExpenseId: item.source_expense_id, paymentMethod: item.payment_method })) }));
  }

  async create(context: AuthContext, input: Record<string, unknown>) {
    this.assertAvailable();
    this.require(context, "compensation.manage");
    const employeeId = this.uuid(input.employeeId); const amount = this.money(input.amount); const effectiveFrom = this.date(input.effectiveFrom);
    const employee = await db("employees").where({ clinic_id: context.clinic.id, id: employeeId }).first();
    if (!employee) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
    try {
      return await db.transaction(async (trx) => {
        await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`salary:${context.clinic.id}:${employeeId}`]);
        const history = await trx("employee_compensation").where({ clinic_id: context.clinic.id, employee_id: employeeId }).orderBy("effective_from", "desc").forUpdate();
        const retry = history.find((row) => this.dateOnly(row.effective_from) === effectiveFrom && moneyToCents(row.amount) === moneyToCents(amount));
        if (retry) return retry;
        const latest = history[0];
        if (latest && this.dateOnly(latest.effective_from) >= effectiveFrom) throw new AppError("Salary effective date must be after the latest version", 409, "COMPENSATION_EFFECTIVE_DATE_CONFLICT");
        if (latest && !latest.effective_to) await trx("employee_compensation").where({ clinic_id: context.clinic.id, id: latest.id }).update({ effective_to: this.previousDate(effectiveFrom) });
        const [row] = await trx("employee_compensation").insert({ clinic_id: context.clinic.id, employee_id: employeeId, amount, currency: "EGP", effective_from: effectiveFrom, effective_to: null, created_by: context.user.id }).returning("*");
        await trx("audit_logs").insert({ clinic_id: context.clinic.id, actor_user_id: context.user.id, action: "EMPLOYEE_SALARY_VERSION_CREATED", entity_type: "EMPLOYEE_COMPENSATION", entity_id: row.id, metadata: JSON.stringify({ employeeId, effectiveFrom, previousVersionId: latest?.id ?? null }) });
        return row;
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (typeof error === "object" && error && "constraint" in error && String((error as { constraint?: string }).constraint) === "employee_compensation_no_overlap") throw new AppError("Compensation periods cannot overlap", 409, "COMPENSATION_PERIOD_OVERLAP");
      throw error;
    }
  }

  async createAdjustment(context: AuthContext, input: Record<string, unknown>) {
    this.assertAvailable();
    this.require(context, "compensation.manage");
    const employeeId = this.uuid(input.employeeId); const amount = this.money(input.amount); const businessDate = this.date(input.businessDate); const reason = this.text(input.reason, 1000); const type = this.oneOf(input.type, ADJUSTMENT_TYPES);
    if (!(await db("employees").where({ clinic_id: context.clinic.id, id: employeeId }).first())) throw new AppError("Employee was not found", 404, "EMPLOYEE_NOT_FOUND");
    return db.transaction(async (trx) => {
      const method = input.method === undefined ? null : this.oneOf(input.method, ["CASH", "CARD", "INSTAPAY", "BANK_TRANSFER", "ELECTRONIC_WALLET"] as const); const key = input.idempotencyKey === undefined ? null : this.idempotency(input.idempotencyKey); const branchId = input.branchId === undefined ? null : this.uuid(input.branchId);
      if (method && (!branchId || !key)) throw this.bad("financialDetails"); if (branchId && !context.branches.some((branch) => branch.id === branchId)) throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");
      if (key) { await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`${context.clinic.id}:${key}`]); const retry = await trx("employee_compensation_adjustments").where({ clinic_id: context.clinic.id, idempotency_key: key }).first(); if (retry) return retry; }
      let cashMovementId: string | null = null;
      if (method) { const timezone = (await trx("clinics").select("timezone").where({ id: context.clinic.id }).first())?.timezone ?? "Africa/Cairo"; const today = localDateAt(new Date(), timezone); if (businessDate !== today) throw new AppError("Financial staff payments must use the current business date", 409, "COMPENSATION_BACKDATED_PAYMENT_NOT_ALLOWED"); const day = await trx("cash_days").where({ clinic_id: context.clinic.id, branch_id: branchId, business_date: today }).forUpdate().first(); if (day?.status === "CLOSED") throw new AppError("Financial day is closed", 409, "CASH_DAY_CLOSED"); if (method === "CASH") { if (!day || day.status !== "OPEN") throw new AppError("Cash day is not open", 409, "CASH_DAY_NOT_OPEN"); if (!["BONUS", "ADVANCE", "SALARY_PAYMENT", "REIMBURSEMENT"].includes(type)) throw this.bad("cashAdjustmentType"); const referenceNumber = await nextFinanceReference(trx, context.clinic.id, "CSH"); const [movement] = await trx("cash_movements").insert({ clinic_id: context.clinic.id, branch_id: branchId, direction: "OUT", amount, reason: `Staff ${type}: ${reason}`, status: "POSTED", reference_number: referenceNumber, idempotency_key: `staff:${key}`, created_by: context.user.id }).returning("id"); cashMovementId = movement.id; } }
      const [row] = await trx("employee_compensation_adjustments").insert({ clinic_id: context.clinic.id, employee_id: employeeId, adjustment_type: type, amount, business_date: businessDate, reason, branch_id: branchId, payment_method: method, cash_movement_id: cashMovementId, idempotency_key: key, created_by: context.user.id }).returning("*");
      await trx("audit_logs").insert({ clinic_id: context.clinic.id, actor_user_id: context.user.id, action: "EMPLOYEE_COMPENSATION_ADJUSTMENT_CREATED", entity_type: "EMPLOYEE_COMPENSATION_ADJUSTMENT", entity_id: row.id, metadata: JSON.stringify({ employeeId, type, businessDate }) });
      return row;
    });
  }

  private require(context: AuthContext, permission: string) { if (!context.roles.includes("OWNER") || !context.permissions.includes(permission)) throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN"); }
  private uuid(value: unknown) { if (typeof value !== "string" || !UUID.test(value)) throw this.bad("employeeId"); return value; }
  private money(value: unknown) { const raw = typeof value === "number" ? String(value) : value; if (typeof raw !== "string" || !MONEY.test(raw)) throw this.bad("amount"); try { if (moneyToCents(raw) <= 0n) throw this.bad("amount"); return normalizeMoney(raw); } catch (error) { if (error instanceof AppError) throw error; throw this.bad("amount"); } }
  private date(value: unknown) { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw this.bad("date"); return value; }
  private previousDate(value: string) { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - 1); return date.toISOString().slice(0, 10); }
  private dateOnly(value: unknown) {
    return value instanceof Date
      ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`
      : String(value).slice(0, 10);
  }
  private text(value: unknown, max: number) { if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw this.bad("reason"); return value.trim(); }
  private oneOf<T extends string>(value: unknown, options: readonly T[]) { if (typeof value !== "string" || !options.includes(value as T)) throw this.bad("type"); return value as T; }
  private idempotency(value: unknown) { if (typeof value !== "string" || value.trim().length < 8 || value.length > 120) throw this.bad("idempotencyKey"); return value.trim(); }
  private bad(field: string) { return new AppError(`Invalid ${field}`, 400, "COMPENSATION_INVALID_INPUT", { field }); }
}
