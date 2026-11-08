import type { Knex } from "knex";
import { moneyToCents } from "./money";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

export type CashDrawerComponents = {
  opening: bigint;
  cashPayments: bigint;
  cashCredits: bigint;
  cashMovementIn: bigint;
  cashExpenseReversals: bigint;
  cashMovementOutReversals: bigint;
  cashSupplierRefunds: bigint;
  cashExpenses: bigint;
  cashRefunds: bigint;
  cashPaymentReversals: bigint;
  cashMovementOut: bigint;
  cashMovementInReversals: bigint;
  cashSupplierPayments: bigint;
};

export function calculateExpectedCashCents(components: CashDrawerComponents) {
  return components.opening
    + components.cashPayments
    + components.cashCredits
    + components.cashMovementIn
    + components.cashExpenseReversals
    + components.cashMovementOutReversals
    + components.cashSupplierRefunds
    - components.cashExpenses
    - components.cashRefunds
    - components.cashPaymentReversals
    - components.cashMovementOut
    - components.cashMovementInReversals
    - components.cashSupplierPayments;
}

export function applyCashDrawerAdjustment(current: bigint, adjustment: bigint) {
  return current + adjustment;
}

export async function lockCashDay(
  connection: Connection,
  clinicId: string,
  branchId: string,
  businessDate: string,
) {
  await connection.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [
    `cash-day:${clinicId}:${branchId}:${businessDate}`,
  ]);
  return connection("cash_days")
    .where({ clinic_id: clinicId, branch_id: branchId, business_date: businessDate })
    .forUpdate()
    .first();
}

export async function readCashDrawerExpectedCents(
  connection: Connection,
  input: {
    clinicId: string;
    branchId: string;
    businessDate: string;
    start: Date;
    end: Date;
  },
) {
  const { clinicId, branchId, businessDate, start, end } = input;
  const queries = [
    connection("payments").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, method: "CASH" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("patient_credits").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, method: "CASH", status: "POSTED" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("cash_movements").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, direction: "IN" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("expense_reversals as reversal").sum({ total: "expense.amount" }).join("expenses as expense", function joinExpense() { this.on("expense.id", "=", "reversal.expense_id").andOn("expense.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "expense.branch_id": branchId, "expense.method": "CASH" }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).first(),
    connection("cash_movement_reversals as reversal").sum({ total: "movement.amount" }).join("cash_movements as movement", function joinMovement() { this.on("movement.id", "=", "reversal.cash_movement_id").andOn("movement.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "movement.branch_id": branchId, "movement.direction": "OUT" }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).first(),
    connection("supplier_refunds").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, business_date: businessDate, method: "CASH" }).first(),
    connection("expenses").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, method: "CASH" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("refunds").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, method: "CASH", status: "POSTED" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("patient_credit_refunds").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, method: "CASH" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("payment_reversals as reversal").sum({ total: "payment.amount" }).join("payments as payment", function joinPayment() { this.on("payment.id", "=", "reversal.payment_id").andOn("payment.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "payment.branch_id": branchId, "payment.method": "CASH" }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).first(),
    connection("cash_movements").sum({ total: "amount" }).where({ clinic_id: clinicId, branch_id: branchId, direction: "OUT" }).andWhere("occurred_at", ">=", start).andWhere("occurred_at", "<", end).first(),
    connection("cash_movement_reversals as reversal").sum({ total: "movement.amount" }).join("cash_movements as movement", function joinMovement() { this.on("movement.id", "=", "reversal.cash_movement_id").andOn("movement.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "movement.branch_id": branchId, "movement.direction": "IN" }).andWhere("reversal.reversed_at", ">=", start).andWhere("reversal.reversed_at", "<", end).first(),
    connection("supplier_payments as supplier_payment")
      .sum({ total: "supplier_payment.amount" })
      .where({
        "supplier_payment.clinic_id": clinicId,
        "supplier_payment.branch_id": branchId,
        "supplier_payment.business_date": businessDate,
        "supplier_payment.method": "CASH",
        "supplier_payment.record_origin": "ERP_V1",
      })
      .whereNotExists(function activeSupplierPayment() {
        this.select(1).from("supplier_payment_reversals as supplier_reversal")
          .whereRaw("supplier_reversal.clinic_id = supplier_payment.clinic_id")
          .whereRaw("supplier_reversal.supplier_payment_id = supplier_payment.id");
      })
      .first(),
    connection("cash_days").select("opening_cash").where({ clinic_id: clinicId, branch_id: branchId, business_date: businessDate }).first(),
  ];
  const values: Row[] = [];
  if ("isTransaction" in connection && connection.isTransaction) {
    for (const query of queries) values.push(await query);
  } else {
    values.push(...await Promise.all(queries));
  }
  const [
    cashPayments,
    cashCredits,
    cashMovementIn,
    cashExpenseReversals,
    cashMovementOutReversals,
    cashSupplierRefunds,
    cashExpenses,
    cashRefunds,
    cashCreditRefunds,
    cashPaymentReversals,
    cashMovementOut,
    cashMovementInReversals,
    cashSupplierPayments,
    day,
  ] = values;
  const cents = (row: Row | undefined) => moneyToCents(row?.total ?? "0");
  return calculateExpectedCashCents({
    opening: moneyToCents(day?.opening_cash ?? "0"),
    cashPayments: cents(cashPayments),
    cashCredits: cents(cashCredits),
    cashMovementIn: cents(cashMovementIn),
    cashExpenseReversals: cents(cashExpenseReversals),
    cashMovementOutReversals: cents(cashMovementOutReversals),
    cashSupplierRefunds: cents(cashSupplierRefunds),
    cashExpenses: cents(cashExpenses),
    cashRefunds: cents(cashRefunds) + cents(cashCreditRefunds),
    cashPaymentReversals: cents(cashPaymentReversals),
    cashMovementOut: cents(cashMovementOut),
    cashMovementInReversals: cents(cashMovementInReversals),
    cashSupplierPayments: cents(cashSupplierPayments),
  });
}
