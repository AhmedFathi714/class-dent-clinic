import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { centsToMoney, moneyToCents, normalizeMoney } from "../../../shared/money";
import { nextFinanceReference, type FinanceReferenceType } from "../../../shared/finance-reference";
import { calendarDate } from "../../../shared/time/calendar-date";
import { patientHasBranchRelationship } from "../../../shared/authorization/patient-branch-access";
import { lockCashDay, readCashDrawerExpectedCents } from "../../../shared/cash-drawer";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

export class KnexFinanceRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: KnexFinanceRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new KnexFinanceRepository(trx)));
  }

  async clinicTimezone(clinicId: string) {
    return (await this.connection("clinics").select("timezone").where({ id: clinicId }).first())?.timezone as string | undefined;
  }

  patientHasBranchRelationship(clinicId: string, patientId: string, branchIds: string[]) {
    return patientHasBranchRelationship(this.connection, clinicId, patientId, branchIds);
  }

  idempotencyCommand(clinicId: string, operationType: string, key: string) {
    return this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .first();
  }

  async claimIdempotencyCommand(
    clinicId: string,
    operationType: string,
    key: string,
    requestFingerprint: string,
  ) {
    const inserted = await this.connection("finance_idempotency_commands")
      .insert({
        clinic_id: clinicId,
        operation_type: operationType,
        idempotency_key: key,
        canonical_version: 1,
        request_fingerprint: requestFingerprint,
      })
      .onConflict(["clinic_id", "operation_type", "idempotency_key"])
      .ignore()
      .returning("*");
    const row = inserted[0] ?? await this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .forUpdate()
      .first();
    return { created: inserted.length === 1, row };
  }

  async recognizeMatureTreatmentTerms(clinicId: string, branchId: string, today: string, now: Date, actorUserId: string) {
    const query = this.connection("treatment_payment_terms as term")
      .select("term.*", "unit.patient_id", "unit.service_id", "unit.treatment_plan_item_id", "item.description", "plan.doctor_id")
      .join("treatment_billing_units as unit", function () { this.on("unit.id", "=", "term.billing_unit_id").andOn("unit.clinic_id", "=", "term.clinic_id"); })
      .join("treatment_plan_items as item", function () { this.on("item.id", "=", "unit.treatment_plan_item_id").andOn("item.clinic_id", "=", "unit.clinic_id"); })
      .join("treatment_plans as plan", function () { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "item.clinic_id"); })
      .where({ "term.clinic_id": clinicId, "term.status": "PLANNED", "term.trigger_type": "FIXED_DATE", "unit.status": "ACTIVE", "unit.branch_id": branchId })
      .where("term.due_date", "<=", today).forUpdate().skipLocked();
    const due = await query;
    for (const term of due) {
      const [recognized] = await this.connection("treatment_payment_terms").where({ clinic_id: clinicId, id: term.id, status: "PLANNED" }).update({ status: "DUE", recognized_at: now }).returning("id");
      if (!recognized) continue;
      await this.connection("charges").insert({ clinic_id: clinicId, patient_id: term.patient_id, visit_id: null, service_line_id: null, doctor_id: term.doctor_id, service_id: term.service_id, service_name_snapshot: term.description, tooth_numbers: [], surfaces: [], source: "TREATMENT_PAYMENT_TERM", treatment_payment_term_id: term.id, amount: term.amount, finalized_at: now, status: "ACTIVE" }).onConflict("treatment_payment_term_id").ignore();
      await this.audit(clinicId, actorUserId, "TREATMENT_PAYMENT_TERM_MATURED", "TREATMENT_PAYMENT_TERM", term.id, { dueDate: String(term.due_date).slice(0, 10), branchId });
    }
    return due.length;
  }

  nextReference(clinicId: string, type: FinanceReferenceType) {
    return nextFinanceReference(this.connection, clinicId, type);
  }

  async lockPatient(clinicId: string, patientId: string) {
    return this.connection("patients").select("id", "full_name", "file_number", "status").where({ clinic_id: clinicId, id: patientId }).forUpdate().first();
  }

  async lockCashDay(clinicId: string, branchId: string, businessDate: string) {
    return lockCashDay(this.connection, clinicId, branchId, businessDate);
  }

  cashDrawerExpectedCents(input: { clinicId: string; branchId: string; businessDate: string; start: Date; end: Date }) {
    return readCashDrawerExpectedCents(this.connection, input);
  }

  async outstandingCharges(clinicId: string, patientId: string, lock = false) {
    const query = this.connection("charges as charge")
      .select("charge.id", "charge.source", "charge.visit_id as visitId", "charge.doctor_id as doctorId", "charge.service_id as serviceId", "charge.service_name_snapshot as serviceName", "charge.tooth_numbers as toothNumbers", "charge.surfaces", "charge.amount as originalAmount", "charge.finalized_at as finalizedAt", "employee.full_name as doctorName")
      .select("charge.agreement_obligation_id as agreementObligationId", "obligation.obligation_type as installmentType", "obligation.sequence as installmentSequence", "obligation.label as installmentLabel", "obligation.due_type as installmentDueType", "obligation.milestone_code as installmentMilestoneCode", "agreement.id as agreementId", "agreement.agreement_number as agreementNumber")
      .select(this.connection.raw('coalesce(due_event.due_date, obligation.due_date) as "installmentDueDate"'))
      .join("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("orthodontic_agreement_obligations as obligation", function joinObligation() { this.on("obligation.id", "=", "charge.agreement_obligation_id").andOn("obligation.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("orthodontic_financial_agreements as agreement", function joinAgreement() { this.on("agreement.id", "=", "obligation.agreement_id").andOn("agreement.clinic_id", "=", "obligation.clinic_id"); })
      .leftJoin("orthodontic_obligation_due_events as due_event", function joinDueEvent() { this.on("due_event.obligation_id", "=", "obligation.id").andOn("due_event.clinic_id", "=", "obligation.clinic_id"); })
      .leftJoin("treatment_payment_terms as treatment_term", function joinTreatmentTerm() { this.on("treatment_term.id", "=", "charge.treatment_payment_term_id").andOn("treatment_term.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("doctor_profiles as doctor", function joinDoctor() { this.on("doctor.id", "=", "charge.doctor_id").andOn("doctor.clinic_id", "=", "charge.clinic_id"); })
      .leftJoin("employees as employee", function joinEmployee() { this.on("employee.id", "=", "doctor.employee_id").andOn("employee.clinic_id", "=", "doctor.clinic_id"); })
      .select("balance.effective_amount as effectiveAmount", "balance.net_paid as paid", "balance.outstanding_amount as remaining")
      .where({ "charge.clinic_id": clinicId, "charge.patient_id": patientId, "charge.status": "ACTIVE" })
      .andWhere(function recognizedCharge() { this.whereNull("obligation.id").orWhereNot("obligation.due_type", "ATTENDANCE").orWhereNotNull("due_event.id"); })
      .orderBy("charge.finalized_at").orderBy("charge.id");
    if (lock) query.forUpdate("charge");
    const rows = await query;
    return rows.map((row: Row) => ({ ...row, payableNow: row.installmentDueType !== "ATTENDANCE" || Boolean(row.installmentDueDate), effectiveAmount: money(row.effectiveAmount), paid: money(row.paid), remaining: money(row.remaining) })) as Array<Row & { remaining: string }>;
  }

  async paymentByKey(clinicId: string, key: string) {
    return this.connection("payments").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  patientChargeIds(clinicId: string, patientId: string, chargeIds: string[]) {
    if (chargeIds.length === 0) return Promise.resolve([] as string[]);
    return this.connection("charges")
      .where({ clinic_id: clinicId, patient_id: patientId })
      .whereIn("id", [...new Set(chargeIds)])
      .pluck("id") as Promise<string[]>;
  }

  async patientBalance(clinicId: string, patientId: string) {
    const row = await this.connection("patient_financial_balances").select("outstanding_amount as remaining").where({ clinic_id: clinicId, patient_id: patientId }).first();
    return money(row?.remaining);
  }

  async collectionRows(clinicId: string, branchIds: string[]) {
    return this.connection('charges as charge')
      .select(
        'charge.id as chargeId', 'charge.patient_id as patientId', 'charge.source',
        'charge.service_name_snapshot as label', 'patient.full_name as patientName',
        'patient.file_number as fileNumber', 'balance.outstanding_amount as remaining',
        'obligation.id as obligationId', 'obligation.label as obligationLabel',
        'obligation.sequence as obligationSequence', 'agreement.id as agreementId',
        'agreement.agreement_number as agreementNumber', 'obligation.due_type as dueType',
      )
      .select(this.connection.raw('coalesce(obligation.branch_id, visit.branch_id, treatment_unit.branch_id) as "branchId"'))
      .select(this.connection.raw(`case when obligation.due_type = 'ATTENDANCE' then due_event.due_date else coalesce(amendment.proposed_due_date, obligation.due_date, charge.finalized_at::date) end as "dueDate"`))
      .select(this.connection.raw('settlement.last_settlement_at as "lastSettlementAt"'))
      .join('charge_financial_balances as balance', function joinBalance() { this.on('balance.id', '=', 'charge.id').andOn('balance.clinic_id', '=', 'charge.clinic_id') })
      .join('patients as patient', function joinPatient() { this.on('patient.id', '=', 'charge.patient_id').andOn('patient.clinic_id', '=', 'charge.clinic_id') })
      .leftJoin('visits as visit', function joinVisit() { this.on('visit.id', '=', 'charge.visit_id').andOn('visit.clinic_id', '=', 'charge.clinic_id') })
      .leftJoin('orthodontic_agreement_obligations as obligation', function joinObligation() { this.on('obligation.id', '=', 'charge.agreement_obligation_id').andOn('obligation.clinic_id', '=', 'charge.clinic_id') })
      .leftJoin('orthodontic_financial_agreements as agreement', function joinAgreement() { this.on('agreement.id', '=', 'obligation.agreement_id').andOn('agreement.clinic_id', '=', 'obligation.clinic_id') })
      .leftJoin('orthodontic_obligation_due_events as due_event', function joinDueEvent() { this.on('due_event.obligation_id', '=', 'obligation.id').andOn('due_event.clinic_id', '=', 'obligation.clinic_id') })
      .leftJoin('treatment_payment_terms as treatment_term', function joinTreatmentTerm() { this.on('treatment_term.id', '=', 'charge.treatment_payment_term_id').andOn('treatment_term.clinic_id', '=', 'charge.clinic_id') })
      .leftJoin('treatment_billing_units as treatment_unit', function joinTreatmentUnit() { this.on('treatment_unit.id', '=', 'treatment_term.billing_unit_id').andOn('treatment_unit.clinic_id', '=', 'treatment_term.clinic_id') })
      .leftJoin(this.connection.raw(`lateral (
        select proposed_due_date from orthodontic_due_date_amendments value
        where value.clinic_id = charge.clinic_id and value.obligation_id = obligation.id and value.status = 'APPROVED'
        order by value.reviewed_at desc, value.id desc limit 1
      ) amendment on true`))
      .leftJoin(this.connection.raw(`lateral (
        select max(value.occurred_at) as last_settlement_at from (
          select payment.occurred_at from payment_allocations allocation
          join payments payment on payment.clinic_id = allocation.clinic_id and payment.id = allocation.payment_id and payment.status = 'POSTED'
          where allocation.clinic_id = charge.clinic_id and allocation.charge_id = charge.id
          union all
          select application.occurred_at from patient_credit_application_allocations allocation
          join patient_credit_applications application on application.clinic_id = allocation.clinic_id and application.id = allocation.application_id
          where allocation.clinic_id = charge.clinic_id and allocation.charge_id = charge.id
          union all
          select refund.occurred_at from refund_allocations allocation
          join refunds refund on refund.clinic_id = allocation.clinic_id and refund.id = allocation.refund_id and refund.status = 'POSTED'
          join payment_allocations source on source.clinic_id = allocation.clinic_id and source.id = allocation.payment_allocation_id
          where allocation.clinic_id = charge.clinic_id and source.charge_id = charge.id
        ) value
      ) settlement on true`))
      .where({ 'charge.clinic_id': clinicId, 'charge.status': 'ACTIVE' })
      .andWhereRaw('coalesce(obligation.branch_id, visit.branch_id, treatment_unit.branch_id) = any(?)', [branchIds])
      .andWhere('balance.outstanding_amount', '>', 0)
      .andWhere(function onlyPayable() { this.whereNull('obligation.id').orWhereNotNull('obligation.due_date').orWhereNotNull('due_event.due_date') })
      .orderByRaw(`case when obligation.due_type = 'ATTENDANCE' then due_event.due_date else coalesce(amendment.proposed_due_date, obligation.due_date, charge.finalized_at::date) end asc`)
      .orderBy('charge.id')
  }

  collectionRequests(clinicId: string, branchIds: string[]) {
    return this.connection('finance_approval_requests as request')
      .select('request.id', 'request.branch_id as branchId', 'request.patient_id as patientId', 'request.request_type as requestType', 'request.status', 'request.amount', 'request.note as reason', 'request.created_at as createdAt', 'patient.full_name as patientName', 'patient.file_number as fileNumber')
      .leftJoin('patients as patient', function joinPatient() { this.on('patient.id', '=', 'request.patient_id').andOn('patient.clinic_id', '=', 'request.clinic_id') })
      .where('request.clinic_id', clinicId).whereIn('request.branch_id', branchIds)
      .whereIn('request.status', ['PENDING', 'APPROVED', 'READY_TO_EXECUTE'])
      .orderBy('request.created_at', 'desc').orderBy('request.id')
  }

  async searchTransactions(clinicId: string, branchIds: string[], search: string, page: number, limit: number, range?: { start: Date; end: Date }) {
    const c = this.connection;
    const patientColumns = (type: string, table: string, occurredAt: string, persistedStatus = false) => [c.raw('?::text as type',[type]),`${table}.id`,`${table}.reference_number as reference`,`${table}.external_reference as externalReference`,`${table}.amount`,`${table}.method`,persistedStatus?`${table}.status`:c.raw("'POSTED'::text as status"),`${table}.${occurredAt} as occurredAt`,`${table}.branch_id as branchId`,"patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),c.raw("null::text as reason")];
    const scoped=(query:Knex.QueryBuilder,table:string,dateColumn:string)=>query.where(`${table}.clinic_id`,clinicId).whereIn(`${table}.branch_id`,branchIds).modify(builder=>{if(range)builder.andWhere(`${table}.${dateColumn}`,">=",range.start).andWhere(`${table}.${dateColumn}`,"<",range.end)});
    const buildUnion=()=>{
      const payments=scoped(c("payments as payment").select(patientColumns("PAYMENT","payment","occurred_at",true)).join("patients as patient",function(){this.on("patient.id","=","payment.patient_id").andOn("patient.clinic_id","=","payment.clinic_id")}),"payment","occurred_at");
      const credits=scoped(c("patient_credits as credit").select(patientColumns("PREPAYMENT","credit","occurred_at",true)).join("patients as patient",function(){this.on("patient.id","=","credit.patient_id").andOn("patient.clinic_id","=","credit.clinic_id")}),"credit","occurred_at");
      const applications=scoped(c("patient_credit_applications as application").select(c.raw("'CREDIT_APPLICATION'::text as type"),"application.id","application.reference_number as reference",c.raw("null::text as \"externalReference\""),"application.amount",c.raw("null::text as method"),c.raw("'POSTED'::text as status"),"application.occurred_at as occurredAt","application.branch_id as branchId","patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),c.raw("null::text as reason")).join("patients as patient",function(){this.on("patient.id","=","application.patient_id").andOn("patient.clinic_id","=","application.clinic_id")}),"application","occurred_at");
      const refunds=scoped(c("refunds as refund").select(c.raw("'REFUND'::text as type"),"refund.id","refund.reference_number as reference",c.raw("null::text as \"externalReference\""),"refund.amount","refund.method","refund.status","refund.occurred_at as occurredAt","refund.branch_id as branchId","patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),"refund.reason").join("patients as patient",function(){this.on("patient.id","=","refund.patient_id").andOn("patient.clinic_id","=","refund.clinic_id")}),"refund","occurred_at");
      const creditRefunds=scoped(c("patient_credit_refunds as creditRefund").select(patientColumns("CREDIT_REFUND","creditRefund","occurred_at")).join("patients as patient",function(){this.on("patient.id","=","creditRefund.patient_id").andOn("patient.clinic_id","=","creditRefund.clinic_id")}),"creditRefund","occurred_at");
      const reversals=c("payment_reversals as reversal").select(c.raw("'PAYMENT_REVERSAL'::text as type"),"reversal.id","reversal.reference_number as reference",c.raw("null::text as \"externalReference\""),"payment.amount","payment.method",c.raw("'POSTED'::text as status"),"reversal.reversed_at as occurredAt","payment.branch_id as branchId","patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),"reversal.reason").join("payments as payment",function(){this.on("payment.id","=","reversal.payment_id").andOn("payment.clinic_id","=","reversal.clinic_id")}).join("patients as patient",function(){this.on("patient.id","=","payment.patient_id").andOn("patient.clinic_id","=","payment.clinic_id")}).where("reversal.clinic_id",clinicId).whereIn("payment.branch_id",branchIds).modify(builder=>{if(range)builder.andWhere("reversal.reversed_at",">=",range.start).andWhere("reversal.reversed_at","<",range.end)});
      const adjustments=c("financial_adjustments as adjustment").select(c.raw("'FINANCIAL_ADJUSTMENT'::text as type"),"adjustment.id","adjustment.reference_number as reference",c.raw("null::text as \"externalReference\""),c.raw("abs(adjustment.delta_amount) as amount"),c.raw("null::text as method"),c.raw("'POSTED'::text as status"),"adjustment.created_at as occurredAt","charge_visit.branch_id as branchId","patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),"adjustment.reason").join("patients as patient",function(){this.on("patient.id","=","adjustment.patient_id").andOn("patient.clinic_id","=","adjustment.clinic_id")}).join("charges as charge",function(){this.on("charge.id","=","adjustment.charge_id").andOn("charge.clinic_id","=","adjustment.clinic_id")}).join("visits as charge_visit","charge_visit.id","charge.visit_id").where("adjustment.clinic_id",clinicId).whereIn("charge_visit.branch_id",branchIds).modify(builder=>{if(range)builder.andWhere("adjustment.created_at",">=",range.start).andWhere("adjustment.created_at","<",range.end)});
      const expenses=scoped(c("expenses as expense").select(c.raw("'EXPENSE'::text as type"),"expense.id","expense.reference_number as reference",c.raw("null::text as \"externalReference\""),"expense.amount","expense.method","expense.status", "expense.occurred_at as occurredAt","expense.branch_id as branchId",c.raw("null::uuid as \"patientId\""),c.raw("null::text as \"patientName\""),c.raw("null::text as \"fileNumber\""),"expense.paid_to as payee","expense.description as reason"),"expense","occurred_at");
      const cash=scoped(c("cash_movements as movement").select(c.raw("'CASH_MOVEMENT'::text as type"),"movement.id","movement.reference_number as reference",c.raw("null::text as \"externalReference\""),"movement.amount",c.raw("'CASH'::text as method"),"movement.status","movement.occurred_at as occurredAt","movement.branch_id as branchId",c.raw("null::uuid as \"patientId\""),c.raw("null::text as \"patientName\""),c.raw("null::text as \"fileNumber\""),c.raw("null::text as payee"),"movement.reason"),"movement","occurred_at");
      const agreements=scoped(c("orthodontic_financial_agreements as agreement").select(c.raw("'ORTHODONTIC_AGREEMENT'::text as type"),"agreement.id","agreement.agreement_number as reference",c.raw("null::text as \"externalReference\""),"version.agreed_total as amount",c.raw("null::text as method"),"agreement.status","agreement.created_at as occurredAt","agreement.branch_id as branchId","patient.id as patientId","patient.full_name as patientName","patient.file_number as fileNumber",c.raw("null::text as payee"),c.raw("null::text as reason")).join("orthodontic_agreement_versions as version",function(){this.on("version.agreement_id","=","agreement.id").andOn("version.version","=","agreement.current_version")}).join("patients as patient",function(){this.on("patient.id","=","agreement.patient_id").andOn("patient.clinic_id","=","agreement.clinic_id")}),"agreement","created_at");
      return c.unionAll([payments,credits,applications,refunds,creditRefunds,reversals,adjustments,expenses,cash,agreements],true);
    };
    const normalized=search.trim().toLowerCase();const offset=(page-1)*limit;
    const filtered=(builder:Knex.QueryBuilder)=>builder.where(query=>query.whereRaw("lower(reference) like ?",[`%${normalized}%`]).orWhereRaw("lower(coalesce(\"externalReference\",'')) like ?",[`%${normalized}%`]));
    const totalRow=await filtered(c.from(buildUnion().as("transactions"))).count<{count:string}>("* as count").first();
    const items=await filtered(c.from(buildUnion().as("transactions")).select("*")).orderByRaw("CASE WHEN lower(reference)=? THEN 0 WHEN lower(coalesce(\"externalReference\",''))=? THEN 1 ELSE 2 END",[normalized,normalized]).orderBy("occurredAt","desc").orderBy("id","desc").limit(limit).offset(offset);
    const total=Number(totalRow?.count??0);return {items,pagination:{page,limit,total,totalPages:Math.max(1,Math.ceil(total/limit))}};
  }

  async createPayment(input: Row, allocations: Array<{ charge_id: string; amount: string }>) {
    const [payment] = await this.connection("payments").insert(input).returning("*");
    if (allocations.length) await this.connection("payment_allocations").insert(allocations.map((allocation) => ({ clinic_id: input.clinic_id, patient_id: input.patient_id, payment_id: payment.id, ...allocation })));
    await this.audit(input.clinic_id, input.created_by, "PAYMENT_POSTED", "PAYMENT", payment.id, { referenceNumber: payment.reference_number, amount: money(payment.amount), method: payment.method, patientId: payment.patient_id, allocationCount: allocations.length });
    return payment;
  }

  creditByKey(clinicId: string, key: string) { return this.connection("patient_credits").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  creditById(clinicId: string, id: string) { return this.connection("patient_credits").where({ clinic_id: clinicId, id }).first(); }
  lockCredit(clinicId: string, id: string) { return this.connection("patient_credits").where({ clinic_id: clinicId, id }).forUpdate().first(); }
  patientCreditIds(clinicId: string, patientId: string, creditIds: string[]) { if (!creditIds.length) return Promise.resolve([] as string[]); return this.connection("patient_credits").where({ clinic_id: clinicId, patient_id: patientId }).whereIn("id", [...new Set(creditIds)]).pluck("id") as Promise<string[]>; }
  async createCredit(input: Row) { const [row] = await this.connection("patient_credits").insert(input).returning("*"); await this.audit(input.clinic_id, input.created_by, "PATIENT_PREPAYMENT_RECEIVED", "PATIENT_CREDIT", row.id, { referenceNumber: row.reference_number, patientId: row.patient_id, branchId: row.branch_id, amount: money(row.amount), method: row.method }); return row; }
  creditApplicationByKey(clinicId: string, key: string) { return this.connection("patient_credit_applications").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  creditRefundByKey(clinicId: string, key: string) { return this.connection("patient_credit_refunds").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  async creditBalances(clinicId: string, patientId: string, lock = false) {
    const query = this.connection("patient_credits as credit").select("credit.id", "credit.branch_id as branchId", "credit.method", "credit.reference_number as reference", "credit.external_reference as externalReference", "credit.administrative_note as note", "credit.occurred_at as occurredAt", "balance.funded_amount as fundedAmount", "balance.applied_amount as appliedAmount", "balance.refunded_amount as refundedAmount", "balance.available_amount as availableAmount", "user.display_name as actorName").join("patient_credit_balances as balance", function joinBalance(){this.on("balance.id","=","credit.id").andOn("balance.clinic_id","=","credit.clinic_id");}).join("users as user",function(){this.on("user.id","=","credit.created_by").andOn("user.clinic_id","=","credit.clinic_id");}).where({"credit.clinic_id":clinicId,"credit.patient_id":patientId,"credit.status":"POSTED"}).orderBy("credit.occurred_at").orderBy("credit.id");
    if(lock)query.forUpdate("credit");
    return query;
  }
  async createCreditApplication(input: Row, allocations: Array<{credit_id:string;charge_id:string;amount:string}>) { const [row]=await this.connection("patient_credit_applications").insert(input).returning("*"); await this.connection("patient_credit_application_allocations").insert(allocations.map(value=>({clinic_id:input.clinic_id,patient_id:input.patient_id,application_id:row.id,...value}))); await this.audit(input.clinic_id,input.created_by,"PATIENT_CREDIT_APPLIED","PATIENT_CREDIT_APPLICATION",row.id,{referenceNumber:row.reference_number,patientId:row.patient_id,amount:money(row.amount),sourceCount:new Set(allocations.map(value=>value.credit_id)).size,chargeCount:new Set(allocations.map(value=>value.charge_id)).size}); return row; }
  async createCreditRefund(input: Row) { const [row]=await this.connection("patient_credit_refunds").insert(input).returning("*"); await this.audit(input.clinic_id,input.created_by,"PATIENT_CREDIT_REFUNDED","PATIENT_CREDIT_REFUND",row.id,{referenceNumber:row.reference_number,patientId:row.patient_id,creditId:row.credit_id,amount:money(row.amount),method:row.method}); return row; }
  refundSourcePolicyById(clinicId:string,id:string,lock=false){const query=this.connection("finance_refund_source_policies").where({clinic_id:clinicId,id});if(lock)query.forUpdate();return query.first();}
  latestRefundSourcePolicy(clinicId:string,sourceType:"PAYMENT"|"PATIENT_CREDIT",sourceId:string,lock=false){const column=sourceType==="PAYMENT"?"source_payment_id":"source_credit_id";const query=this.connection("finance_refund_source_policies").where({clinic_id:clinicId,[column]:sourceId}).orderBy("revision","desc");if(lock)query.forUpdate();return query.first();}
  async createSystemRefundSourcePolicy(input:Row){
    const sourceType=input.source_type as "PAYMENT"|"PATIENT_CREDIT",sourceId=String(input.source_id);
    const source=sourceType==="PAYMENT"?await this.lockPayment(input.clinic_id,sourceId):await this.lockCredit(input.clinic_id,sourceId);
    if(!source)throw new Error("Refund policy source is unavailable");
    const restriction=source.method==="CASH"?"CASH_ONLY":source.method==="INSTAPAY"?"INSTAPAY_ONLY":"UNKNOWN";
    const rowInput={clinic_id:input.clinic_id,branch_id:source.branch_id,patient_id:source.patient_id,source_payment_id:sourceType==="PAYMENT"?source.id:null,source_credit_id:sourceType==="PATIENT_CREDIT"?source.id:null,collection_method:source.method,restriction,provenance:"SYSTEM_V1",documentation_reference:null,reason:null,revision:1,idempotency_key:`refund-policy:${sourceType}:${source.id}:v1`,recorded_by:input.recorded_by,recorded_at:input.recorded_at};
    const[row]=await this.connection("finance_refund_source_policies").insert(rowInput).returning("*");
    await this.audit(rowInput.clinic_id,rowInput.recorded_by,"REFUND_SOURCE_POLICY_RECORDED","FINANCE_REFUND_SOURCE_POLICY",row.id,{branchId:rowInput.branch_id,patientId:rowInput.patient_id,sourcePaymentId:rowInput.source_payment_id,sourceCreditId:rowInput.source_credit_id,collectionMethod:rowInput.collection_method,restriction:rowInput.restriction,provenance:rowInput.provenance,revision:rowInput.revision});
    return row;
  }
  financeRequestByKey(clinicId:string,key:string){return this.connection("finance_approval_requests").where({clinic_id:clinicId,idempotency_key:key}).first();}
  async hasOpenPaymentReversalRequest(clinicId: string, paymentId: string): Promise<boolean> {
    const request = await this.connection("finance_approval_requests")
      .where({ clinic_id: clinicId, source_payment_id: paymentId, request_type: "PAYMENT_REVERSAL" })
      .whereIn("status", ["PENDING", "APPROVED"])
      .first("id");
    return Boolean(request);
  }

  lockFinanceRequest(clinicId:string,id:string){return this.connection("finance_approval_requests").where({clinic_id:clinicId,id}).forUpdate().first();}
  listFinanceRequests(clinicId:string,branchIds:string[],status?:string|string[],patientId?:string){
    const latestReconciliation = this.connection("finance_external_refund_reconciliations")
      .distinctOn(["clinic_id", "settlement_id"])
      .select("id", "clinic_id", "settlement_id", "outcome", "statement_reference_masked", "reconciled_at")
      .orderBy("clinic_id")
      .orderBy("settlement_id")
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .as("external_reconciliation");
    const query=this.connection("finance_approval_requests as request")
      .select(
        "request.*","category.name as category_name","patient.full_name as patient_name","patient.file_number as patient_file_number",
        "source_payment.reference_number as source_payment_reference","source_credit.reference_number as source_credit_reference",
        "requester.display_name as requested_by_name","approver.display_name as approved_by_name","executor.display_name as executed_by_name",
        "external_settlement.id as external_settlement_id","external_settlement.outcome as external_settlement_outcome",
        "external_settlement.transfer_reference_masked as external_transfer_reference_masked",
        "external_settlement.recipient_identifier_masked as external_recipient_identifier_masked",
        "external_settlement.sending_account_masked as external_sending_account_masked",
        "external_settlement.transferred_at as external_transferred_at",
        "external_reconciliation.id as external_reconciliation_id","external_reconciliation.outcome as external_reconciliation_outcome",
        "external_reconciliation.statement_reference_masked as external_statement_reference_masked",
        "external_reconciliation.reconciled_at as external_reconciled_at",
      )
      .leftJoin("expense_categories as category",function(){this.on("category.id","=","request.category_id").andOn("category.clinic_id","=","request.clinic_id");})
      .leftJoin("patients as patient",function(){this.on("patient.id","=","request.patient_id").andOn("patient.clinic_id","=","request.clinic_id");})
      .leftJoin("payments as source_payment",function(){this.on("source_payment.id","=","request.source_payment_id").andOn("source_payment.clinic_id","=","request.clinic_id");})
      .leftJoin("patient_credits as source_credit",function(){this.on("source_credit.id","=","request.source_credit_id").andOn("source_credit.clinic_id","=","request.clinic_id");})
      .join("users as requester",function(){this.on("requester.id","=","request.requested_by").andOn("requester.clinic_id","=","request.clinic_id");})
      .leftJoin("users as approver",function(){this.on("approver.id","=","request.approved_by").andOn("approver.clinic_id","=","request.clinic_id");})
      .leftJoin("users as executor",function(){this.on("executor.id","=","request.executed_by").andOn("executor.clinic_id","=","request.clinic_id");})
      .leftJoin("finance_external_refund_settlements as external_settlement",function(){this.on("external_settlement.request_id","=","request.id").andOn("external_settlement.clinic_id","=","request.clinic_id").andOnVal("external_settlement.outcome","=","COMPLETED");})
      .leftJoin(latestReconciliation,function(){this.on("external_reconciliation.settlement_id","=","external_settlement.id").andOn("external_reconciliation.clinic_id","=","request.clinic_id");})
      .where("request.clinic_id",clinicId).whereIn("request.branch_id",branchIds);
    if(Array.isArray(status))query.whereIn("request.status",status);else if(status)query.andWhere("request.status",status);
    if(patientId)query.andWhere("request.patient_id",patientId);
    return query.orderBy("request.created_at","desc").orderBy("request.id","desc");
  }
  async createFinanceRequest(input:Row){const[row]=await this.connection("finance_approval_requests").insert(input).returning("*");await this.audit(input.clinic_id,input.requested_by,"FINANCE_REQUEST_CREATED","FINANCE_REQUEST",row.id,{requestType:row.request_type,branchId:row.branch_id,patientId:row.patient_id??null,amount:money(row.amount),version:row.request_version});return row;}
  async updateFinanceRequest(clinicId:string,id:string,fields:Row,actor:string,action:string){const[row]=await this.connection("finance_approval_requests").where({clinic_id:clinicId,id}).update(fields).returning("*");if(row)await this.audit(clinicId,actor,action,"FINANCE_REQUEST",id,{status:row.status,requestType:row.request_type,version:row.request_version,resultingEntityType:row.resulting_entity_type??null,resultingEntityId:row.resulting_entity_id??null});return row??null;}
  externalRefundSettlementByKey(clinicId:string,key:string){return this.connection("finance_external_refund_settlements").where({clinic_id:clinicId,idempotency_key:key}).first();}
  completedExternalRefundSettlement(clinicId:string,requestId:string,lock=false){const query=this.connection("finance_external_refund_settlements").where({clinic_id:clinicId,request_id:requestId,outcome:"COMPLETED"});if(lock)query.forUpdate();return query.first();}
  async createExternalRefundSettlement(input:Row){const[row]=await this.connection("finance_external_refund_settlements").insert(input).returning("*");await this.audit(input.clinic_id,input.recorded_by,"EXTERNAL_REFUND_SETTLEMENT_RECORDED","FINANCE_EXTERNAL_REFUND_SETTLEMENT",row.id,{requestId:input.request_id,branchId:input.branch_id,provider:input.provider,outcome:input.outcome,amount:money(input.amount),currency:input.currency,transferReferenceMasked:input.transfer_reference_masked??null});return row;}
  externalRefundReconciliationByKey(clinicId:string,key:string){return this.connection("finance_external_refund_reconciliations").where({clinic_id:clinicId,idempotency_key:key}).first();}
  latestExternalRefundReconciliation(clinicId:string,settlementId:string,lock=false){const query=this.connection("finance_external_refund_reconciliations").where({clinic_id:clinicId,settlement_id:settlementId}).orderBy("created_at","desc").orderBy("id","desc");if(lock)query.forUpdate();return query.first();}
  async createExternalRefundReconciliation(input:Row){const[row]=await this.connection("finance_external_refund_reconciliations").insert(input).returning("*");await this.audit(input.clinic_id,input.reconciled_by,"EXTERNAL_REFUND_RECONCILIATION_RECORDED","FINANCE_EXTERNAL_REFUND_RECONCILIATION",row.id,{requestId:input.request_id,settlementId:input.settlement_id,branchId:input.branch_id,outcome:input.outcome,statementReferenceMasked:input.statement_reference_masked});return row;}
  expenseCategory(clinicId:string,id:string){return this.connection("expense_categories").where({clinic_id:clinicId,id,status:"ACTIVE"}).first();}
  expenseByKey(clinicId:string,key:string){return this.connection("expenses").where({clinic_id:clinicId,idempotency_key:key}).first();}
  async createExpense(input:Row){const[row]=await this.connection("expenses").insert(input).returning("*");await this.audit(input.clinic_id,input.created_by,"EXPENSE_CREATED","EXPENSE",row.id,{referenceNumber:row.reference_number,branchId:row.branch_id,amount:money(row.amount),method:row.method});return row;}

  async lockPayment(clinicId: string, id: string) {
    return this.connection("payments").where({ clinic_id: clinicId, id }).forUpdate().first();
  }

  async externalReferenceCorrectionByKey(clinicId: string, key: string) {
    return this.connection("finance_external_reference_corrections").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async correctPaymentExternalReference(input: Row) {
    const [correction] = await this.connection("finance_external_reference_corrections").insert(input).returning("*");
    await this.connection("payments").where({ clinic_id: input.clinic_id, id: input.payment_id }).update({ external_reference: input.new_external_reference });
    await this.audit(input.clinic_id, input.corrected_by, "PAYMENT_EXTERNAL_REFERENCE_CORRECTED", "PAYMENT", input.payment_id, {
      correctionId: correction.id,
      oldExternalReference: input.old_external_reference,
      newExternalReference: input.new_external_reference,
      reason: input.reason,
    });
    return correction;
  }

  async paymentAllocations(clinicId: string, paymentId: string) {
    return this.connection("payment_allocations as allocation")
      .select("allocation.id", "allocation.charge_id as chargeId", "allocation.amount", "charge.source", "charge.service_name_snapshot as serviceName")
      .select(this.connection.raw("(charge.source = 'INITIAL_EXAMINATION' and exam.outcome_status = 'PENDING' and appointment.outcome in ('CANCELLED','LEFT_BEFORE_SEEN')) as \"correctionEligible\""))
      .select(this.connection.raw("coalesce((select sum(refund_allocation.amount) from refund_allocations refund_allocation join refunds refund on refund.id = refund_allocation.refund_id and refund.clinic_id = refund_allocation.clinic_id where refund_allocation.payment_allocation_id = allocation.id and refund.status = 'POSTED'), 0) as refunded"))
      .join("charges as charge", function joinCharge(){this.on("charge.id","=","allocation.charge_id").andOn("charge.clinic_id","=","allocation.clinic_id")})
      .leftJoin("patient_initial_examinations as exam", function joinExam(){this.on("exam.id","=","charge.initial_examination_id").andOn("exam.clinic_id","=","charge.clinic_id")})
      .leftJoin("appointments as appointment", function joinAppointment(){this.on("appointment.id","=","exam.appointment_id").andOn("appointment.clinic_id","=","exam.clinic_id")})
      .where({ "allocation.clinic_id": clinicId, "allocation.payment_id": paymentId }).orderBy("allocation.created_at");
  }

  async initialExamCorrectionCandidate(clinicId: string, chargeId: string) {
    return this.connection("charges as charge")
      .select("charge.id", "charge.patient_id", "charge.amount", "exam.id as examination_id", "exam.outcome_status", "appointment.outcome as appointment_outcome")
      .join("patient_initial_examinations as exam", function joinExam(){this.on("exam.id","=","charge.initial_examination_id").andOn("exam.clinic_id","=","charge.clinic_id")})
      .join("appointments as appointment", function joinAppointment(){this.on("appointment.id","=","exam.appointment_id").andOn("appointment.clinic_id","=","exam.clinic_id")})
      .where({"charge.clinic_id":clinicId,"charge.id":chargeId,"charge.source":"INITIAL_EXAMINATION","exam.outcome_status":"PENDING"})
      .whereIn("appointment.outcome",["CANCELLED","LEFT_BEFORE_SEEN"])
      .first();
  }

  async cancelInitialExamForCharge(clinicId: string, chargeId: string, actor: string, now: Date) {
    const [row] = await this.connection("patient_initial_examinations as exam")
      .whereIn("exam.id", this.connection("charges").select("initial_examination_id").where({clinic_id:clinicId,id:chargeId,source:"INITIAL_EXAMINATION"}))
      .where({"exam.clinic_id":clinicId,"exam.outcome_status":"PENDING"})
      .update({outcome_status:"CANCELLED",cancelled_at:now}).returning("*");
    if(row)await this.audit(clinicId,actor,"INITIAL_EXAM_CANCELLED_AFTER_REFUND","PATIENT_INITIAL_EXAMINATION",row.id,{chargeId});
    return row??null;
  }

  async paymentReversalByKey(clinicId: string, key: string) {
    return this.connection("payment_reversals").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async reversePayment(input: Row) {
    const [reversal] = await this.connection("payment_reversals").insert(input).returning("*");
    await this.connection("payments").where({ clinic_id: input.clinic_id, id: input.payment_id, status: "POSTED" }).update({ status: "REVERSED" });
    await this.audit(input.clinic_id, input.reversed_by, "PAYMENT_REVERSED", "PAYMENT", input.payment_id, { referenceNumber: input.reference_number, reason: input.reason });
    return reversal;
  }

  async adjustmentByKey(clinicId: string, key: string) {
    return this.connection("financial_adjustments").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async createAdjustment(input: Row) {
    const [row] = await this.connection("financial_adjustments").insert(input).returning("*");
    await this.audit(input.clinic_id, input.created_by, `FINANCIAL_${input.adjustment_type}_POSTED`, "FINANCIAL_ADJUSTMENT", row.id, { patientId: input.patient_id, chargeId: input.charge_id, deltaAmount: money(input.delta_amount), reason: input.reason });
    return row;
  }

  async refundByKey(clinicId: string, key: string) {
    return this.connection("refunds").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async createRefund(input: Row, allocations: Array<{ payment_allocation_id: string; amount: string }>) {
    const [refund] = await this.connection("refunds").insert(input).returning("*");
    await this.connection("refund_allocations").insert(allocations.map((allocation) => ({ clinic_id: input.clinic_id, patient_id: input.patient_id, payment_id: input.payment_id, refund_id: refund.id, ...allocation })));
    await this.audit(input.clinic_id, input.created_by, "REFUND_POSTED", "REFUND", refund.id, { referenceNumber: refund.reference_number, paymentId: input.payment_id, amount: money(input.amount), method: input.method, reason: input.reason });
    return refund;
  }

  async ordinaryTreatmentAgreements(clinicId: string, patientId: string, branchIds: string[]) {
    if (branchIds.length === 0) return [];
    const units = await this.connection("treatment_billing_units as unit")
      .select(
        "unit.id", "unit.branch_id as branchId", "branch.name as branchName", "unit.treatment_plan_item_id as treatmentPlanItemId",
        "plan.id as treatmentPlanId", "plan.version as treatmentPlanVersion", "item.description as treatmentName", "service.name as serviceName",
        "unit.agreed_total as agreedTotal", "unit.accepted_at as acceptedAt", "actor.display_name as acceptedByName",
      )
      .join("treatment_plan_items as item", function joinItem() { this.on("item.id", "=", "unit.treatment_plan_item_id").andOn("item.clinic_id", "=", "unit.clinic_id"); })
      .join("treatment_plans as plan", function joinPlan() { this.on("plan.id", "=", "item.treatment_plan_id").andOn("plan.clinic_id", "=", "unit.clinic_id"); })
      .join("services as service", function joinService() { this.on("service.id", "=", "unit.service_id").andOn("service.clinic_id", "=", "unit.clinic_id"); })
      .join("branches as branch", function joinBranch() { this.on("branch.id", "=", "unit.branch_id").andOn("branch.clinic_id", "=", "unit.clinic_id"); })
      .join("users as actor", function joinActor() { this.on("actor.id", "=", "unit.accepted_by").andOn("actor.clinic_id", "=", "unit.clinic_id"); })
      .where({ "unit.clinic_id": clinicId, "unit.patient_id": patientId, "unit.status": "ACTIVE" })
      .whereIn("unit.branch_id", branchIds)
      .orderBy("unit.accepted_at", "desc")
      .orderBy("unit.id", "desc");
    if (units.length === 0) return [];
    const unitIds = units.map((unit) => unit.id);
    const terms = await this.connection("treatment_payment_terms as term")
      .select(
        "term.id", "term.billing_unit_id as billingUnitId", "term.sequence", "term.label", "term.amount", "term.trigger_type as triggerType",
        "term.due_date as dueDate", "term.status", "term.recognized_at as recognizedAt", "charge.id as chargeId", "charge.status as chargeStatus",
        "balance.effective_amount as effectiveAmount", "balance.net_paid as netSettled", "balance.outstanding_amount as remaining",
      )
      .leftJoin("charges as charge", function joinCharge() { this.on("charge.treatment_payment_term_id", "=", "term.id").andOn("charge.clinic_id", "=", "term.clinic_id"); })
      .leftJoin("charge_financial_balances as balance", function joinBalance() { this.on("balance.id", "=", "charge.id").andOn("balance.clinic_id", "=", "charge.clinic_id"); })
      .where({ "term.clinic_id": clinicId })
      .whereIn("term.billing_unit_id", unitIds)
      .orderBy("term.billing_unit_id")
      .orderBy("term.sequence");
    const byUnit = new Map<string, Row[]>();
    for (const term of terms) byUnit.set(term.billingUnitId, [...(byUnit.get(term.billingUnitId) ?? []), term]);
    return units.map((unit) => {
      const unitTerms = byUnit.get(unit.id) ?? [];
      let netSettled = 0n;
      let currentlyCollectible = 0n;
      let futureTerms = 0n;
      const projectedTerms = unitTerms.map((term) => {
        const activeCharge = term.chargeId && term.chargeStatus === "ACTIVE";
        const settled = activeCharge ? moneyToCents(term.netSettled) : 0n;
        const remaining = activeCharge ? moneyToCents(term.remaining) : 0n;
        netSettled += settled;
        currentlyCollectible += remaining;
        if (term.status === "PLANNED") futureTerms += moneyToCents(term.amount);
        return {
          id: term.id, sequence: Number(term.sequence), label: term.label, amount: money(term.amount), triggerType: term.triggerType,
          dueDate: term.dueDate ? calendarDate(term.dueDate) : null, status: term.status, recognizedAt: term.recognizedAt,
          charge: activeCharge ? { id: term.chargeId, effectiveAmount: money(term.effectiveAmount), netSettled: centsToMoney(settled), remaining: centsToMoney(remaining) } : null,
        };
      });
      const agreementRemaining = currentlyCollectible + futureTerms;
      return {
        ...unit,
        treatmentPlanVersion: Number(unit.treatmentPlanVersion), agreedTotal: money(unit.agreedTotal), netSettled: centsToMoney(netSettled),
        agreementRemaining: centsToMoney(agreementRemaining), currentlyCollectible: centsToMoney(currentlyCollectible), futureTerms: centsToMoney(futureTerms),
        recognizedUnpaidCharges: projectedTerms.filter((term) => term.charge && moneyToCents(term.charge.remaining) > 0n).map((term) => ({ termId: term.id, chargeId: term.charge!.id, label: term.label, remaining: term.charge!.remaining })),
        terms: projectedTerms,
      };
    });
  }

  async patientAccount(clinicId: string, patientId: string, branchIds: string[]) {
    const patient = await this.connection("patients").select("id", "full_name as fullName", "file_number as fileNumber").where({ clinic_id: clinicId, id: patientId }).first();
    if (!patient) return null;
    const charges = await this.outstandingCharges(clinicId, patientId);
    const [payments, adjustments, refunds, credits, creditApplications, creditRefunds, ordinaryTreatmentAgreements] = await Promise.all([
      this.connection("payments as payment").select("payment.id", "payment.branch_id as branchId", "payment.reference_number as reference", "payment.external_reference as externalReference", "payment.amount", "payment.method", "payment.status", "payment.occurred_at as occurredAt", "user.display_name as actorName").join("users as user", function joinUser() { this.on("user.id", "=", "payment.created_by").andOn("user.clinic_id", "=", "payment.clinic_id"); }).where({ "payment.clinic_id": clinicId, "payment.patient_id": patientId }),
      this.connection("financial_adjustments as adjustment").select("adjustment.id", "adjustment.reference_number as reference", "adjustment.adjustment_type as adjustmentType", "adjustment.delta_amount as deltaAmount", "adjustment.reason", "adjustment.created_at as occurredAt", "adjustment.charge_id as chargeId", "user.display_name as actorName").join("users as user", function joinUser() { this.on("user.id", "=", "adjustment.created_by").andOn("user.clinic_id", "=", "adjustment.clinic_id"); }).where({ "adjustment.clinic_id": clinicId, "adjustment.patient_id": patientId }),
      this.connection("refunds as refund").select("refund.id", "refund.reference_number as reference", "refund.amount", "refund.method", "refund.reason", "refund.occurred_at as occurredAt", "user.display_name as actorName").join("users as user", function joinUser() { this.on("user.id", "=", "refund.created_by").andOn("user.clinic_id", "=", "refund.clinic_id"); }).where({ "refund.clinic_id": clinicId, "refund.patient_id": patientId, "refund.status": "POSTED" }),
      this.creditBalances(clinicId, patientId),
      this.connection("patient_credit_applications as application").select("application.id","application.reference_number as reference","application.amount","application.occurred_at as occurredAt","user.display_name as actorName").join("users as user",function(){this.on("user.id","=","application.created_by").andOn("user.clinic_id","=","application.clinic_id");}).where({"application.clinic_id":clinicId,"application.patient_id":patientId}),
      this.connection("patient_credit_refunds as refund").select("refund.id","refund.reference_number as reference","refund.amount","refund.method","refund.reason","refund.occurred_at as occurredAt","user.display_name as actorName").join("users as user",function(){this.on("user.id","=","refund.created_by").andOn("user.clinic_id","=","refund.clinic_id");}).where({"refund.clinic_id":clinicId,"refund.patient_id":patientId}),
      this.ordinaryTreatmentAgreements(clinicId, patientId, branchIds),
    ]);
    const paymentDetails: Row[] = await Promise.all(payments.filter((payment: Row) => payment.status === "POSTED").map(async (payment: Row) => ({
      ...payment,
      allocations: (await this.paymentAllocations(clinicId, payment.id)).map((allocation: Row) => ({ id: allocation.id, chargeId: allocation.chargeId, amount: money(allocation.amount), refunded: money(allocation.refunded), refundable: centsToMoney(moneyToCents(allocation.amount) - moneyToCents(allocation.refunded)), source:allocation.source,serviceName:allocation.serviceName,correctionEligible:Boolean(allocation.correctionEligible) })),
      externalReferenceCorrections: await this.connection("finance_external_reference_corrections as correction")
        .select("correction.id", "correction.old_external_reference as oldExternalReference", "correction.new_external_reference as newExternalReference", "correction.reason", "correction.corrected_at as correctedAt", "user.display_name as correctedByName")
        .join("users as user", function joinUser() { this.on("user.id", "=", "correction.corrected_by").andOn("user.clinic_id", "=", "correction.clinic_id"); })
        .where({ "correction.clinic_id": clinicId, "correction.payment_id": payment.id })
        .orderBy("correction.corrected_at").orderBy("correction.id"),
    })));
    const allocatedPaymentIds = new Set(paymentDetails.filter((payment) => payment.allocations.length > 0).map((payment) => payment.id));
    const chargeEvents = charges.map((charge: Row) => ({ id: charge.id, type: "CHARGE", reference: shortReference("CHG", charge.id), details: `${charge.serviceName}${charge.doctorName ? ` · ${charge.doctorName}` : ""}`, debit: money(charge.originalAmount), credit: "0.00", occurredAt: charge.finalizedAt, actorName: charge.doctorName ?? "—" }));
    const paymentEvents = payments.map((payment: Row) => ({ id: payment.id, type: "PAYMENT", reference: payment.reference, externalReference: payment.externalReference, method: payment.method, details: payment.status !== "POSTED" ? `${payment.method} · تم عكسه` : allocatedPaymentIds.has(payment.id) ? payment.method : `${payment.method} · تحصيل قديم غير موزع على خدمة محددة`, debit: "0.00", credit: money(payment.amount), occurredAt: payment.occurredAt, actorName: payment.actorName }));
    const reversalEvents = await this.connection("payment_reversals as reversal").select("reversal.id", "reversal.reference_number as reference", "reversal.reason as details", "payment.amount", "reversal.reversed_at as occurredAt", "user.display_name as actorName").join("payments as payment", function joinPayment() { this.on("payment.id", "=", "reversal.payment_id").andOn("payment.clinic_id", "=", "reversal.clinic_id"); }).join("users as user", function joinUser() { this.on("user.id", "=", "reversal.reversed_by").andOn("user.clinic_id", "=", "reversal.clinic_id"); }).where({ "reversal.clinic_id": clinicId, "payment.patient_id": patientId });
    const events = [
      ...chargeEvents,
      ...paymentEvents,
      ...adjustments.map((row: Row) => ({ id: row.id, type: row.adjustmentType, reference: row.reference, details: row.reason, debit: moneyToCents(row.deltaAmount) > 0n ? money(row.deltaAmount) : "0.00", credit: moneyToCents(row.deltaAmount) < 0n ? centsToMoney(-moneyToCents(row.deltaAmount)) : "0.00", occurredAt: row.occurredAt, actorName: row.actorName })),
      ...refunds.map((row: Row) => ({ id: row.id, type: "REFUND", reference: row.reference, method: row.method, details: `${row.method} · ${row.reason}`, debit: money(row.amount), credit: "0.00", occurredAt: row.occurredAt, actorName: row.actorName })),
      ...reversalEvents.map((row: Row) => ({ id: row.id, type: "PAYMENT_REVERSAL", reference: row.reference, details: row.details, debit: money(row.amount), credit: "0.00", occurredAt: row.occurredAt, actorName: row.actorName })),
      ...credits.map((row:Row)=>({id:row.id,type:"PREPAYMENT_RECEIPT",reference:row.reference,method:row.method,details:`${row.method} · دفعة مقدمة`,debit:"0.00",credit:"0.00",availableCreditChange:money(row.fundedAmount),occurredAt:row.occurredAt,actorName:row.actorName})),
      ...creditApplications.map((row:Row)=>({id:row.id,type:"CREDIT_APPLICATION",reference:row.reference,details:"استخدام رصيد مقدم تم تحصيله سابقًا",debit:"0.00",credit:money(row.amount),availableCreditChange:centsToMoney(-moneyToCents(row.amount)),occurredAt:row.occurredAt,actorName:row.actorName})),
      ...creditRefunds.map((row:Row)=>({id:row.id,type:"CREDIT_REFUND",reference:row.reference,method:row.method,details:`${row.method} · ${row.reason}`,debit:"0.00",credit:"0.00",availableCreditChange:centsToMoney(-moneyToCents(row.amount)),occurredAt:row.occurredAt,actorName:row.actorName})),
    ].sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime() || a.id.localeCompare(b.id));
    let running = 0n;
    const ledger = events.map((event) => { running += moneyToCents(event.debit) - moneyToCents(event.credit); return { availableCreditChange:"0.00", ...event, balance: centsToMoney(running) }; });
    const balance = await this.connection("patient_financial_balances").select("effective_charges as charges", "net_paid as payments", "outstanding_amount as remaining").where({ clinic_id: clinicId, patient_id: patientId }).first();
    const availableCredit=centsToMoney(credits.reduce((sum:bigint,row:Row)=>sum+moneyToCents(row.availableAmount),0n));
    return { patient, summary: { charges: money(balance?.charges), payments: money(balance?.payments), remaining: money(balance?.remaining), credit: availableCredit }, ordinaryTreatmentAgreements, outstandingCharges: charges.filter((row: Row) => moneyToCents(row.remaining) > 0n), payments: paymentDetails, credits:credits.map((row:Row)=>({...row,fundedAmount:money(row.fundedAmount),appliedAmount:money(row.appliedAmount),refundedAmount:money(row.refundedAmount),availableAmount:money(row.availableAmount)})), ledger };
  }

  async audit(clinicId: string, actorUserId: string | null, action: string, entityType: string, entityId: string, metadata: Row) {
    await this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actorUserId, action, entity_type: entityType, entity_id: entityId, metadata: JSON.stringify(metadata) });
  }
}

export const money = (value: unknown) => normalizeMoney(value ?? 0);
export const shortReference = (prefix: string, id: string) => `${prefix}-${id.replaceAll("-", "").slice(0, 12).toUpperCase()}`;

