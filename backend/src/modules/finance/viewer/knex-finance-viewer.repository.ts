import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { normalizeMoney } from "../../../shared/money";
import type { FinanceViewerRepository } from "./finance-viewer.repository";
import type {
  FinanceViewerEventKind,
  FinanceViewerOverviewRead,
  FinanceViewerScope,
  FinanceViewerTransaction,
} from "./finance-viewer.types";

type Row = Record<string, any>;

export class KnexFinanceViewerRepository implements FinanceViewerRepository {
  constructor(private readonly connection: Knex = db) {}

  async clinicTimezone(clinicId: string): Promise<string | null> {
    const row = await this.connection("clinics").select("timezone").where({ id: clinicId }).first();
    return row?.timezone ? String(row.timezone) : null;
  }

  async overview(scope: FinanceViewerScope): Promise<FinanceViewerOverviewRead> {
    const events = this.eventQuery(scope);
    const [totals, approvalRows, cashRows] = await Promise.all([
      this.connection
        .from(events.as("finance_viewer_event"))
        .select("eventKind")
        .sum({ total: "amount" })
        .groupBy("eventKind"),
      scope.canReviewFinanceRequests ? this.connection("finance_approval_requests")
        .select("status")
        .count<{ status: string; count: string }[]>({ count: "id" })
        .where({ clinic_id: scope.clinicId })
        .whereIn("branch_id", scope.branchIds)
        .whereIn("status", ["PENDING", "APPROVED", "READY_TO_EXECUTE"])
        .groupBy("status")
        .orderBy("status") : Promise.resolve([]),
      this.connection("cash_days as day")
        .select(
          "branch.name as branchName",
          this.connection.raw("to_char(??, 'YYYY-MM-DD') as ??", ["day.business_date", "businessDate"]),
          "day.status",
          "day.opening_cash as openingCash",
          "day.expected_closing_cash as expectedCash",
          "day.actual_counted_cash as actualCash",
          "day.variance",
        )
        .join("branches as branch", function joinBranch() {
          this.on("branch.id", "=", "day.branch_id").andOn("branch.clinic_id", "=", "day.clinic_id");
        })
        .where({ "day.clinic_id": scope.clinicId })
        .whereIn("day.branch_id", scope.branchIds)
        .andWhere("day.business_date", ">=", scope.from)
        .andWhere("day.business_date", "<=", scope.to)
        .orderBy("day.business_date", "desc")
        .orderBy("day.id", "desc"),
    ]);

    return {
      eventTotals: Object.fromEntries((totals as Row[]).map((row) => [row.eventKind, normalizeMoney(row.total)])) as Partial<Record<FinanceViewerEventKind, string>>,
      pendingApprovals: approvalRows.map((row) => ({ status: row.status, count: Number(row.count) })),
      cashDays: (cashRows as Row[]).map((row) => ({
        branchName: String(row.branchName),
        businessDate: String(row.businessDate),
        status: String(row.status),
        openingCash: normalizeMoney(row.openingCash),
        expectedCash: row.expectedCash === null ? null : normalizeMoney(row.expectedCash),
        actualCash: row.actualCash === null ? null : normalizeMoney(row.actualCash),
        variance: row.variance === null ? null : normalizeMoney(row.variance),
      })),
    };
  }

  async transactions(scope: FinanceViewerScope & { page: number; limit: number }) {
    const events = this.eventQuery(scope);
    const [items, totalRow] = await Promise.all([
      this.connection
        .from(events.clone().as("finance_viewer_event"))
        .select("*")
        .orderBy("occurredAt", "desc")
        .orderBy("id", "desc")
        .offset((scope.page - 1) * scope.limit)
        .limit(scope.limit),
      this.connection
        .from(events.clone().as("finance_viewer_event"))
        .count<{ count: string }[]>({ count: "id" })
        .first(),
    ]);
    return {
      items: (items as Row[]).map((row) => this.transaction(row)),
      total: Number(totalRow?.count ?? 0),
    };
  }

  private eventQuery(scope: FinanceViewerScope) {
    const c = this.connection;
    const nullText = (alias: string) => c.raw("null::text as ??", [alias]);
    const persisted = (alias: string) => `${alias}.status`;
    const literal = (value: string, alias: string) => c.raw("?::text as ??", [value, alias]);
    const branchScope = (query: Knex.QueryBuilder, alias: string, occurredAt: string) => query
      .where(`${alias}.clinic_id`, scope.clinicId)
      .whereIn(`${alias}.branch_id`, scope.branchIds)
      .andWhere(`${alias}.${occurredAt}`, ">=", scope.start)
      .andWhere(`${alias}.${occurredAt}`, "<", scope.end);
    const patientEvent = (
      table: string,
      alias: string,
      kind: FinanceViewerEventKind,
      direction: string,
      options: { method?: boolean; status?: boolean } = { method: true, status: true },
    ) => branchScope(
      c(`${table} as ${alias}`)
        .select(
          `${alias}.id`, literal(kind, "eventKind"), `${alias}.reference_number as reference`,
          `${alias}.amount`, literal(direction, "direction"),
          options.method === false ? nullText("method") : `${alias}.method`,
          options.status === false ? literal("POSTED", "status") : persisted(alias),
          `${alias}.occurred_at as occurredAt`, "branch.name as branchName", "actor.display_name as actorName",
          "patient.full_name as patientName", "patient.file_number as fileNumber",
        )
        .join("patients as patient", function joinPatient() {
          this.on("patient.id", "=", `${alias}.patient_id`).andOn("patient.clinic_id", "=", `${alias}.clinic_id`);
        })
        .join("branches as branch", function joinBranch() {
          this.on("branch.id", "=", `${alias}.branch_id`).andOn("branch.clinic_id", "=", `${alias}.clinic_id`);
        })
        .join("users as actor", function joinActor() {
          this.on("actor.id", "=", `${alias}.created_by`).andOn("actor.clinic_id", "=", `${alias}.clinic_id`);
        }),
      alias,
      "occurred_at",
    );
    const nonPatientEvent = (
      table: string,
      alias: string,
      kind: FinanceViewerEventKind,
      direction: string,
      options: { method?: boolean; status?: boolean; reference?: string } = {},
    ) => branchScope(
      c(`${table} as ${alias}`)
        .select(
          `${alias}.id`, literal(kind, "eventKind"), `${alias}.${options.reference ?? "reference_number"} as reference`,
          `${alias}.amount`, literal(direction, "direction"),
          options.method === false ? nullText("method") : `${alias}.method`,
          options.status === false ? literal("POSTED", "status") : persisted(alias),
          `${alias}.occurred_at as occurredAt`, "branch.name as branchName", "actor.display_name as actorName",
          nullText("patientName"), nullText("fileNumber"),
        )
        .join("branches as branch", function joinBranch() {
          this.on("branch.id", "=", `${alias}.branch_id`).andOn("branch.clinic_id", "=", `${alias}.clinic_id`);
        })
        .join("users as actor", function joinActor() {
          this.on("actor.id", "=", `${alias}.created_by`).andOn("actor.clinic_id", "=", `${alias}.clinic_id`);
        }),
      alias,
      "occurred_at",
    );

    const paymentReversal = c("payment_reversals as reversal")
      .select(
        "reversal.id", literal("PAYMENT_REVERSAL", "eventKind"), "reversal.reference_number as reference",
        "payment.amount", literal("OUTFLOW", "direction"), "payment.method", literal("POSTED", "status"),
        "reversal.reversed_at as occurredAt", "branch.name as branchName", "actor.display_name as actorName",
        "patient.full_name as patientName", "patient.file_number as fileNumber",
      )
      .join("payments as payment", function joinPayment() { this.on("payment.id", "=", "reversal.payment_id").andOn("payment.clinic_id", "=", "reversal.clinic_id"); })
      .join("patients as patient", function joinPatient() { this.on("patient.id", "=", "payment.patient_id").andOn("patient.clinic_id", "=", "payment.clinic_id"); })
      .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "payment.branch_id").andOn("branch.clinic_id", "=", "payment.clinic_id"); })
      .join("users as actor", function joinActor() { this.on("actor.id", "=", "reversal.reversed_by").andOn("actor.clinic_id", "=", "reversal.clinic_id"); })
      .where("reversal.clinic_id", scope.clinicId).whereIn("payment.branch_id", scope.branchIds)
      .andWhere("reversal.reversed_at", ">=", scope.start).andWhere("reversal.reversed_at", "<", scope.end);

    const sourceReversal = (
      reversalTable: string,
      reversalAlias: string,
      sourceTable: string,
      sourceAlias: string,
      sourceForeignKey: string,
      kind: FinanceViewerEventKind,
      direction: string | Knex.Raw,
      eventKind?: Knex.Raw,
    ) => c(`${reversalTable} as ${reversalAlias}`)
      .select(
        `${reversalAlias}.id`, eventKind ?? literal(kind, "eventKind"),
        `${sourceAlias}.reference_number as reference`, `${sourceAlias}.amount`,
        typeof direction === "string" ? literal(direction, "direction") : direction,
        sourceTable === "cash_movements" ? literal("CASH", "method") : `${sourceAlias}.method`,
        literal("POSTED", "status"), `${reversalAlias}.reversed_at as occurredAt`, "branch.name as branchName",
        "actor.display_name as actorName", nullText("patientName"), nullText("fileNumber"),
      )
      .join(`${sourceTable} as ${sourceAlias}`, function joinSource() { this.on(`${sourceAlias}.id`, "=", `${reversalAlias}.${sourceForeignKey}`).andOn(`${sourceAlias}.clinic_id`, "=", `${reversalAlias}.clinic_id`); })
      .join("branches as branch", function joinBranch() { this.on("branch.id", "=", `${sourceAlias}.branch_id`).andOn("branch.clinic_id", "=", `${sourceAlias}.clinic_id`); })
      .join("users as actor", function joinActor() { this.on("actor.id", "=", `${reversalAlias}.reversed_by`).andOn("actor.clinic_id", "=", `${reversalAlias}.clinic_id`); })
      .where(`${reversalAlias}.clinic_id`, scope.clinicId).whereIn(`${sourceAlias}.branch_id`, scope.branchIds)
      .andWhere(`${reversalAlias}.reversed_at`, ">=", scope.start).andWhere(`${reversalAlias}.reversed_at`, "<", scope.end);

    const cashMovement = branchScope(
      c("cash_movements as movement")
        .select(
          "movement.id",
          c.raw("case movement.direction when 'IN' then 'CASH_MOVEMENT_IN' else 'CASH_MOVEMENT_OUT' end as \"eventKind\""),
          "movement.reference_number as reference", "movement.amount",
          c.raw("case movement.direction when 'IN' then 'INFLOW' else 'OUTFLOW' end as direction"),
          literal("CASH", "method"), "movement.status", "movement.occurred_at as occurredAt",
          "branch.name as branchName", "actor.display_name as actorName", nullText("patientName"), nullText("fileNumber"),
        )
        .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "movement.branch_id").andOn("branch.clinic_id", "=", "movement.clinic_id"); })
        .join("users as actor", function joinActor() { this.on("actor.id", "=", "movement.created_by").andOn("actor.clinic_id", "=", "movement.clinic_id"); }),
      "movement", "occurred_at",
    );

    const cashMovementReversal = sourceReversal(
      "cash_movement_reversals", "movementReversal", "cash_movements", "movement", "cash_movement_id",
      "CASH_MOVEMENT_REVERSAL_IN", c.raw("case movement.direction when 'IN' then 'OUTFLOW' else 'INFLOW' end as direction"),
      c.raw("case movement.direction when 'IN' then 'CASH_MOVEMENT_REVERSAL_OUT' else 'CASH_MOVEMENT_REVERSAL_IN' end as \"eventKind\""),
    );

    const financialAdjustment = c("financial_adjustments as adjustment")
      .select(
        "adjustment.id", literal("FINANCIAL_ADJUSTMENT", "eventKind"), "adjustment.reference_number as reference",
        "adjustment.delta_amount as amount", literal("NON_CASH", "direction"), nullText("method"), literal("POSTED", "status"),
        "adjustment.created_at as occurredAt", "branch.name as branchName", "actor.display_name as actorName",
        "patient.full_name as patientName", "patient.file_number as fileNumber",
      )
      .join("charges as charge", function joinCharge() { this.on("charge.id", "=", "adjustment.charge_id").andOn("charge.clinic_id", "=", "adjustment.clinic_id"); })
      .leftJoin("visits as visit", function joinVisit() { this.on("visit.id", "=", "charge.visit_id").andOn("visit.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("patient_initial_examinations as exam", function joinExam() { this.on("exam.id", "=", "charge.initial_examination_id").andOn("exam.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("appointments as appointment", function joinAppointment() { this.on("appointment.id", "=", "exam.appointment_id").andOn("appointment.clinic_id", "=", "exam.clinic_id"); })
      .leftJoin("treatment_payment_terms as term", function joinTerm() { this.on("term.id", "=", "charge.treatment_payment_term_id").andOn("term.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("treatment_billing_units as unit", function joinUnit() { this.on("unit.id", "=", "term.billing_unit_id").andOn("unit.clinic_id", "=", "term.clinic_id"); })
      .joinRaw("join branches as branch on branch.id = coalesce(visit.branch_id, appointment.branch_id, unit.branch_id) and branch.clinic_id = adjustment.clinic_id")
      .join("patients as patient", function joinPatient() { this.on("patient.id", "=", "adjustment.patient_id").andOn("patient.clinic_id", "=", "adjustment.clinic_id"); })
      .join("users as actor", function joinActor() { this.on("actor.id", "=", "adjustment.created_by").andOn("actor.clinic_id", "=", "adjustment.clinic_id"); })
      .where("adjustment.clinic_id", scope.clinicId)
      .whereRaw("coalesce(visit.branch_id, appointment.branch_id, unit.branch_id) = any(?::uuid[])", [scope.branchIds])
      .andWhere("adjustment.created_at", ">=", scope.start).andWhere("adjustment.created_at", "<", scope.end);

    const supplierPayment = branchScope(
      c("supplier_payments as supplierPayment")
        .select(
          "supplierPayment.id", literal("SUPPLIER_PAYMENT", "eventKind"),
          c.raw("coalesce(??, ??::text) as reference", ["supplierPayment.internal_reference", "supplierPayment.id"]),
          "supplierPayment.amount", literal("OUTFLOW", "direction"), "supplierPayment.method",
          c.raw("case when \"supplierReversal\".id is null then 'POSTED' else 'REVERSED' end as status"),
          "supplierPayment.occurred_at as occurredAt", "branch.name as branchName", "actor.display_name as actorName",
          nullText("patientName"), nullText("fileNumber"),
        )
        .leftJoin("supplier_payment_reversals as supplierReversal", function joinReversal() { this.on("supplierReversal.supplier_payment_id", "=", "supplierPayment.id").andOn("supplierReversal.clinic_id", "=", "supplierPayment.clinic_id"); })
        .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "supplierPayment.branch_id").andOn("branch.clinic_id", "=", "supplierPayment.clinic_id"); })
        .join("users as actor", function joinActor() { this.on("actor.id", "=", "supplierPayment.created_by").andOn("actor.clinic_id", "=", "supplierPayment.clinic_id"); }),
      "supplierPayment", "occurred_at",
    );
    const supplierPaymentReversal = c("supplier_payment_reversals as supplierReversal")
      .select(
        "supplierReversal.id", literal("SUPPLIER_PAYMENT_REVERSAL", "eventKind"), "supplierReversal.reference_number as reference",
        "supplierPayment.amount", literal("INFLOW", "direction"), "supplierPayment.method", literal("POSTED", "status"),
        "supplierReversal.reversed_at as occurredAt", "branch.name as branchName", "actor.display_name as actorName",
        nullText("patientName"), nullText("fileNumber"),
      )
      .join("supplier_payments as supplierPayment", function joinPayment() { this.on("supplierPayment.id", "=", "supplierReversal.supplier_payment_id").andOn("supplierPayment.clinic_id", "=", "supplierReversal.clinic_id"); })
      .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "supplierReversal.branch_id").andOn("branch.clinic_id", "=", "supplierReversal.clinic_id"); })
      .join("users as actor", function joinActor() { this.on("actor.id", "=", "supplierReversal.reversed_by").andOn("actor.clinic_id", "=", "supplierReversal.clinic_id"); })
      .where("supplierReversal.clinic_id", scope.clinicId).whereIn("supplierReversal.branch_id", scope.branchIds)
      .andWhere("supplierReversal.reversed_at", ">=", scope.start).andWhere("supplierReversal.reversed_at", "<", scope.end);
    const supplierRefund = branchScope(
      c("supplier_refunds as supplierRefund")
        .select(
          "supplierRefund.id", literal("SUPPLIER_REFUND", "eventKind"), "supplierRefund.reference_number as reference",
          "supplierRefund.amount", literal("INFLOW", "direction"), "supplierRefund.method", literal("POSTED", "status"),
          "supplierRefund.occurred_at as occurredAt", "branch.name as branchName", "actor.display_name as actorName",
          nullText("patientName"), nullText("fileNumber"),
        )
        .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "supplierRefund.branch_id").andOn("branch.clinic_id", "=", "supplierRefund.clinic_id"); })
        .join("users as actor", function joinActor() { this.on("actor.id", "=", "supplierRefund.created_by").andOn("actor.clinic_id", "=", "supplierRefund.clinic_id"); }),
      "supplierRefund", "occurred_at",
    );

    return c.unionAll([
      patientEvent("payments", "payment", "PAYMENT_RECEIPT", "INFLOW"),
      patientEvent("patient_credits", "credit", "PREPAYMENT_RECEIPT", "INFLOW"),
      paymentReversal,
      patientEvent("refunds", "refund", "PAYMENT_REFUND", "OUTFLOW"),
      patientEvent("patient_credit_refunds", "creditRefund", "CREDIT_REFUND", "OUTFLOW", { status: false }),
      patientEvent("patient_credit_applications", "creditApplication", "CREDIT_APPLICATION", "NON_CASH", { method: false, status: false }),
      financialAdjustment,
      nonPatientEvent("expenses", "expense", "EXPENSE", "OUTFLOW"),
      sourceReversal("expense_reversals", "expenseReversal", "expenses", "expense", "expense_id", "EXPENSE_REVERSAL", "INFLOW"),
      cashMovement,
      cashMovementReversal,
      supplierPayment,
      supplierPaymentReversal,
      supplierRefund,
    ], true);
  }

  private transaction(row: Row): FinanceViewerTransaction {
    return {
      id: String(row.id),
      eventKind: row.eventKind,
      reference: String(row.reference),
      amount: normalizeMoney(row.amount),
      direction: row.direction,
      method: row.method === null ? null : String(row.method),
      status: String(row.status),
      occurredAt: row.occurredAt,
      branchName: String(row.branchName),
      actorName: String(row.actorName),
      patientName: row.patientName === null ? null : String(row.patientName),
      fileNumber: row.fileNumber === null ? null : String(row.fileNumber),
    };
  }
}
