import { createHash } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";
import { MONEY_NUMERIC_12_2_MAX_CENTS, MONEY_NUMERIC_14_2_MAX_CENTS, centsToMoney, moneyToCents, normalizeMoney, normalizeMoneyWithin } from "../../../shared/money";
import { applyCashDrawerAdjustment } from "../../../shared/cash-drawer";
import { localDateAt, localDayUtcRange } from "../../schedules/domain/clinic-time";
import { calendarDate } from "../../../shared/time/calendar-date";
import type { AuthContext } from "../../auth/auth.types";
import { KnexSupplierRepository } from "../infrastructure/knex-supplier.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const METHODS = ["CASH", "CARD", "INSTAPAY", "BANK_TRANSFER", "ELECTRONIC_WALLET"] as const;
type PaymentMethod = (typeof METHODS)[number];
type AllocationInput = { invoiceId: string; amount: string };
const normalizePaymentEvidence = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();

export class SupplierService {
  constructor(
    private readonly repository: KnexSupplierRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(context: AuthContext) {
    this.require(context, "suppliers.view");
    return this.repository.list(context.clinic.id, context.branches.map((branch) => branch.id));
  }

  async create(context: AuthContext, input: Record<string, unknown>) {
    this.requireOwner(context, "suppliers.manage");
    try {
      return await this.repository.transaction((repo) => repo.create({
        clinic_id: context.clinic.id,
        name: this.text(input.name, "name", 180),
        phone: this.optional(input.phone, "phone", 50),
        contact_name: this.optional(input.contactName, "contactName", 180),
        notes: this.optional(input.notes, "notes", 2000),
        status: "ACTIVE",
      }, context.user.id));
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async invoice(context: AuthContext, supplierId: string, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_invoices.create");
    const command = this.invoiceCommand(context, supplierId, input);
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, command.branchId, "supplier_invoices.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_INVOICE",
          command.key,
          command.fingerprint,
          () => repo.invoiceByKey(context.clinic.id, command.key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { supplier_id: command.supplierId, branch_id: command.branchId });
          return replay;
        }
        await this.assertSupplier(repo, context, command.supplierId);
        const reference = await repo.nextReference(context.clinic.id, "SIV");
        return repo.createInvoice({
          clinic_id: context.clinic.id,
          supplier_id: command.supplierId,
          branch_id: command.branchId,
          invoice_number: command.invoiceNumber,
          internal_reference: reference,
          invoice_date: command.invoiceDate,
          amount: command.amount,
          status: "POSTED",
          idempotency_key: command.key,
          created_by: context.user.id,
          record_origin: "ERP_V1",
        });
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async payment(context: AuthContext, supplierId: string, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_payments.create");
    const operationAt = this.now();
    const command = await this.paymentCommand(context, supplierId, input, operationAt);
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, command.branchId, "supplier_payments.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_PAYMENT",
          command.key,
          command.fingerprint,
          () => repo.paymentResultByKey(context.clinic.id, command.key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { supplierId: command.supplierId, branchId: command.branchId });
          return replay;
        }
        const normalizedEvidence = await repo.lockPaymentEvidence(
          context.clinic.id,
          command.branchId,
          command.method,
          command.externalReference,
        );
        if (await repo.paymentEvidenceExists(context.clinic.id, command.branchId, command.method, normalizedEvidence))
          throw this.conflict("SUPPLIER_PAYMENT_EVIDENCE_REUSED");
        const similarity = {
          clinicId: context.clinic.id,
          supplierId: command.supplierId,
          branchId: command.branchId,
          amount: command.amount,
          method: command.method,
          paymentDate: command.paymentDate,
        };
        await repo.lockSimilarPaymentSignature(similarity);
        const duplicateRisk = await repo.hasSimilarActivePayment(similarity);
        if (duplicateRisk && !command.duplicateRiskAcknowledged)
          throw this.conflict("SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED");
        if (command.method === "CASH") {
          await this.assertCashDrawerAdjustment(
            repo,
            context.clinic.id,
            command.branchId,
            command.businessDate,
            -moneyToCents(command.amount),
          );
        }
        await this.assertSupplier(repo, context, command.supplierId);
        const invoices = await repo.lockInvoices(
          context.clinic.id,
          command.supplierId,
          command.branchId,
          command.allocations.map((allocation) => allocation.invoiceId),
        );
        if (invoices.length !== new Set(command.allocations.map((allocation) => allocation.invoiceId)).size)
          throw this.notFound("SUPPLIER_INVOICE_NOT_FOUND");
        const currentTotals = await repo.invoiceAllocationTotals(context.clinic.id, invoices.map((invoice) => invoice.id));
        const allocatedByInvoice = new Map(currentTotals.map((row) => [row.invoiceId, moneyToCents(row.total)]));
        for (const allocation of command.allocations) {
          const invoice = invoices.find((candidate) => candidate.id === allocation.invoiceId)!;
          const remaining = moneyToCents(invoice.amount) - (allocatedByInvoice.get(invoice.id) ?? 0n);
          if (moneyToCents(allocation.amount) > remaining)
            throw this.conflict("SUPPLIER_INVOICE_ALLOCATION_EXCEEDS_OUTSTANDING");
        }
        const reference = await repo.nextReference(context.clinic.id, "SPY");
        const payment = await repo.createPayment({
          clinic_id: context.clinic.id,
          supplier_id: command.supplierId,
          branch_id: command.branchId,
          amount: command.amount,
          method: command.method,
          payment_date: command.paymentDate,
          business_date: command.businessDate,
          internal_reference: reference,
          external_reference: command.externalReference,
          reference: command.externalReference,
          idempotency_key: command.key,
          created_by: context.user.id,
          occurred_at: operationAt,
          record_origin: "ERP_V1",
        });
        const allocationRows = await repo.createAllocations(command.allocations.map((allocation) => ({
          clinic_id: context.clinic.id,
          supplier_id: command.supplierId,
          branch_id: command.branchId,
          supplier_payment_id: payment.id,
          supplier_invoice_id: allocation.invoiceId,
          amount: allocation.amount,
          idempotency_key: command.key,
          created_by: context.user.id,
        })));
        await repo.auditPayment(payment, allocationRows);
        return (await repo.paymentResultByKey(context.clinic.id, command.key))!;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async allocatePayment(context: AuthContext, supplierId: string, paymentId: string, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_payments.create");
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const normalizedPaymentId = this.uuid(paymentId, "paymentId");
    const payment = await this.repository.paymentById(context.clinic.id, normalizedSupplierId, normalizedPaymentId);
    if (!payment || payment.record_origin !== "ERP_V1") throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
    const branchId = this.authorizedBranch(context, payment.branch_id);
    const allocations = this.allocations(input.allocations);
    if (!allocations.length) throw this.invalid("allocations");
    const key = this.idempotency(input.idempotencyKey);
    const fingerprint = financialCommandFingerprint("SUPPLIER_ALLOCATION", {
      clinicId: context.clinic.id,
      actorUserId: context.user.id,
      supplierId: normalizedSupplierId,
      paymentId: normalizedPaymentId,
      branchId,
      allocations,
    });
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, branchId, "supplier_payments.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_ALLOCATION",
          key,
          fingerprint,
          () => repo.paymentResultByAllocationKey(context.clinic.id, key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { id: normalizedPaymentId, supplierId: normalizedSupplierId, branchId });
          return replay;
        }
        await this.assertSupplier(repo, context, normalizedSupplierId);
        const lockedPayment = await repo.lockPayment(context.clinic.id, normalizedSupplierId, branchId, normalizedPaymentId);
        if (!lockedPayment) throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
        const existingAllocations = await repo.activePaymentAllocations(context.clinic.id, normalizedPaymentId);
        const refunded = moneyToCents(await repo.paymentRefundTotal(context.clinic.id, normalizedPaymentId));
        const available = moneyToCents(lockedPayment.amount)
          - existingAllocations.reduce((sum, row) => sum + moneyToCents(row.amount), 0n)
          - refunded;
        const requested = allocations.reduce((sum, row) => sum + moneyToCents(row.amount), 0n);
        if (requested > available) throw this.conflict("SUPPLIER_PAYMENT_ALLOCATION_EXCEEDS_AVAILABLE");
        const invoices = await repo.lockInvoices(context.clinic.id, normalizedSupplierId, branchId, allocations.map((row) => row.invoiceId));
        if (invoices.length !== allocations.length) throw this.notFound("SUPPLIER_INVOICE_NOT_FOUND");
        await this.assertInvoiceCapacity(repo, context.clinic.id, invoices, allocations);
        const rows = await repo.createAllocations(allocations.map((allocation) => ({
          clinic_id: context.clinic.id,
          supplier_id: normalizedSupplierId,
          branch_id: branchId,
          supplier_payment_id: normalizedPaymentId,
          supplier_invoice_id: allocation.invoiceId,
          amount: allocation.amount,
          idempotency_key: key,
          created_by: context.user.id,
        })));
        await repo.auditAllocations({
          clinicId: context.clinic.id,
          branchId,
          actorId: context.user.id,
          supplierId: normalizedSupplierId,
          paymentId: normalizedPaymentId,
          rows,
        });
        return (await repo.paymentResultById(context.clinic.id, normalizedPaymentId))!;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async reverseAllocation(
    context: AuthContext,
    supplierId: string,
    paymentId: string,
    allocationId: string,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "supplier_payments.create");
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const normalizedPaymentId = this.uuid(paymentId, "paymentId");
    const normalizedAllocationId = this.uuid(allocationId, "allocationId");
    const payment = await this.repository.paymentById(context.clinic.id, normalizedSupplierId, normalizedPaymentId);
    if (!payment || payment.record_origin !== "ERP_V1") throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
    const branchId = this.authorizedBranch(context, payment.branch_id);
    const reason = this.text(input.reason, "reason", 1000);
    const key = this.idempotency(input.idempotencyKey);
    const fingerprint = financialCommandFingerprint("SUPPLIER_ALLOCATION_REVERSAL", {
      clinicId: context.clinic.id,
      actorUserId: context.user.id,
      supplierId: normalizedSupplierId,
      paymentId: normalizedPaymentId,
      allocationId: normalizedAllocationId,
      branchId,
      reason,
    });
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, branchId, "supplier_payments.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_ALLOCATION_REVERSAL",
          key,
          fingerprint,
          () => repo.paymentResultByAllocationReversalKey(context.clinic.id, key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { id: normalizedPaymentId, supplierId: normalizedSupplierId, branchId });
          return replay;
        }
        await this.assertSupplier(repo, context, normalizedSupplierId);
        const lockedPayment = await repo.lockPayment(context.clinic.id, normalizedSupplierId, branchId, normalizedPaymentId);
        if (!lockedPayment) throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
        const allocation = await repo.allocationById(
          context.clinic.id,
          normalizedSupplierId,
          branchId,
          normalizedPaymentId,
          normalizedAllocationId,
          true,
        );
        if (!allocation) throw this.notFound("SUPPLIER_ALLOCATION_NOT_FOUND");
        const reference = await repo.nextReference(context.clinic.id, "SAL");
        await repo.createAllocationReversal({
          clinic_id: context.clinic.id,
          supplier_id: normalizedSupplierId,
          branch_id: branchId,
          supplier_payment_id: normalizedPaymentId,
          supplier_invoice_id: allocation.supplier_invoice_id,
          supplier_payment_allocation_id: normalizedAllocationId,
          reference_number: reference,
          idempotency_key: key,
          reason,
          reversed_by: context.user.id,
        });
        return (await repo.paymentResultById(context.clinic.id, normalizedPaymentId))!;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async correctPayment(context: AuthContext, supplierId: string, paymentId: string, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_payments.create");
    const operationAt = this.now();
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const normalizedPaymentId = this.uuid(paymentId, "paymentId");
    const original = await this.repository.paymentById(context.clinic.id, normalizedSupplierId, normalizedPaymentId);
    if (!original || original.record_origin !== "ERP_V1") throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
    const originalBranchId = this.authorizedBranch(context, original.branch_id);
    const reason = this.text(input.reason, "reason", 1000);
    const key = this.idempotency(input.idempotencyKey);
    if (!input.replacement || typeof input.replacement !== "object" || Array.isArray(input.replacement)) throw this.invalid("replacement");
    const replacementInput = input.replacement as Record<string, unknown>;
    const replacementSupplierId = replacementInput.supplierId === undefined
      ? normalizedSupplierId
      : this.uuid(replacementInput.supplierId, "replacement.supplierId");
    const replacementKey = `replacement:${createHash("sha256").update(key).digest("hex")}`;
    const replacement = await this.paymentCommand(context, replacementSupplierId, {
      ...replacementInput,
      idempotencyKey: replacementKey,
    }, operationAt);
    const fingerprint = financialCommandFingerprint("SUPPLIER_PAYMENT_CORRECTION", {
      clinicId: context.clinic.id,
      actorUserId: context.user.id,
      supplierId: normalizedSupplierId,
      paymentId: normalizedPaymentId,
      originalBranchId,
      reason,
      replacement: {
        supplierId: replacement.supplierId,
        branchId: replacement.branchId,
        amount: replacement.amount,
        method: replacement.method,
        paymentDate: replacement.paymentDate,
        businessDate: replacement.paymentDate,
        externalReference: replacement.externalReference,
        allocations: replacement.allocations,
      },
    });
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, originalBranchId, "supplier_payments.create");
        if (replacement.branchId !== originalBranchId)
          await this.assertLiveOwner(repo, context, replacement.branchId, "supplier_payments.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_PAYMENT_CORRECTION",
          key,
          fingerprint,
          () => repo.replacementResultByCorrectionKey(context.clinic.id, key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { supplierId: replacement.supplierId, branchId: replacement.branchId });
          return replay;
        }
        const similarity = {
          clinicId: context.clinic.id,
          supplierId: replacement.supplierId,
          branchId: replacement.branchId,
          amount: replacement.amount,
          method: replacement.method,
          paymentDate: replacement.paymentDate,
        };
        await repo.lockSimilarPaymentSignature(similarity);
        const duplicateRisk = await repo.hasSimilarActivePayment(similarity, normalizedPaymentId);
        if (duplicateRisk && !replacement.duplicateRiskAcknowledged)
          throw this.conflict("SUPPLIER_PAYMENT_DUPLICATE_REVIEW_REQUIRED");
        await repo.lockPaymentEvidence(
          context.clinic.id,
          replacement.branchId,
          replacement.method,
          replacement.externalReference,
        );
        const cashDays = [
          ...(original.method === "CASH" ? [{ branchId: originalBranchId, date: calendarDate(original.business_date) }] : []),
          ...(replacement.method === "CASH" ? [{ branchId: replacement.branchId, date: replacement.businessDate }] : []),
        ].filter((candidate, index, rows) => rows.findIndex((row) => row.branchId === candidate.branchId && row.date === candidate.date) === index)
          .sort((left, right) => `${left.branchId}:${left.date}`.localeCompare(`${right.branchId}:${right.date}`));
        for (const cashDay of cashDays) {
          await this.lockOpenCashDay(repo, context.clinic.id, cashDay.branchId, cashDay.date);
        }
        const lockedOriginal = await repo.lockPayment(context.clinic.id, normalizedSupplierId, originalBranchId, normalizedPaymentId);
        if (!lockedOriginal) throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
        const materialChange = replacement.supplierId !== normalizedSupplierId
          || replacement.branchId !== originalBranchId
          || replacement.amount !== normalizeMoney(lockedOriginal.amount)
          || replacement.method !== lockedOriginal.method
          || replacement.paymentDate !== calendarDate(lockedOriginal.payment_date)
          || normalizePaymentEvidence(replacement.externalReference) !== normalizePaymentEvidence(lockedOriginal.external_reference ?? lockedOriginal.reference);
        if (!materialChange) throw this.conflict("SUPPLIER_PAYMENT_CORRECTION_NO_CHANGE");
        const cashAdjustments = new Map<string, { branchId: string; date: string; delta: bigint }>();
        const addCashAdjustment = (branchId: string, date: string, delta: bigint) => {
          const key = `${branchId}:${date}`;
          const current = cashAdjustments.get(key);
          cashAdjustments.set(key, { branchId, date, delta: (current?.delta ?? 0n) + delta });
        };
        if (lockedOriginal.method === "CASH")
          addCashAdjustment(originalBranchId, calendarDate(lockedOriginal.business_date), moneyToCents(lockedOriginal.amount));
        if (replacement.method === "CASH")
          addCashAdjustment(replacement.branchId, replacement.businessDate, -moneyToCents(replacement.amount));
        for (const adjustment of cashAdjustments.values())
          await this.assertLockedCashDrawerAdjustment(repo, context.clinic.id, adjustment.branchId, adjustment.date, adjustment.delta);
        await this.assertSupplier(repo, context, normalizedSupplierId);
        if (replacement.supplierId !== normalizedSupplierId)
          await this.assertSupplier(repo, context, replacement.supplierId);
        const refunds = moneyToCents(await repo.paymentRefundTotal(context.clinic.id, normalizedPaymentId));
        if (refunds > 0n) throw this.conflict("REFUNDED_SUPPLIER_PAYMENT_CANNOT_BE_CORRECTED");
        const allocations = await repo.activePaymentAllocations(context.clinic.id, normalizedPaymentId, true);
        for (const [index, allocation] of allocations.entries()) {
          await repo.createAllocationReversal({
            clinic_id: context.clinic.id,
            supplier_id: normalizedSupplierId,
            branch_id: originalBranchId,
            supplier_payment_id: normalizedPaymentId,
            supplier_invoice_id: allocation.supplier_invoice_id,
            supplier_payment_allocation_id: allocation.id,
            reference_number: await repo.nextReference(context.clinic.id, "SAL"),
            idempotency_key: `${key}:allocation:${index}`,
            reason,
            reversed_by: context.user.id,
            reversed_at: operationAt,
          });
        }
        const invoices = await repo.lockInvoices(
          context.clinic.id,
          replacement.supplierId,
          replacement.branchId,
          replacement.allocations.map((row) => row.invoiceId),
        );
        if (invoices.length !== replacement.allocations.length) throw this.notFound("SUPPLIER_INVOICE_NOT_FOUND");
        await this.assertInvoiceCapacity(repo, context.clinic.id, invoices, replacement.allocations);
        await repo.preparePaymentEvidenceCorrection(normalizedPaymentId);
        const replacementRow = await repo.createPayment({
          clinic_id: context.clinic.id,
          supplier_id: replacement.supplierId,
          branch_id: replacement.branchId,
          amount: replacement.amount,
          method: replacement.method,
          payment_date: replacement.paymentDate,
          business_date: replacement.businessDate,
          internal_reference: await repo.nextReference(context.clinic.id, "SPY"),
          external_reference: replacement.externalReference,
          reference: replacement.externalReference,
          idempotency_key: replacementKey,
          created_by: context.user.id,
          occurred_at: operationAt,
          record_origin: "ERP_V1",
        });
        const allocationRows = await repo.createAllocations(replacement.allocations.map((allocation) => ({
          clinic_id: context.clinic.id,
          supplier_id: replacement.supplierId,
          branch_id: replacement.branchId,
          supplier_payment_id: replacementRow.id,
          supplier_invoice_id: allocation.invoiceId,
          amount: allocation.amount,
          idempotency_key: replacementKey,
          created_by: context.user.id,
        })));
        await repo.auditPayment(replacementRow, allocationRows);
        await repo.createPaymentReversal({
          clinic_id: context.clinic.id,
          supplier_id: normalizedSupplierId,
          branch_id: originalBranchId,
          supplier_payment_id: normalizedPaymentId,
          replacement_payment_id: replacementRow.id,
          replacement_supplier_id: replacement.supplierId,
          replacement_branch_id: replacement.branchId,
          reference_number: await repo.nextReference(context.clinic.id, "SPR"),
          idempotency_key: key,
          reason,
          reversed_by: context.user.id,
          reversed_at: operationAt,
        });
        return (await repo.paymentResultById(context.clinic.id, replacementRow.id))!;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async refundPayment(context: AuthContext, supplierId: string, paymentId: string, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_payments.create");
    const operationAt = this.now();
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const normalizedPaymentId = this.uuid(paymentId, "paymentId");
    const payment = await this.repository.paymentById(context.clinic.id, normalizedSupplierId, normalizedPaymentId);
    if (!payment || payment.record_origin !== "ERP_V1") throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
    const branchId = this.authorizedBranch(context, payment.branch_id);
    const amount = this.positiveMoney(input.amount);
    const method = this.one(input.method, METHODS, "method") as PaymentMethod;
    const refundDate = this.date(input.refundDate, "refundDate");
    const timezone = await this.repository.clinicTimezone(context.clinic.id) ?? "Africa/Cairo";
    const businessDate = localDateAt(operationAt, timezone);
    if (refundDate > businessDate) throw this.invalid("refundDate");
    const externalReference = this.optional(input.externalReference, "externalReference", 180);
    const key = this.idempotency(input.idempotencyKey);
    const fingerprint = financialCommandFingerprint("SUPPLIER_REFUND", {
      clinicId: context.clinic.id,
      actorUserId: context.user.id,
      supplierId: normalizedSupplierId,
      paymentId: normalizedPaymentId,
      branchId,
      amount,
      method,
      refundDate,
      businessDate: refundDate,
      externalReference,
    });
    try {
      return await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, branchId, "supplier_payments.create");
        const replay = await this.resolveIdempotent(
          repo,
          context.clinic.id,
          "SUPPLIER_REFUND",
          key,
          fingerprint,
          () => repo.refundResultByKey(context.clinic.id, key),
        );
        if (replay) {
          this.assertReplayBinding(replay, { supplierId: normalizedSupplierId, paymentId: normalizedPaymentId, branchId });
          return replay;
        }
        if (method === "CASH") {
          await this.assertCashDrawerAdjustment(
            repo,
            context.clinic.id,
            branchId,
            businessDate,
            moneyToCents(amount),
          );
        }
        await this.assertSupplier(repo, context, normalizedSupplierId);
        const lockedPayment = await repo.lockPayment(context.clinic.id, normalizedSupplierId, branchId, normalizedPaymentId);
        if (!lockedPayment) throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
        const allocations = await repo.activePaymentAllocations(context.clinic.id, normalizedPaymentId, true);
        const refunded = moneyToCents(await repo.paymentRefundTotal(context.clinic.id, normalizedPaymentId));
        const allocated = allocations.reduce((sum, row) => sum + moneyToCents(row.amount), 0n);
        const available = moneyToCents(lockedPayment.amount) - allocated - refunded;
        if (moneyToCents(amount) > available) throw this.conflict("SUPPLIER_REFUND_EXCEEDS_UNALLOCATED");
        return repo.createRefund({
          clinic_id: context.clinic.id,
          supplier_id: normalizedSupplierId,
          branch_id: branchId,
          supplier_payment_id: normalizedPaymentId,
          amount,
          method,
          refund_date: refundDate,
          business_date: businessDate,
          reference_number: await repo.nextReference(context.clinic.id, "SRF"),
          external_reference: externalReference,
          idempotency_key: key,
          created_by: context.user.id,
          occurred_at: operationAt,
        });
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
  }

  async ledger(context: AuthContext, supplierId: string) {
    this.require(context, "suppliers.view");
    const id = this.uuid(supplierId, "supplierId");
    await this.assertSupplier(this.repository, context, id, false);
    return this.repository.ledger(context.clinic.id, id, context.branches.map((branch) => branch.id));
  }

  async verifyPaymentOutcome(context: AuthContext, supplierId: string, idempotencyKey: string) {
    this.requireOwner(context, "supplier_payments.create");
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const key = this.idempotency(idempotencyKey);
    return this.repository.transaction(async (repo) => {
      await this.assertSupplier(repo, context, normalizedSupplierId, false);
      const payment = await repo.paymentResultByKey(context.clinic.id, key);
      if (!payment) {
        for (const branch of context.branches)
          if (await repo.hasLiveOwnerAuthorization(context.clinic.id, context.user.id, branch.id, "supplier_payments.create"))
            return { status: "NOT_FOUND" as const, payment: null };
        throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
      }
      if (payment.supplierId !== normalizedSupplierId) throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
      this.authorizedBranch(context, payment.branchId);
      await this.assertLiveOwner(repo, context, payment.branchId, "supplier_payments.create");
      return { status: "COMMITTED" as const, payment };
    });
  }

  async verifyCommandOutcome(context: AuthContext, supplierId: string, operationType: string, idempotencyKey: string) {
    this.requireOwner(context, "supplier_payments.create");
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const key = this.idempotency(idempotencyKey);
    return this.repository.transaction(async (repo) => {
      await this.assertSupplier(repo, context, normalizedSupplierId, false);
      const readers: Record<string, () => Promise<Record<string, any> | null>> = {
        SUPPLIER_ALLOCATION: () => repo.paymentResultByAllocationKey(context.clinic.id, key),
        SUPPLIER_ALLOCATION_REVERSAL: () => repo.paymentResultByAllocationReversalKey(context.clinic.id, key),
        SUPPLIER_PAYMENT_CORRECTION: () => repo.replacementResultByCorrectionKey(context.clinic.id, key),
        SUPPLIER_REFUND: () => repo.refundResultByKey(context.clinic.id, key),
      };
      const read = readers[operationType];
      if (!read) throw this.invalid("operationType");
      const result = await read();
      if (!result) {
        for (const branch of context.branches)
          if (await repo.hasLiveOwnerAuthorization(context.clinic.id, context.user.id, branch.id, "supplier_payments.create"))
            return { status: "NOT_FOUND" as const };
        throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
      }
      if (operationType === "SUPPLIER_PAYMENT_CORRECTION") {
        const scope = await repo.correctionScopeByKey(context.clinic.id, key);
        if (!scope || scope.supplier_id !== normalizedSupplierId) throw this.notFound("SUPPLIER_FINANCE_OUTCOME_NOT_FOUND");
        this.authorizedBranch(context, scope.branch_id);
        await this.assertLiveOwner(repo, context, scope.branch_id, "supplier_payments.create");
        return { status: "COMMITTED" as const };
      }
      if (result.supplierId !== normalizedSupplierId) throw this.notFound("SUPPLIER_FINANCE_OUTCOME_NOT_FOUND");
      this.authorizedBranch(context, result.branchId);
      await this.assertLiveOwner(repo, context, result.branchId, "supplier_payments.create");
      return { status: "COMMITTED" as const };
    });
  }

  async prepareRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    this.requireOwner(context, "supplier_payments.create");
    const operationAt = this.now();
    if (input.resourceType !== "SUPPLIER") throw this.invalid("resourceType");
    const supplierId = this.uuid(input.resourceId, "resourceId");
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const operationType = this.one(input.operationType, [
      "SUPPLIER_PAYMENT",
      "SUPPLIER_ALLOCATION",
      "SUPPLIER_ALLOCATION_REVERSAL",
      "SUPPLIER_PAYMENT_CORRECTION",
      "SUPPLIER_REFUND",
    ] as const, "operationType");
    const contextInput = input.context && typeof input.context === "object" && !Array.isArray(input.context)
      ? input.context as Record<string, unknown>
      : {};

    if (operationType === "SUPPLIER_PAYMENT") {
      const normalized = await this.paymentCommand(context, supplierId, command, operationAt);
      await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, normalized.branchId, "supplier_payments.create");
        await this.assertSupplier(repo, context, normalized.supplierId, false);
      });
      return {
        resourceType: "SUPPLIER" as const,
        resourceId: normalized.supplierId,
        branchId: normalized.branchId,
        operationType,
        idempotencyKey: normalized.key,
        canonicalVersion: 1,
        commandFingerprint: normalized.fingerprint,
        context: {},
        summary: { amount: normalized.amount, method: normalized.method, date: normalized.paymentDate },
      };
    }

    const paymentId = this.uuid(contextInput.paymentId, "paymentId");
    const payment = await this.repository.paymentById(context.clinic.id, supplierId, paymentId);
    if (!payment || payment.record_origin !== "ERP_V1") throw this.notFound("SUPPLIER_PAYMENT_NOT_FOUND");
    const branchId = this.authorizedBranch(context, payment.branch_id);
    const key = this.idempotency(command.idempotencyKey);
    let fingerprint = "", summary: Record<string, unknown> = {}, recoveryContext: Record<string, unknown> = { paymentId };

    if (operationType === "SUPPLIER_ALLOCATION") {
      const allocations = this.allocations(command.allocations);
      if (!allocations.length) throw this.invalid("allocations");
      fingerprint = financialCommandFingerprint(operationType, {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId,
        paymentId,
        branchId,
        allocations,
      });
      summary = { allocationCount: allocations.length };
    } else if (operationType === "SUPPLIER_ALLOCATION_REVERSAL") {
      const allocationId = this.uuid(contextInput.allocationId, "allocationId");
      const reason = this.text(command.reason, "reason", 1000);
      fingerprint = financialCommandFingerprint(operationType, {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId,
        paymentId,
        allocationId,
        branchId,
        reason,
      });
      recoveryContext = { paymentId, allocationId };
      summary = { reasonPresent: true };
    } else if (operationType === "SUPPLIER_PAYMENT_CORRECTION") {
      const reason = this.text(command.reason, "reason", 1000);
      if (!command.replacement || typeof command.replacement !== "object" || Array.isArray(command.replacement)) throw this.invalid("replacement");
      const replacementInput = command.replacement as Record<string, unknown>;
      const replacementSupplierId = replacementInput.supplierId === undefined
        ? supplierId
        : this.uuid(replacementInput.supplierId, "replacement.supplierId");
      const replacementKey = `replacement:${createHash("sha256").update(key).digest("hex")}`;
      const replacement = await this.paymentCommand(
        context,
        replacementSupplierId,
        { ...replacementInput, idempotencyKey: replacementKey },
        operationAt,
      );
      fingerprint = financialCommandFingerprint(operationType, {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId,
        paymentId,
        originalBranchId: branchId,
        reason,
        replacement: {
          supplierId: replacement.supplierId,
          branchId: replacement.branchId,
          amount: replacement.amount,
          method: replacement.method,
          paymentDate: replacement.paymentDate,
          businessDate: replacement.paymentDate,
          externalReference: replacement.externalReference,
          allocations: replacement.allocations,
        },
      });
      await this.repository.transaction(async (repo) => {
        await this.assertLiveOwner(repo, context, branchId, "supplier_payments.create");
        if (replacement.branchId !== branchId)
          await this.assertLiveOwner(repo, context, replacement.branchId, "supplier_payments.create");
        await this.assertSupplier(repo, context, supplierId, false);
        if (replacement.supplierId !== supplierId) await this.assertSupplier(repo, context, replacement.supplierId, false);
      });
      summary = { amount: replacement.amount, method: replacement.method, date: replacement.paymentDate, correction: true };
      return {
        resourceType: "SUPPLIER" as const,
        resourceId: supplierId,
        branchId,
        operationType,
        idempotencyKey: key,
        canonicalVersion: 1,
        commandFingerprint: fingerprint,
        context: recoveryContext,
        summary,
      };
    } else {
      const amount = this.positiveMoney(command.amount);
      const method = this.one(command.method, METHODS, "method") as PaymentMethod;
      const refundDate = this.date(command.refundDate, "refundDate");
      const timezone = await this.repository.clinicTimezone(context.clinic.id) ?? "Africa/Cairo";
      const businessDate = localDateAt(operationAt, timezone);
      if (refundDate > businessDate) throw this.invalid("refundDate");
      const externalReference = this.optional(command.externalReference, "externalReference", 180);
      fingerprint = financialCommandFingerprint(operationType, {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId,
        paymentId,
        branchId,
        amount,
        method,
        refundDate,
        businessDate: refundDate,
        externalReference,
      });
      summary = { amount, method, date: refundDate };
    }

    await this.repository.transaction(async (repo) => {
      await this.assertLiveOwner(repo, context, branchId, "supplier_payments.create");
      await this.assertSupplier(repo, context, supplierId, false);
    });
    return {
      resourceType: "SUPPLIER" as const,
      resourceId: supplierId,
      branchId,
      operationType,
      idempotencyKey: key,
      canonicalVersion: 1,
      commandFingerprint: fingerprint,
      context: recoveryContext,
      summary,
    };
  }

  async executeRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const supplierId = this.uuid(input.resourceId, "resourceId");
    const operationType = String(input.operationType);
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const recoveryContext = input.context && typeof input.context === "object" && !Array.isArray(input.context)
      ? input.context as Record<string, unknown>
      : {};
    if (operationType === "SUPPLIER_PAYMENT") return this.payment(context, supplierId, command);
    const paymentId = this.uuid(recoveryContext.paymentId, "paymentId");
    if (operationType === "SUPPLIER_ALLOCATION") return this.allocatePayment(context, supplierId, paymentId, command);
    if (operationType === "SUPPLIER_ALLOCATION_REVERSAL")
      return this.reverseAllocation(context, supplierId, paymentId, this.uuid(recoveryContext.allocationId, "allocationId"), command);
    if (operationType === "SUPPLIER_PAYMENT_CORRECTION") return this.correctPayment(context, supplierId, paymentId, command);
    if (operationType === "SUPPLIER_REFUND") return this.refundPayment(context, supplierId, paymentId, command);
    throw this.invalid("operationType");
  }

  async verifyRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const supplierId = this.uuid(input.resourceId, "resourceId");
    const operationType = String(input.operationType);
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    const key = this.idempotency((input.command as Record<string, unknown>).idempotencyKey);
    if (operationType === "SUPPLIER_PAYMENT") return this.verifyPaymentOutcome(context, supplierId, key);
    return this.verifyCommandOutcome(context, supplierId, operationType, key);
  }

  private invoiceCommand(context: AuthContext, supplierId: string, input: Record<string, unknown>) {
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const branchId = this.branch(context, input.branchId);
    const invoiceNumber = this.text(input.invoiceNumber, "invoiceNumber", 120);
    const invoiceDate = this.date(input.invoiceDate, "invoiceDate");
    const amount = this.positiveMoney(input.amount);
    const key = this.idempotency(input.idempotencyKey);
    return {
      supplierId: normalizedSupplierId,
      branchId,
      invoiceNumber,
      invoiceDate,
      amount,
      key,
      fingerprint: financialCommandFingerprint("SUPPLIER_INVOICE", {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId: normalizedSupplierId,
        branchId,
        invoiceNumber,
        invoiceDate,
        currency: "EGP",
        amount,
      }),
    };
  }

  private async paymentCommand(
    context: AuthContext,
    supplierId: string,
    input: Record<string, unknown>,
    operationAt: Date,
  ) {
    const normalizedSupplierId = this.uuid(supplierId, "supplierId");
    const branchId = this.branch(context, input.branchId);
    const amount = this.positiveMoney(input.amount);
    const method = this.one(input.method, METHODS, "method") as PaymentMethod;
    const paymentDate = this.date(input.paymentDate, "paymentDate");
    const timezone = await this.repository.clinicTimezone(context.clinic.id) ?? "Africa/Cairo";
    const businessDate = localDateAt(operationAt, timezone);
    if (paymentDate > businessDate) throw this.invalid("paymentDate");
    const key = this.idempotency(input.idempotencyKey);
    const externalReference = this.text(input.externalReference ?? input.reference, "externalReference", 180);
    const allocations = this.allocations(input.allocations);
    const duplicateRiskAcknowledged = input.duplicateRiskAcknowledged === true;
    const allocated = allocations.reduce((sum, allocation) => sum + moneyToCents(allocation.amount), 0n);
    if (allocated > moneyToCents(amount)) throw this.conflict("SUPPLIER_PAYMENT_ALLOCATION_EXCEEDS_PAYMENT");
    return {
      supplierId: normalizedSupplierId,
      branchId,
      amount,
      method,
      paymentDate,
      businessDate,
      key,
      externalReference,
      duplicateRiskAcknowledged,
      allocations,
      fingerprint: financialCommandFingerprint("SUPPLIER_PAYMENT", {
        clinicId: context.clinic.id,
        actorUserId: context.user.id,
        supplierId: normalizedSupplierId,
        branchId,
        currency: "EGP",
        amount,
        method,
        paymentDate,
        businessDate: paymentDate,
        externalReference,
        allocations,
      }),
    };
  }

  private allocations(value: unknown): AllocationInput[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 100) throw this.invalid("allocations");
    const rows = value.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw this.invalid("allocations");
      const row = entry as Record<string, unknown>;
      return { invoiceId: this.uuid(row.invoiceId, "invoiceId"), amount: this.positiveMoney(row.amount) };
    }).sort((left, right) => left.invoiceId.localeCompare(right.invoiceId));
    if (new Set(rows.map((row) => row.invoiceId)).size !== rows.length) throw this.invalid("allocations");
    return rows;
  }

  private async assertInvoiceCapacity(
    repository: KnexSupplierRepository,
    clinicId: string,
    invoices: Array<Record<string, any>>,
    allocations: AllocationInput[],
  ) {
    const currentTotals = await repository.invoiceAllocationTotals(clinicId, invoices.map((invoice) => invoice.id));
    const allocatedByInvoice = new Map(currentTotals.map((row) => [row.invoiceId, moneyToCents(row.total)]));
    for (const allocation of allocations) {
      const invoice = invoices.find((candidate) => candidate.id === allocation.invoiceId)!;
      const remaining = moneyToCents(invoice.amount) - (allocatedByInvoice.get(invoice.id) ?? 0n);
      if (moneyToCents(allocation.amount) > remaining)
        throw this.conflict("SUPPLIER_INVOICE_ALLOCATION_EXCEEDS_OUTSTANDING");
    }
  }

  private async assertSupplier(repository: KnexSupplierRepository, context: AuthContext, id: string, lock = true) {
    const supplier = lock
      ? await repository.lockSupplier(context.clinic.id, id)
      : await repository.find(context.clinic.id, id);
    if (!supplier) throw this.notFound("SUPPLIER_NOT_FOUND");
    return supplier;
  }

  private async assertLiveOwner(
    repository: KnexSupplierRepository,
    context: AuthContext,
    branchId: string,
    permission: string,
  ) {
    const authorized = await repository.hasLiveOwnerAuthorization(
      context.clinic.id,
      context.user.id,
      branchId,
      permission,
    );
    if (!authorized) throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }

  private async lockOpenCashDay(
    repository: KnexSupplierRepository,
    clinicId: string,
    branchId: string,
    businessDate: string,
  ) {
    const day = await repository.lockCashDay(clinicId, branchId, businessDate);
    if (!day) throw this.conflict("CASH_DAY_NOT_OPEN");
    if (day.status !== "OPEN") throw this.conflict("CASH_DAY_CLOSED");
    return day;
  }

  private async assertCashDrawerAdjustment(
    repository: KnexSupplierRepository,
    clinicId: string,
    branchId: string,
    businessDate: string,
    adjustment: bigint,
  ) {
    await this.lockOpenCashDay(repository, clinicId, branchId, businessDate);
    return this.assertLockedCashDrawerAdjustment(repository, clinicId, branchId, businessDate, adjustment);
  }

  private async assertLockedCashDrawerAdjustment(
    repository: KnexSupplierRepository,
    clinicId: string,
    branchId: string,
    businessDate: string,
    adjustment: bigint,
  ) {
    const timezone = await repository.clinicTimezone(clinicId) ?? "Africa/Cairo";
    const range = localDayUtcRange(businessDate, timezone);
    const current = await repository.cashDrawerExpectedCents({ clinicId, branchId, businessDate, ...range });
    const resulting = applyCashDrawerAdjustment(current, adjustment);
    if (resulting < 0n) throw this.conflict("CASH_DRAWER_INSUFFICIENT_FUNDS");
    if (resulting > MONEY_NUMERIC_12_2_MAX_CENTS) throw this.conflict("CASH_DRAWER_BALANCE_OUT_OF_RANGE");
    return resulting;
  }

  private async resolveIdempotent<T extends Record<string, any>>(
    repository: KnexSupplierRepository,
    clinicId: string,
    operationType: string,
    key: string,
    fingerprint: string,
    findResult: () => Promise<T | null | undefined>,
  ): Promise<T | null> {
    const [result, existingCommand] = await Promise.all([
      findResult(),
      repository.idempotencyCommand(clinicId, operationType, key),
    ]);
    if (result || existingCommand) {
      if (!result || !existingCommand) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
      this.assertFingerprint(existingCommand, fingerprint);
      return result;
    }
    const claim = await repository.claimIdempotencyCommand(clinicId, operationType, key, fingerprint);
    this.assertFingerprint(claim.row, fingerprint);
    if (claim.created) return null;
    const replay = await findResult();
    if (!replay) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
    return replay;
  }

  private assertFingerprint(command: Record<string, unknown> | undefined, fingerprint: string) {
    if (!command || Number(command.canonical_version) !== 1 || command.request_fingerprint !== fingerprint)
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
  }

  private assertReplayBinding(record: Record<string, any>, expected: Record<string, string>) {
    if (Object.entries(expected).some(([field, value]) => record[field] !== value))
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
  }

  private branch(context: AuthContext, value: unknown) {
    const id = this.uuid(value, "branchId");
    return this.authorizedBranch(context, id);
  }

  private authorizedBranch(context: AuthContext, id: unknown) {
    const branchId = this.uuid(id, "branchId");
    if (!context.branches.some((branch) => branch.id === branchId))
      throw new AppError("Branch access denied", 403, "AUTH_FORBIDDEN");
    return branchId;
  }

  private require(context: AuthContext, permission: string) {
    if (!context.permissions.includes(permission)) throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }

  private requireOwner(context: AuthContext, permission: string) {
    if (!context.roles.includes("OWNER") || !context.permissions.includes(permission))
      throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }

  private uuid(value: unknown, field: string) {
    if (typeof value !== "string" || !UUID.test(value)) throw this.invalid(field);
    return value.toLowerCase();
  }

  private text(value: unknown, field: string, max: number) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw this.invalid(field);
    return value.trim();
  }

  private optional(value: unknown, field: string, max: number) {
    return value === undefined || value === null || value === "" ? null : this.text(value, field, max);
  }

  private positiveMoney(value: unknown) {
    try {
      const normalized = normalizeMoneyWithin(value, MONEY_NUMERIC_14_2_MAX_CENTS);
      if (moneyToCents(normalized) <= 0n) throw new Error();
      return normalized;
    } catch {
      throw this.invalid("amount");
    }
  }

  private date(value: unknown, field: string) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T12:00:00Z`)))
      throw this.invalid(field);
    return value;
  }

  private idempotency(value: unknown) {
    if (typeof value !== "string" || value.trim().length < 8 || value.trim().length > 120) throw this.invalid("idempotencyKey");
    return value.trim();
  }

  private one<T extends readonly string[]>(value: unknown, choices: T, field: string) {
    if (typeof value !== "string" || !choices.includes(value)) throw this.invalid(field);
    return value as T[number];
  }

  private invalid(field: string) {
    return new AppError("Invalid supplier finance input", 400, "SUPPLIER_INVALID_INPUT", { field });
  }

  private conflict(code: string) {
    return new AppError("Supplier finance conflict", 409, code);
  }

  private notFound(code: string) {
    return new AppError("Supplier record was not found", 404, code);
  }

  private translateDatabaseError(error: unknown): never {
    if (error instanceof AppError) throw error;
    if (typeof error === "object" && error && "code" in error) {
      const code = (error as { code?: string }).code;
      const constraint = String((error as { constraint?: string }).constraint ?? "");
      if (code === "23505") {
        if (constraint.includes("supplier_payment_evidence_active_unique"))
          throw this.conflict("SUPPLIER_PAYMENT_EVIDENCE_REUSED");
        if (constraint.includes("idempotency")) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
        throw this.conflict("SUPPLIER_DUPLICATE");
      }
      if (code === "23503") throw this.notFound("SUPPLIER_FINANCE_SCOPE_NOT_FOUND");
      if (code === "23514") {
        if (constraint.includes("amount")) throw this.conflict("SUPPLIER_FINANCE_AMOUNT_CONFLICT");
        throw this.conflict("SUPPLIER_FINANCE_CONSTRAINT");
      }
    }
    throw error;
  }
}
