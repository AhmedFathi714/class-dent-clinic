import type { Knex } from "knex";
import { db } from "../../shared/database/knex";
import { centsToMoney, moneyToCents } from "../../shared/money";
import { calendarDate } from "../../shared/time/calendar-date";
import { calculateMonthlyBase } from "./payroll-calculation";

type LedgerRow = { id: string; employee_id: string; adjustment_type: string; amount: string };

export class MonthlyCompensationReadModel {
  constructor(private readonly connection: Knex = db) {}

  async read(clinicId: string, month: string) {
    const start = `${month}-01`;
    const [year, monthNumber] = month.split("-").map(Number);
    const end = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    const employees = await this.connection("employees as employee")
      .leftJoin("users as account", function joinAccount() { this.on("account.id", "=", "employee.user_id").andOn("account.clinic_id", "=", "employee.clinic_id"); })
      .where("employee.clinic_id", clinicId)
      .select("employee.id as employeeId", "employee.full_name as employeeName", "employee.employment_status as employmentStatus", "employee.hire_date as hireDate", "account.status as accountStatus")
      .orderBy("employee.full_name").orderBy("employee.id");
    const salaries = await this.connection("employee_compensation as compensation")
      .where("compensation.clinic_id", clinicId).andWhere("compensation.effective_from", "<=", end)
      .andWhere((query) => query.whereNull("compensation.effective_to").orWhere("compensation.effective_to", ">=", start))
      .select("compensation.id", "compensation.employee_id", "compensation.amount", "compensation.effective_from", "compensation.effective_to")
      .orderBy("compensation.employee_id").orderBy("compensation.effective_from", "desc").orderBy("compensation.id", "desc");
    const ledger = await this.connection("employee_compensation_adjustments")
      .where({ clinic_id: clinicId }).andWhere("business_date", ">=", start).andWhere("business_date", "<=", end)
      .select("id", "employee_id", "adjustment_type", "amount").orderBy("business_date").orderBy("created_at").orderBy("id") as LedgerRow[];
    const salaryByEmployee = new Map<string, typeof salaries[number]>();
    for (const salary of salaries) if (!salaryByEmployee.has(salary.employee_id)) salaryByEmployee.set(salary.employee_id, salary);
    const ledgerByEmployee = new Map<string, LedgerRow[]>();
    for (const row of ledger) ledgerByEmployee.set(row.employee_id, [...(ledgerByEmployee.get(row.employee_id) ?? []), row]);
    return employees.map((employee) => {
      const salary = salaryByEmployee.get(employee.employeeId);
      const rows = ledgerByEmployee.get(employee.employeeId) ?? [];
      const component = (types: string[]) => rows.filter((row) => types.includes(row.adjustment_type)).reduce((sum, row) => sum + moneyToCents(row.amount), 0n);
      const base = moneyToCents(salary?.amount ?? 0);
      const bonus = component(["BONUS"]);
      const overtime = component(["OVERTIME_ADJUSTMENT", "OVERTIME_MANUAL"]);
      const corrections = component(["MANUAL_ADJUSTMENT", "OTHER"]);
      const deductions = component(["DEDUCTION"]);
      const advanceRecovery = component(["ADVANCE_RECOVERY"]);
      const advancesIssued = component(["ADVANCE"]);
      const paid = component(["SALARY_PAYMENT"]);
      const payable = base + bonus + overtime + corrections - deductions - advanceRecovery;
      const periods = salaries.filter((row) => row.employee_id === employee.employeeId);
      let baseSalaryPreview;
      if (!employee.hireDate || employee.employmentStatus !== "ACTIVE" || !periods.length) {
        baseSalaryPreview = { status: "UNAVAILABLE", postingAllowed: false, reason: !employee.hireDate ? "MISSING_HIRE_DATE" : employee.employmentStatus !== "ACTIVE" ? "EMPLOYMENT_DATES_REQUIRE_REVIEW" : "NO_SALARY_PERIOD" };
      } else {
        try {
          baseSalaryPreview = { status: "PREVIEW_ONLY", postingAllowed: false, calculation: calculateMonthlyBase({
            month, hireDate: calendarDate(employee.hireDate), terminationDate: null,
            salaryPeriods: periods.map((row) => ({ id: row.id, amount: String(row.amount), effectiveFrom: calendarDate(row.effective_from), effectiveTo: row.effective_to ? calendarDate(row.effective_to) : null })),
          }) };
        } catch {
          baseSalaryPreview = { status: "UNAVAILABLE", postingAllowed: false, reason: "SALARY_HISTORY_REQUIRES_REVIEW" };
        }
      }
      return {
        ...employee, month, baseSalaryPreview, label: "بيان راتب الشهر — محسوب حتى الآن", salarySourceId: salary?.id ?? null,
        base: centsToMoney(base), bonus: centsToMoney(bonus), overtime: centsToMoney(overtime), corrections: centsToMoney(corrections),
        deductions: centsToMoney(deductions), advanceRecovery: centsToMoney(advanceRecovery), advancesIssued: centsToMoney(advancesIssued),
        payable: centsToMoney(payable), paid: centsToMoney(paid), remaining: centsToMoney(payable > paid ? payable - paid : 0n),
        sourceLedgerIds: rows.map((row) => row.id),
      };
    });
  }
}
