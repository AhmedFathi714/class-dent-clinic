import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { nextFinanceReference, type FinanceReferenceType } from "../../../shared/finance-reference";
import { centsToMoney, moneyToCents, normalizeMoney } from "../../../shared/money";
import { calendarDate } from "../../../shared/time/calendar-date";
import { lockCashDay, readCashDrawerExpectedCents } from "../../../shared/cash-drawer";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

const money = (value: unknown) => normalizeMoney(value ?? "0");

export class KnexSupplierRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: KnexSupplierRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new KnexSupplierRepository(trx)));
  }

  async clinicTimezone(clinicId: string) {
    return (await this.connection("clinics").select("timezone").where({ id: clinicId }).first())?.timezone as string | undefined;
  }

  async lockCashDay(clinicId: string, branchId: string, businessDate: string) {
    return lockCashDay(this.connection, clinicId, branchId, businessDate);
  }

  cashDrawerExpectedCents(input: { clinicId: string; branchId: string; businessDate: string; start: Date; end: Date }) {
    return readCashDrawerExpectedCents(this.connection, input);
  }

  async hasLiveOwnerAuthorization(clinicId: string, userId: string, branchId: string, permission: string) {
    const result = await this.connection.raw(`
      SELECT 1
      FROM users AS authorized_user
      JOIN branches AS authorized_branch
        ON authorized_branch.clinic_id = authorized_user.clinic_id
       AND authorized_branch.id = ?
       AND authorized_branch.is_active = true
      JOIN user_branches AS authorized_user_branch
        ON authorized_user_branch.clinic_id = authorized_user.clinic_id
       AND authorized_user_branch.user_id = authorized_user.id
       AND authorized_user_branch.branch_id = authorized_branch.id
      JOIN user_roles AS authorized_user_role
        ON authorized_user_role.clinic_id = authorized_user.clinic_id
       AND authorized_user_role.user_id = authorized_user.id
      JOIN roles AS authorized_role
        ON authorized_role.clinic_id = authorized_user_role.clinic_id
       AND authorized_role.id = authorized_user_role.role_id
       AND authorized_role.code = 'OWNER'
       AND authorized_role.is_active = true
      JOIN role_permissions AS authorized_role_permission
        ON authorized_role_permission.clinic_id = authorized_role.clinic_id
       AND authorized_role_permission.role_id = authorized_role.id
      JOIN permissions AS authorized_permission
        ON authorized_permission.id = authorized_role_permission.permission_id
       AND authorized_permission.code = ?
       AND authorized_permission.is_active = true
      WHERE authorized_user.clinic_id = ?
        AND authorized_user.id = ?
        AND authorized_user.status = 'ACTIVE'
      FOR SHARE OF authorized_user, authorized_branch, authorized_user_branch,
        authorized_user_role, authorized_role, authorized_role_permission, authorized_permission
    `, [branchId, permission, clinicId, userId]);
    return result.rows.length > 0;
  }

  async list(clinicId: string, branchIds: string[]) {
    const rows = await this.connection("suppliers as supplier")
      .where("supplier.clinic_id", clinicId)
      .select(
        "supplier.*",
        this.connection.raw(`coalesce((
          select sum(invoice.amount) from supplier_invoices invoice
          where invoice.clinic_id = supplier.clinic_id and invoice.supplier_id = supplier.id
            and invoice.record_origin = 'ERP_V1' and invoice.branch_id = any(?::uuid[])
        ), 0) as invoiced`, [branchIds]),
        this.connection.raw(`coalesce((
          select sum(payment.amount) from supplier_payments payment
          left join supplier_payment_reversals reversal on reversal.supplier_payment_id = payment.id
          where payment.clinic_id = supplier.clinic_id and payment.supplier_id = supplier.id
            and payment.record_origin = 'ERP_V1' and payment.branch_id = any(?::uuid[]) and reversal.id is null
        ), 0) as paid`, [branchIds]),
        this.connection.raw(`coalesce((
          select sum(allocation.amount) from supplier_payment_allocations allocation
          left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
          where allocation.clinic_id = supplier.clinic_id and allocation.supplier_id = supplier.id
            and allocation.branch_id = any(?::uuid[]) and reversal.id is null
        ), 0) as allocated`, [branchIds]),
        this.connection.raw(`coalesce((
          select sum(refund.amount) from supplier_refunds refund
          where refund.clinic_id = supplier.clinic_id and refund.supplier_id = supplier.id
            and refund.branch_id = any(?::uuid[])
        ), 0) as refunded`, [branchIds]),
        this.connection.raw(`coalesce((
          select sum(greatest(payment.amount
            - coalesce((select sum(allocation.amount) from supplier_payment_allocations allocation left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id where allocation.clinic_id = payment.clinic_id and allocation.supplier_payment_id = payment.id and reversal.id is null), 0)
            - coalesce((select sum(refund.amount) from supplier_refunds refund where refund.clinic_id = payment.clinic_id and refund.supplier_payment_id = payment.id), 0), 0))
          from supplier_payments payment
          left join supplier_payment_reversals payment_reversal on payment_reversal.supplier_payment_id = payment.id
          where payment.clinic_id = supplier.clinic_id and payment.supplier_id = supplier.id
            and payment.record_origin = 'ERP_V1' and payment.branch_id = any(?::uuid[]) and payment_reversal.id is null
        ), 0) as unallocated`, [branchIds]),
        this.connection.raw(`coalesce((
          select sum(invoice.amount) from supplier_invoices invoice
          where invoice.clinic_id = supplier.clinic_id and invoice.supplier_id = supplier.id
            and invoice.record_origin = 'LEGACY_UNRECONCILED'
        ), 0) as legacy_invoiced`),
        this.connection.raw(`coalesce((
          select sum(payment.amount) from supplier_payments payment
          where payment.clinic_id = supplier.clinic_id and payment.supplier_id = supplier.id
            and payment.record_origin = 'LEGACY_UNRECONCILED'
        ), 0) as legacy_paid`),
      )
      .orderBy("supplier.name");
    return rows.map(this.projectSupplier);
  }

  async find(clinicId: string, id: string) {
    return (await this.connection("suppliers").where({ clinic_id: clinicId, id }).first()) ?? null;
  }

  async lockSupplier(clinicId: string, id: string) {
    return (await this.connection("suppliers").where({ clinic_id: clinicId, id }).forUpdate().first()) ?? null;
  }

  async create(input: Row, actor: string) {
    const [row] = await this.connection("suppliers").insert(input).returning("*");
    await this.audit(input.clinic_id, null, actor, "SUPPLIER_CREATED", "SUPPLIER", row.id, null, { changedFields: ["name", "phone", "contactName", "notes"] });
    return this.projectSupplier({ ...row, invoiced: 0, paid: 0, allocated: 0, refunded: 0, legacy_invoiced: 0, legacy_paid: 0 });
  }

  idempotencyCommand(clinicId: string, operationType: string, key: string) {
    return this.connection("finance_idempotency_commands").where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key }).first();
  }

  async claimIdempotencyCommand(clinicId: string, operationType: string, key: string, requestFingerprint: string) {
    const inserted = await this.connection("finance_idempotency_commands").insert({
      clinic_id: clinicId,
      operation_type: operationType,
      idempotency_key: key,
      canonical_version: 1,
      request_fingerprint: requestFingerprint,
    }).onConflict(["clinic_id", "operation_type", "idempotency_key"]).ignore().returning("*");
    const row = inserted[0] ?? await this.connection("finance_idempotency_commands")
      .where({ clinic_id: clinicId, operation_type: operationType, idempotency_key: key })
      .forUpdate()
      .first();
    return { created: inserted.length === 1, row };
  }

  invoiceByKey(clinicId: string, key: string) {
    return this.connection("supplier_invoices").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  paymentByKey(clinicId: string, key: string) {
    return this.connection("supplier_payments").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  paymentById(clinicId: string, supplierId: string, id: string) {
    return this.connection("supplier_payments").where({ clinic_id: clinicId, supplier_id: supplierId, id }).first();
  }

  lockPayment(clinicId: string, supplierId: string, branchId: string, id: string) {
    return this.connection("supplier_payments as payment")
      .where({
        "payment.clinic_id": clinicId,
        "payment.supplier_id": supplierId,
        "payment.branch_id": branchId,
        "payment.id": id,
        "payment.record_origin": "ERP_V1",
      })
      .whereNotExists(function activePayment() {
        this.select(1)
          .from("supplier_payment_reversals as reversal")
          .whereRaw("reversal.clinic_id = payment.clinic_id")
          .whereRaw("reversal.supplier_payment_id = payment.id");
      })
      .select("payment.*")
      .forUpdate()
      .first();
  }

  nextReference(clinicId: string, type: FinanceReferenceType) {
    return nextFinanceReference(this.connection, clinicId, type);
  }

  async createInvoice(input: Row) {
    const [row] = await this.connection("supplier_invoices").insert(input).returning("*");
    await this.audit(input.clinic_id, input.branch_id, input.created_by, "SUPPLIER_INVOICE_POSTED", "SUPPLIER_INVOICE", row.id, null, {
      supplierId: input.supplier_id,
      invoiceNumber: input.invoice_number,
      internalReference: input.internal_reference,
      amount: money(input.amount),
      invoiceDate: input.invoice_date,
    });
    return row;
  }

  async createPayment(input: Row) {
    const [row] = await this.connection("supplier_payments").insert(input).returning("*");
    return row;
  }

  async hasSimilarActivePayment(input: {
    clinicId: string;
    supplierId: string;
    branchId: string;
    amount: string;
    method: string;
    paymentDate: string;
  }, excludePaymentId?: string) {
    const query = this.connection("supplier_payments as payment")
      .leftJoin("supplier_payment_reversals as reversal", "reversal.supplier_payment_id", "payment.id")
      .where({
        "payment.clinic_id": input.clinicId,
        "payment.supplier_id": input.supplierId,
        "payment.branch_id": input.branchId,
        "payment.amount": input.amount,
        "payment.method": input.method,
        "payment.payment_date": input.paymentDate,
        "payment.record_origin": "ERP_V1",
      })
      .whereNull("reversal.id");
    if (excludePaymentId) query.whereNot("payment.id", excludePaymentId);
    const row = await query.select("payment.id").first();
    return Boolean(row);
  }

  async lockPaymentEvidence(clinicId: string, branchId: string, method: string, externalReference: string) {
    const normalized = externalReference.trim().replace(/\s+/g, " ").toUpperCase();
    await this.connection.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [
      `supplier-payment-evidence:${clinicId}:${branchId}:${method}:${normalized}`,
    ]);
    return normalized;
  }

  async paymentEvidenceExists(clinicId: string, branchId: string, method: string, normalizedReference: string) {
    return Boolean(await this.connection("supplier_payment_evidence_claims")
      .where({ clinic_id: clinicId, branch_id: branchId, method, normalized_reference: normalizedReference })
      .first());
  }

  async lockSimilarPaymentSignature(input: {
    clinicId: string;
    supplierId: string;
    branchId: string;
    amount: string;
    method: string;
    paymentDate: string;
  }) {
    const signature = [input.clinicId, input.supplierId, input.branchId, input.amount, input.method, input.paymentDate].join(":");
    await this.connection.raw("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`supplier-payment-similar:${signature}`]);
  }

  async preparePaymentEvidenceCorrection(paymentId: string) {
    await this.connection.raw("SELECT set_config('class_dent.supplier_correction_payment_id', ?, true)", [paymentId]);
  }

  async createAllocations(rows: Row[]) {
    if (!rows.length) return [];
    return this.connection("supplier_payment_allocations").insert(rows).returning("*");
  }

  async auditAllocations(input: { clinicId: string; branchId: string; actorId: string; supplierId: string; paymentId: string; rows: Row[] }) {
    await this.audit(input.clinicId, input.branchId, input.actorId, "SUPPLIER_PAYMENT_ALLOCATED", "SUPPLIER_PAYMENT", input.paymentId, null, {
      supplierId: input.supplierId,
      allocations: input.rows.map((row) => ({ invoiceId: row.supplier_invoice_id, amount: money(row.amount) })),
    });
  }

  async activePaymentAllocations(clinicId: string, paymentId: string, lock = false) {
    const query = this.connection("supplier_payment_allocations as allocation")
      .leftJoin("supplier_payment_allocation_reversals as reversal", "reversal.supplier_payment_allocation_id", "allocation.id")
      .where({ "allocation.clinic_id": clinicId, "allocation.supplier_payment_id": paymentId })
      .whereNull("reversal.id")
      .select("allocation.*")
      .orderBy("allocation.id");
    if (lock) query.forUpdate("allocation");
    return query;
  }

  async paymentRefundTotal(clinicId: string, paymentId: string) {
    return money((await this.connection("supplier_refunds").where({ clinic_id: clinicId, supplier_payment_id: paymentId }).sum({ total: "amount" }).first())?.total);
  }

  async allocationById(clinicId: string, supplierId: string, branchId: string, paymentId: string, allocationId: string, lock = false) {
    const query = this.connection("supplier_payment_allocations").where({
      clinic_id: clinicId,
      supplier_id: supplierId,
      branch_id: branchId,
      supplier_payment_id: paymentId,
      id: allocationId,
    });
    if (lock) query.forUpdate();
    return query.first();
  }

  allocationReversalByKey(clinicId: string, key: string) {
    return this.connection("supplier_payment_allocation_reversals").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async createAllocationReversal(input: Row) {
    const [row] = await this.connection("supplier_payment_allocation_reversals").insert(input).returning("*");
    await this.audit(input.clinic_id, input.branch_id, input.reversed_by, "SUPPLIER_ALLOCATION_REVERSED", "SUPPLIER_PAYMENT_ALLOCATION", input.supplier_payment_allocation_id, input.reason, {
      supplierId: input.supplier_id,
      paymentId: input.supplier_payment_id,
      invoiceId: input.supplier_invoice_id,
      referenceNumber: input.reference_number,
    }, input.reversed_at);
    return row;
  }

  paymentReversalByKey(clinicId: string, key: string) {
    return this.connection("supplier_payment_reversals").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  correctionScopeByKey(clinicId: string, key: string) {
    return this.connection("supplier_payment_reversals")
      .select("supplier_id", "branch_id", "replacement_supplier_id", "replacement_branch_id")
      .where({ clinic_id: clinicId, idempotency_key: key })
      .first();
  }

  async createPaymentReversal(input: Row) {
    const [row] = await this.connection("supplier_payment_reversals").insert(input).returning("*");
    await this.audit(input.clinic_id, input.branch_id, input.reversed_by, "SUPPLIER_PAYMENT_REVERSED", "SUPPLIER_PAYMENT", input.supplier_payment_id, input.reason, {
      supplierId: input.supplier_id,
      replacementPaymentId: input.replacement_payment_id,
      referenceNumber: input.reference_number,
    }, input.reversed_at);
    return row;
  }

  refundByKey(clinicId: string, key: string) {
    return this.connection("supplier_refunds").where({ clinic_id: clinicId, idempotency_key: key }).first();
  }

  async createRefund(input: Row) {
    const [row] = await this.connection("supplier_refunds").insert(input).returning("*");
    await this.audit(input.clinic_id, input.branch_id, input.created_by, "SUPPLIER_REFUND_POSTED", "SUPPLIER_REFUND", row.id, null, {
      supplierId: input.supplier_id,
      paymentId: input.supplier_payment_id,
      amount: money(input.amount),
      method: input.method,
      refundDate: input.refund_date,
      businessDate: input.business_date,
      referenceNumber: input.reference_number,
    }, input.occurred_at);
    return this.projectRefund(row);
  }

  async refundResultByKey(clinicId: string, key: string) {
    const row = await this.refundByKey(clinicId, key);
    return row ? this.projectRefund(row) : null;
  }

  async auditPayment(input: Row, allocationRows: Row[]) {
    await this.audit(input.clinic_id, input.branch_id, input.created_by, "SUPPLIER_PAYMENT_POSTED", "SUPPLIER_PAYMENT", input.id, null, {
      supplierId: input.supplier_id,
      internalReference: input.internal_reference,
      amount: money(input.amount),
      method: input.method,
      paymentDate: input.payment_date,
      businessDate: input.business_date,
      allocations: allocationRows.map((row) => ({ invoiceId: row.supplier_invoice_id, amount: money(row.amount) })),
    }, input.occurred_at);
  }

  async lockInvoices(clinicId: string, supplierId: string, branchId: string, invoiceIds: string[]) {
    if (!invoiceIds.length) return [];
    return this.connection("supplier_invoices")
      .where({ clinic_id: clinicId, supplier_id: supplierId, branch_id: branchId, record_origin: "ERP_V1" })
      .whereIn("id", [...new Set(invoiceIds)].sort())
      .orderBy("id")
      .forUpdate();
  }

  async invoiceAllocationTotals(clinicId: string, invoiceIds: string[]): Promise<Array<{ invoiceId: string; total: string }>> {
    if (!invoiceIds.length) return [];
    return this.connection("supplier_payment_allocations as allocation")
      .leftJoin("supplier_payment_allocation_reversals as reversal", "reversal.supplier_payment_allocation_id", "allocation.id")
      .where("allocation.clinic_id", clinicId)
      .whereIn("allocation.supplier_invoice_id", invoiceIds)
      .whereNull("reversal.id")
      .select("allocation.supplier_invoice_id as invoiceId")
      .sum({ total: "allocation.amount" })
      .groupBy("allocation.supplier_invoice_id") as unknown as Array<{ invoiceId: string; total: string }>;
  }

  async paymentResultByKey(clinicId: string, key: string) {
    const row = await this.connection("supplier_payments as payment")
      .where({ "payment.clinic_id": clinicId, "payment.idempotency_key": key })
      .select("payment.*")
      .select(this.connection.raw(`coalesce((
        select sum(allocation.amount) from supplier_payment_allocations allocation
        left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
        where allocation.clinic_id = payment.clinic_id and allocation.supplier_payment_id = payment.id and reversal.id is null
      ), 0) as allocated_amount`))
      .select(this.connection.raw(`coalesce((select sum(refund.amount) from supplier_refunds refund where refund.clinic_id = payment.clinic_id and refund.supplier_payment_id = payment.id), 0) as refunded_amount`))
      .select(this.connection.raw(`exists(
        select 1 from supplier_payments similar_payment
        left join supplier_payment_reversals similar_reversal on similar_reversal.supplier_payment_id = similar_payment.id
        where similar_payment.clinic_id = payment.clinic_id
          and similar_payment.supplier_id = payment.supplier_id
          and similar_payment.branch_id = payment.branch_id
          and similar_payment.method = payment.method
          and similar_payment.payment_date = payment.payment_date
          and similar_payment.amount = payment.amount
          and similar_payment.id <> payment.id
          and similar_payment.record_origin = 'ERP_V1'
          and similar_reversal.id is null
      ) as duplicate_risk`))
      .select(this.connection.raw(`coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', allocation.id,
          'invoiceId', allocation.supplier_invoice_id,
          'invoiceNumber', invoice.invoice_number,
          'amount', allocation.amount
        ) order by allocation.created_at)
        from supplier_payment_allocations allocation
        join supplier_invoices invoice on invoice.id = allocation.supplier_invoice_id and invoice.clinic_id = allocation.clinic_id
        left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
        where allocation.clinic_id = payment.clinic_id and allocation.supplier_payment_id = payment.id and reversal.id is null
      ), '[]'::jsonb) as allocations`))
      .first();
    return row ? this.projectPayment(row) : null;
  }

  async paymentResultById(clinicId: string, id: string) {
    const payment = await this.connection("supplier_payments").select("idempotency_key").where({ clinic_id: clinicId, id }).first();
    return payment ? this.paymentResultByKey(clinicId, payment.idempotency_key) : null;
  }

  async paymentResultByAllocationKey(clinicId: string, key: string) {
    const allocation = await this.connection("supplier_payment_allocations").select("supplier_payment_id").where({ clinic_id: clinicId, idempotency_key: key }).first();
    return allocation ? this.paymentResultById(clinicId, allocation.supplier_payment_id) : null;
  }

  async paymentResultByAllocationReversalKey(clinicId: string, key: string) {
    const reversal = await this.allocationReversalByKey(clinicId, key);
    return reversal ? this.paymentResultById(clinicId, reversal.supplier_payment_id) : null;
  }

  async replacementResultByCorrectionKey(clinicId: string, key: string) {
    const reversal = await this.paymentReversalByKey(clinicId, key);
    return reversal?.replacement_payment_id ? this.paymentResultById(clinicId, reversal.replacement_payment_id) : null;
  }

  async ledger(clinicId: string, supplierId: string, branchIds: string[]) {
    const invoices = await this.connection("supplier_invoices as invoice")
      .where({ "invoice.clinic_id": clinicId, "invoice.supplier_id": supplierId })
      .where((builder) => builder.whereIn("invoice.branch_id", branchIds).orWhere("invoice.record_origin", "LEGACY_UNRECONCILED"))
      .select("invoice.*")
      .select(this.connection.raw(`coalesce((
        select sum(allocation.amount) from supplier_payment_allocations allocation
        left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
        where allocation.clinic_id = invoice.clinic_id and allocation.supplier_invoice_id = invoice.id and reversal.id is null
      ), 0) as allocated_amount`))
      .orderBy("invoice.invoice_date", "desc");
    const payments = await this.connection("supplier_payments as payment")
      .where({ "payment.clinic_id": clinicId, "payment.supplier_id": supplierId })
      .where((builder) => builder.whereIn("payment.branch_id", branchIds).orWhere("payment.record_origin", "LEGACY_UNRECONCILED"))
      .select("payment.*")
      .select(this.connection.raw(`coalesce((
        select sum(allocation.amount) from supplier_payment_allocations allocation
        left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
        where allocation.clinic_id = payment.clinic_id and allocation.supplier_payment_id = payment.id and reversal.id is null
      ), 0) as allocated_amount`))
      .select(this.connection.raw(`coalesce((select sum(refund.amount) from supplier_refunds refund where refund.clinic_id = payment.clinic_id and refund.supplier_payment_id = payment.id), 0) as refunded_amount`))
      .select(this.connection.raw(`coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', allocation.id,
          'invoiceId', allocation.supplier_invoice_id,
          'invoiceNumber', invoice.invoice_number,
          'amount', allocation.amount
        ) order by allocation.created_at)
        from supplier_payment_allocations allocation
        join supplier_invoices invoice on invoice.id = allocation.supplier_invoice_id and invoice.clinic_id = allocation.clinic_id
        left join supplier_payment_allocation_reversals reversal on reversal.supplier_payment_allocation_id = allocation.id
        where allocation.clinic_id = payment.clinic_id and allocation.supplier_payment_id = payment.id and reversal.id is null
      ), '[]'::jsonb) as allocations`))
      .select(this.connection.raw("exists(select 1 from supplier_payment_reversals reversal where reversal.supplier_payment_id = payment.id) as reversed"))
      .orderBy("payment.occurred_at", "desc");
    return {
      invoices: invoices.map((row) => ({
        id: row.id,
        branchId: row.branch_id,
        invoiceNumber: row.invoice_number,
        internalReference: row.internal_reference,
        invoiceDate: calendarDate(row.invoice_date),
        amount: money(row.amount),
        allocatedAmount: money(row.allocated_amount),
        outstandingAmount: centsToMoney(moneyToCents(row.amount) - moneyToCents(row.allocated_amount)),
        recordOrigin: row.record_origin,
      })),
      payments: payments.map(this.projectPayment),
    };
  }

  private projectSupplier = (row: Row) => {
    const invoiced = moneyToCents(row.invoiced);
    const paid = moneyToCents(row.paid);
    const allocated = moneyToCents(row.allocated);
    const refunded = moneyToCents(row.refunded);
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      contactName: row.contact_name,
      notes: row.notes,
      status: row.status,
      invoiced: centsToMoney(invoiced),
      paid: centsToMoney(paid),
      allocated: centsToMoney(allocated),
      refunded: centsToMoney(refunded),
      unallocated: money(row.unallocated),
      outstanding: centsToMoney(invoiced - allocated),
      balance: centsToMoney(invoiced - allocated),
      legacyInvoiced: money(row.legacy_invoiced),
      legacyPaid: money(row.legacy_paid),
      hasLegacyUnreconciled: money(row.legacy_invoiced) !== "0.00" || money(row.legacy_paid) !== "0.00",
    };
  };

  private projectPayment = (row: Row) => {
    const amount = moneyToCents(row.amount);
    const allocated = moneyToCents(row.allocated_amount);
    const refunded = moneyToCents(row.refunded_amount);
    return {
      id: row.id,
      supplierId: row.supplier_id,
      branchId: row.branch_id,
      amount: centsToMoney(amount),
      allocatedAmount: centsToMoney(allocated),
      refundedAmount: centsToMoney(refunded),
      unallocatedAmount: centsToMoney(amount - allocated - refunded > 0n ? amount - allocated - refunded : 0n),
      method: row.method,
      paymentDate: row.payment_date ? calendarDate(row.payment_date) : null,
      businessDate: row.business_date ? calendarDate(row.business_date) : null,
      referenceNumber: row.internal_reference,
      externalReference: row.external_reference ?? row.reference,
      allocations: Array.isArray(row.allocations) ? row.allocations.map((allocation: Row) => ({
        id: allocation.id,
        invoiceId: allocation.invoiceId,
        invoiceNumber: allocation.invoiceNumber,
        amount: money(allocation.amount),
      })) : [],
      recordOrigin: row.record_origin,
      occurredAt: row.occurred_at,
      reversed: Boolean(row.reversed),
      duplicateRisk: Boolean(row.duplicate_risk),
    };
  };

  private projectRefund = (row: Row) => ({
    id: row.id,
    supplierId: row.supplier_id,
    paymentId: row.supplier_payment_id,
    branchId: row.branch_id,
    amount: money(row.amount),
    method: row.method,
    refundDate: calendarDate(row.refund_date),
    businessDate: calendarDate(row.business_date),
    referenceNumber: row.reference_number,
    externalReference: row.external_reference,
    occurredAt: row.occurred_at,
  });

  async audit(
    clinicId: string,
    branchId: string | null,
    actor: string,
    action: string,
    type: string,
    id: string,
    reason: string | null,
    metadata: Row,
    occurredAt?: Date,
  ) {
    await this.connection("audit_logs").insert({
      clinic_id: clinicId,
      branch_id: branchId,
      actor_user_id: actor,
      action,
      entity_type: type,
      entity_id: id,
      reason,
      metadata: JSON.stringify(metadata),
      ...(occurredAt ? { created_at: occurredAt } : {}),
    });
  }
}
