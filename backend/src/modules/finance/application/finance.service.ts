import { randomUUID } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import {
  localDateAt,
  localDayUtcRange,
} from "../../schedules/domain/clinic-time";
import {
  KnexFinanceRepository,
  money,
} from "../infrastructure/knex-finance.repository";
import {
  ADJUSTMENT_TYPES,
  PAYMENT_METHODS,
  type AdjustmentType,
  type AllocationInput,
  type CreditSourceInput,
  type PaymentMethod,
  type RefundAllocationInput,
} from "../finance.types";
import {
  centsToMoney,
  MONEY_NUMERIC_12_2_MAX_CENTS,
  moneyToCents,
  normalizeMoneyWithin,
} from "../../../shared/money";
import { calendarDate } from "../../../shared/time/calendar-date";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";
import { applyCashDrawerAdjustment } from "../../../shared/cash-drawer";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RecoverableOperation = "PAYMENT" | "PREPAYMENT" | "CREDIT_APPLICATION";

export class FinanceService {
  constructor(
    private readonly repository: KnexFinanceRepository,
    private readonly now = () => new Date(),
  ) {}

  async patientAccount(context: AuthContext, patientId: string) {
    this.requireAny(context, ["patient_accounts.view", "payments.view"]);
    const id = this.uuid(patientId, "patientId");
    await this.assertPatientBranchAccess(this.repository, context, id);
    const account = await this.repository.patientAccount(context.clinic.id, id, context.branches.map((branch) => branch.id));
    if (!account) throw this.notFound("PATIENT_NOT_FOUND");
    return account;
  }

  async collectionOverview(context: AuthContext) {
    this.requireAny(context, ['patient_accounts.view', 'payments.view'])
    const branchIds = context.branches.map((branch) => branch.id)
    const timezone = (await this.repository.clinicTimezone(context.clinic.id)) ?? 'Africa/Cairo'
    const today = localDateAt(this.now(), timezone)
    const [rows, requests] = await Promise.all([this.repository.collectionRows(context.clinic.id, branchIds), this.repository.collectionRequests(context.clinic.id, branchIds)])
    const items = rows.map((row: Record<string, any>) => {
      const dueDate = calendarDate(row.dueDate)
      return {
        ...row,
        dueDate,
        remaining: centsToMoney(moneyToCents(row.remaining)),
        dueState: row.dueType === 'ATTENDANCE' ? 'OUTSTANDING' : dueDate < today ? 'OVERDUE' : dueDate === today ? 'DUE_TODAY' : 'UPCOMING',
        nextAction: 'COLLECT_PAYMENT',
      }
    })
    return {
      businessDate: today,
      dueToday: items.filter((row) => row.dueState === 'DUE_TODAY'),
      overdue: items.filter((row) => row.dueState === 'OVERDUE'),
      outstanding: items.filter((row) => row.dueState === 'OUTSTANDING'),
      upcoming: items.filter((row) => row.dueState === 'UPCOMING'),
      pendingApproval: requests,
      exceptions: [],
    }
  }

  async recognizeFixedDateTerms(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "treatment_terms.recognize");
    if (!context.roles.includes("OWNER")) throw new AppError("Permission denied", 403, "AUTH_FORBIDDEN");
    const branchId = this.uuid(input.branchId, "branchId");
    if (!context.branches.some((branch) => branch.id === branchId)) throw new AppError("Branch access denied", 403, "BRANCH_FORBIDDEN");
    const timezone = (await this.repository.clinicTimezone(context.clinic.id)) ?? "Africa/Cairo";
    const today = localDateAt(this.now(), timezone);
    const recognized = await this.repository.transaction((repo) => repo.recognizeMatureTreatmentTerms(context.clinic.id, branchId, today, this.now(), context.user.id));
    return { branchId, businessDate: today, recognized };
  }

  async patientAccountEvents(
    context: AuthContext,
    patientId: string,
    input: Record<string, unknown>,
  ) {
    const account = await this.patientAccount(context, patientId);
    const page = input.page === undefined ? 1 : Number(input.page);
    const limit = input.limit === undefined ? 20 : Number(input.limit);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw this.invalid("pagination");
    const type = input.type === undefined ? null : this.text(input.type, 60);
    const method =
      input.method === undefined ? null : this.method(input.method);
    const search =
      input.search === undefined
        ? null
        : this.text(input.search, 180).toLocaleLowerCase("ar");
    const from = input.from === undefined ? null : this.date(input.from);
    const to = input.to === undefined ? null : this.date(input.to);
    const filtered = account.ledger
      .filter((event: Record<string, unknown>) => {
        const occurredDate = new Date(String(event.occurredAt))
          .toISOString()
          .slice(0, 10);
        return (
          (!type || event.type === type) &&
          (!method || event.method === method) &&
          (!from || occurredDate >= from) &&
          (!to || occurredDate <= to) &&
          (!search ||
            `${event.reference ?? ""} ${event.details ?? ""}`
              .toLocaleLowerCase("ar")
              .includes(search))
        );
      })
      .reverse();
    const total = filtered.length;
    return {
      items: filtered.slice((page - 1) * limit, page * limit),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async searchTransactions(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["reports.view", "payments.view"]);
    const search = this.text(input.search, 180);
    if (search.length < 2) throw this.invalid("search");
    const page = input.page === undefined ? 1 : Number(input.page),
      limit = input.limit === undefined ? 20 : Number(input.limit);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw this.invalid("pagination");
    const owner = context.roles.includes("OWNER");
    let branchIds = context.branches.map((branch) => branch.id);
    let range: { start: Date; end: Date } | undefined;
    if (!owner) {
      const timezone =
        (await this.repository.clinicTimezone(context.clinic.id)) ??
        "Africa/Cairo";
      range = localDayUtcRange(localDateAt(this.now(), timezone), timezone);
      if (input.branchId) branchIds = [this.branch(context, input.branchId)];
    } else if (input.branchId)
      branchIds = [this.branch(context, input.branchId)];
    return this.repository.searchTransactions(
      context.clinic.id,
      branchIds,
      search,
      page,
      limit,
      range,
    );
  }

  async postPayment(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "payments.create");
    const { patientId, branchId, amount, method, key, externalReference, visitId, requested, commandFingerprint } = this.paymentCommand(context, input);
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      await this.assertPatientBranchAccess(repo, context, patientId);
      if (requested.length) {
        const authorized = await repo.patientChargeIds(
          context.clinic.id,
          patientId,
          requested.map((allocation) => allocation.chargeId),
        );
        if (authorized.length !== new Set(requested.map((allocation) => allocation.chargeId)).size)
          throw this.invalid("allocations");
      }
      const replay = await this.resolveIdempotentCommand(
        repo,
        context.clinic.id,
        "PAYMENT",
        key,
        commandFingerprint,
        () => repo.paymentByKey(context.clinic.id, key),
      );
      if (replay) return replay;
      if (!(await repo.lockPatient(context.clinic.id, patientId)))
        throw this.notFound("PATIENT_NOT_FOUND");
      await this.assertWritable(repo, context.clinic.id, branchId, method, moneyToCents(amount), operationAt);
      if (
        moneyToCents(amount) >
        moneyToCents(await repo.patientBalance(context.clinic.id, patientId))
      )
        throw this.conflict("PAYMENT_EXCEEDS_AMOUNT_DUE");
      const charges = await repo.outstandingCharges(
        context.clinic.id,
        patientId,
        true,
      );
      const byId = new Map(charges.map((charge) => [charge.id, charge]));
      let allocations: Array<{ charge_id: string; amount: string }> = [];
      if (requested.length) {
        let total = 0n;
        allocations = requested.map((allocation) => {
          const charge = byId.get(allocation.chargeId);
          if (!charge) throw this.invalid("allocations");
          this.assertChargePayable(charge);
          const allocationAmount = this.positiveMoney(allocation.amount);
          if (moneyToCents(allocationAmount) > moneyToCents(charge.remaining))
            throw this.conflict("PAYMENT_ALLOCATION_EXCEEDS_CHARGE");
          total += moneyToCents(allocationAmount);
          return { charge_id: allocation.chargeId, amount: allocationAmount };
        });
        if (total !== moneyToCents(amount)) throw this.invalid("allocations");
      } else {
        let remaining = moneyToCents(amount);
        for (const charge of charges) {
          if (!charge.payableNow) continue;
          const available = moneyToCents(charge.remaining);
          if (available <= 0n || remaining <= 0n) continue;
          const applied = available < remaining ? available : remaining;
          allocations.push({
            charge_id: charge.id,
            amount: centsToMoney(applied),
          });
          remaining -= applied;
        }
        if (remaining > 0n) throw this.conflict("PAYMENT_EXCEEDS_AMOUNT_DUE");
      }
      const id = randomUUID();
      const reference = await repo.nextReference(context.clinic.id, "PAY");
      return repo.createPayment(
        {
          id,
          clinic_id: context.clinic.id,
          branch_id: branchId,
          patient_id: patientId,
          visit_id: visitId,
          amount,
          method,
          reference_number: reference,
          external_reference: externalReference,
          idempotency_key: key,
          created_by: context.user.id,
          occurred_at: operationAt,
        },
        allocations,
      );
    });
  }

  async receivePrepayment(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.require(context, "patient_credits.create");
    const { patientId, branchId, amount, method, key, externalReference, note, commandFingerprint } = this.prepaymentCommand(context, input);
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      await this.assertPatientBranchAccess(repo, context, patientId);
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "PREPAYMENT", key, commandFingerprint, () => repo.creditByKey(context.clinic.id, key));
      if (replay) return replay;
      if (!(await repo.lockPatient(context.clinic.id, patientId)))
        throw this.notFound("PATIENT_NOT_FOUND");
      await this.assertWritable(repo, context.clinic.id, branchId, method, moneyToCents(amount), operationAt);
      const timezone =
        (await repo.clinicTimezone(context.clinic.id)) ?? "Africa/Cairo";
      const reference = await repo.nextReference(context.clinic.id, "CRD");
      return repo.createCredit({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        patient_id: patientId,
        amount,
        method,
        reference_number: reference,
        idempotency_key: key,
        business_date: localDateAt(operationAt, timezone),
        external_reference: externalReference,
        administrative_note: note,
        status: "POSTED",
        created_by: context.user.id,
        occurred_at: operationAt,
      });
    });
  }

  async applyPrepayment(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "patient_credits.apply");
    const { patientId, branchId, amount, key, sources, chargesRequested, commandFingerprint } = this.creditApplicationCommand(context, input);
    const operationAt = this.now();
    if (!sources.length || !chargesRequested.length)
      throw this.invalid("allocations");
    return this.repository.transaction(async (repo) => {
      await this.assertPatientBranchAccess(repo, context, patientId);
      const authorizedCredits = await repo.patientCreditIds(context.clinic.id, patientId, sources.map((source) => source.creditId));
      if (authorizedCredits.length !== new Set(sources.map((source) => source.creditId)).size) throw this.invalid("sources");
      const authorizedCharges = await repo.patientChargeIds(context.clinic.id, patientId, chargesRequested.map((allocation) => allocation.chargeId));
      if (authorizedCharges.length !== new Set(chargesRequested.map((allocation) => allocation.chargeId)).size) throw this.invalid("allocations");
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "CREDIT_APPLICATION", key, commandFingerprint, () => repo.creditApplicationByKey(context.clinic.id, key));
      if (replay) return replay;
      if (!(await repo.lockPatient(context.clinic.id, patientId)))
        throw this.notFound("PATIENT_NOT_FOUND");
      await this.assertWritable(repo, context.clinic.id, branchId, "CARD", 0n, operationAt);
      const credits = await repo.creditBalances(
          context.clinic.id,
          patientId,
          true,
        ),
        creditById = new Map(credits.map((row) => [row.id, row]));
      const charges = await repo.outstandingCharges(
          context.clinic.id,
          patientId,
          true,
        ),
        chargeById = new Map(charges.map((row) => [row.id, row]));
      let sourceTotal = 0n;
      for (const source of sources) {
        const row = creditById.get(source.creditId);
        if (!row || row.branchId !== branchId)
          throw this.conflict("CREDIT_SOURCE_NOT_AVAILABLE");
        const value = moneyToCents(source.amount);
        if (value > moneyToCents(row.availableAmount))
          throw this.conflict("CREDIT_APPLICATION_EXCEEDS_AVAILABLE");
        sourceTotal += value;
      }
      let chargeTotal = 0n;
      for (const requested of chargesRequested) {
        const row = chargeById.get(requested.chargeId);
        if (!row) throw this.conflict("CREDIT_CHARGE_NOT_OUTSTANDING");
        this.assertChargePayable(row);
        const value = moneyToCents(requested.amount);
        if (value > moneyToCents(row.remaining))
          throw this.conflict("CREDIT_APPLICATION_EXCEEDS_CHARGE");
        chargeTotal += value;
      }
      if (
        sourceTotal !== moneyToCents(amount) ||
        chargeTotal !== moneyToCents(amount)
      )
        throw this.invalid("amount");
      const details: Array<{
        credit_id: string;
        charge_id: string;
        amount: string;
      }> = [];
      let sourceIndex = 0,
        sourceLeft = moneyToCents(sources[0].amount);
      for (const charge of chargesRequested) {
        let chargeLeft = moneyToCents(charge.amount);
        while (chargeLeft > 0n) {
          const used = sourceLeft < chargeLeft ? sourceLeft : chargeLeft;
          details.push({
            credit_id: sources[sourceIndex].creditId,
            charge_id: charge.chargeId,
            amount: centsToMoney(used),
          });
          sourceLeft -= used;
          chargeLeft -= used;
          if (sourceLeft === 0n && sourceIndex < sources.length - 1) {
            sourceIndex += 1;
            sourceLeft = moneyToCents(sources[sourceIndex].amount);
          }
        }
      }
      const timezone =
        (await repo.clinicTimezone(context.clinic.id)) ?? "Africa/Cairo";
      const reference = await repo.nextReference(context.clinic.id, "CAP");
      return repo.createCreditApplication(
        {
          clinic_id: context.clinic.id,
          branch_id: branchId,
          patient_id: patientId,
          amount,
          reference_number: reference,
          idempotency_key: key,
          business_date: localDateAt(operationAt, timezone),
          created_by: context.user.id,
          occurred_at: operationAt,
        },
        details,
      );
    });
  }

  async verifyCommandOutcome(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["patient_accounts.view", "payments.view"]);
    const operationType = this.oneOf(
      input.operationType,
      ["PAYMENT", "PREPAYMENT", "CREDIT_APPLICATION"] as const,
      "operationType",
    );
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command))
      throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const normalized = this.recoverableCommand(context, operationType, command);
    this.require(context, normalized.permission);

    await this.assertPatientBranchAccess(this.repository, context, normalized.patientId);
    const [storedCommand, result] = await Promise.all([
      this.repository.idempotencyCommand(context.clinic.id, operationType, normalized.key),
      this.recoverableResult(context.clinic.id, operationType, normalized.key),
    ]);
    if (!storedCommand && !result)
      return { status: "UNKNOWN" as const, operationType };
    if (!storedCommand || !result)
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
    this.assertCommandFingerprint(storedCommand, normalized.commandFingerprint);
    this.assertReplayBinding(result, {
      patient_id: normalized.patientId,
      branch_id: normalized.branchId,
    });
    const account = await this.repository.patientAccount(
      context.clinic.id,
      normalized.patientId,
      context.branches.map((branch) => branch.id),
    );
    if (!account) throw this.notFound("PATIENT_NOT_FOUND");
    return {
      status: "RECORDED" as const,
      operationType,
      result: {
        id: result.id,
        referenceNumber: result.reference_number,
        amount: money(result.amount),
      },
      account,
    };
  }

  async prepareRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const operationType = this.oneOf(
      input.operationType,
      ["PAYMENT", "PREPAYMENT", "CREDIT_APPLICATION"] as const,
      "operationType",
    );
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command))
      throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const normalized = this.recoverableCommand(context, operationType, command);
    this.require(context, normalized.permission);
    await this.assertPatientBranchAccess(this.repository, context, normalized.patientId);
    if (input.resourceType !== "PATIENT" || (input.resourceId !== undefined && input.resourceId !== normalized.patientId))
      throw this.invalid("resourceId");
    return {
      resourceType: "PATIENT" as const,
      resourceId: normalized.patientId,
      branchId: normalized.branchId,
      operationType,
      idempotencyKey: normalized.key,
      canonicalVersion: 1,
      commandFingerprint: normalized.commandFingerprint,
      context: {},
      summary: {
        amount: normalized.amount,
        ...("method" in normalized ? { method: normalized.method } : {}),
      },
    };
  }

  async executeRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const operationType = this.oneOf(
      input.operationType,
      ["PAYMENT", "PREPAYMENT", "CREDIT_APPLICATION"] as const,
      "operationType",
    );
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command))
      throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    if (operationType === "PAYMENT") return this.postPayment(context, command);
    if (operationType === "PREPAYMENT") return this.receivePrepayment(context, command);
    return this.applyPrepayment(context, command);
  }

  verifyRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    return this.verifyCommandOutcome(context, {
      operationType: input.operationType,
      command: input.command,
    });
  }

  async refundUnusedPrepayment(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "refunds.create");
    return this.postCreditRefund(context, input);
  }

  async postCreditRefund(context: AuthContext, input: Record<string, unknown>) {
    const patientId = this.uuid(input.patientId, "patientId"),
      branchId = this.branch(context, input.branchId),
      creditId = this.uuid(input.creditId, "creditId"),
      amount = this.positiveMoney(input.amount),
      method = this.method(input.method),
      reason = this.text(input.reason, 1000),
      key = this.idempotency(input.idempotencyKey),
      externalReference = this.optionalText(input.externalReference, 180);
    const operationAt = this.now();
    const commandFingerprint = financialCommandFingerprint("CREDIT_REFUND", {
      clinicId: context.clinic.id,
      patientId,
      branchId,
      creditId,
      currency: "EGP",
      amount,
      method,
      reason,
      externalReference,
    });
    return this.repository.transaction(async (repo) => {
      await this.assertPatientBranchAccess(repo, context, patientId);
      const authorizedCredit = await repo.creditById(context.clinic.id, creditId);
      if (!authorizedCredit || authorizedCredit.patient_id !== patientId || authorizedCredit.branch_id !== branchId) throw this.conflict("CREDIT_SOURCE_NOT_AVAILABLE");
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "CREDIT_REFUND", key, commandFingerprint, () => repo.creditRefundByKey(context.clinic.id, key));
      if (replay) return replay;
      if (!(await repo.lockPatient(context.clinic.id, patientId)))
        throw this.notFound("PATIENT_NOT_FOUND");
      await this.assertWritable(repo, context.clinic.id, branchId, method, -moneyToCents(amount), operationAt);
      const source = (
        await repo.creditBalances(context.clinic.id, patientId, true)
      ).find((row) => row.id === creditId);
      if (!source || source.branchId !== branchId)
        throw this.conflict("CREDIT_SOURCE_NOT_AVAILABLE");
      if (source.method !== method)
        throw this.conflict("REFUND_METHOD_NOT_ALLOWED");
      if (moneyToCents(amount) > moneyToCents(source.availableAmount))
        throw this.conflict("CREDIT_REFUND_EXCEEDS_AVAILABLE");
      const timezone =
        (await repo.clinicTimezone(context.clinic.id)) ?? "Africa/Cairo";
      const reference = await repo.nextReference(context.clinic.id, "CRF");
      return repo.createCreditRefund({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        patient_id: patientId,
        credit_id: creditId,
        amount,
        method,
        reason,
        external_reference: externalReference,
        reference_number: reference,
        idempotency_key: key,
        business_date: localDateAt(operationAt, timezone),
        created_by: context.user.id,
        occurred_at: operationAt,
      });
    });
  }

  async reversePayment(
    context: AuthContext,
    paymentId: string,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "payments.reverse");
    const id = this.uuid(paymentId, "paymentId");
    const reason = this.text(input.reason, 1000);
    const key = this.idempotency(input.idempotencyKey);
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const payment = await repo.lockPayment(context.clinic.id, id);
      if (!payment) throw this.notFound("PAYMENT_NOT_FOUND");
      this.assertBranch(context, payment.branch_id);
      await this.assertPatientBranchAccess(repo, context, payment.patient_id);
      const commandFingerprint = financialCommandFingerprint("PAYMENT_REVERSAL", {
        clinicId: context.clinic.id,
        paymentId: id,
        patientId: payment.patient_id,
        branchId: payment.branch_id,
        reason,
      });
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "PAYMENT_REVERSAL", key, commandFingerprint, () => repo.paymentReversalByKey(context.clinic.id, key));
      if (replay) return replay;
      if (payment.status !== "POSTED")
        throw this.conflict("PAYMENT_ALREADY_REVERSED");
      const refunded = (
        await repo.paymentAllocations(context.clinic.id, id)
      ).reduce((sum, row) => sum + moneyToCents(row.refunded), 0n);
      if (refunded > 0n)
        throw this.conflict("PAYMENT_WITH_REFUND_CANNOT_REVERSE");
      await this.assertWritable(
        repo,
        context.clinic.id,
        payment.branch_id,
        payment.method,
        -moneyToCents(payment.amount),
        operationAt,
      );
      const reversalId = randomUUID();
      const reference = await repo.nextReference(context.clinic.id, "REV");
      return repo.reversePayment({
        id: reversalId,
        clinic_id: context.clinic.id,
        payment_id: id,
        reason,
        reference_number: reference,
        idempotency_key: key,
        reversed_by: context.user.id,
        reversed_at: operationAt,
      });
    });
  }

  async correctPaymentExternalReference(
    context: AuthContext,
    paymentId: string,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "payments.external_reference.correct");
    const id = this.uuid(paymentId, "paymentId");
    const newExternalReference = this.text(input.newExternalReference, 180);
    const reason = this.text(input.reason, 1000);
    const key = this.idempotency(input.idempotencyKey);
    return this.repository.transaction(async (repo) => {
      const payment = await repo.lockPayment(context.clinic.id, id);
      if (!payment) throw this.notFound("PAYMENT_NOT_FOUND");
      this.assertBranch(context, payment.branch_id);
      await this.assertPatientBranchAccess(repo, context, payment.patient_id);
      const commandFingerprint = financialCommandFingerprint("EXTERNAL_REFERENCE_CORRECTION", {
        clinicId: context.clinic.id,
        paymentId: id,
        patientId: payment.patient_id,
        branchId: payment.branch_id,
        newExternalReference,
        reason,
      });
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "EXTERNAL_REFERENCE_CORRECTION", key, commandFingerprint, () => repo.externalReferenceCorrectionByKey(context.clinic.id, key));
      if (replay) return replay;
      if ((payment.external_reference ?? null) === newExternalReference)
        throw this.invalid("newExternalReference");
      return repo.correctPaymentExternalReference({
        clinic_id: context.clinic.id,
        payment_id: id,
        old_external_reference: payment.external_reference ?? null,
        new_external_reference: newExternalReference,
        reason,
        corrected_by: context.user.id,
        corrected_at: this.now(),
        idempotency_key: key,
      });
    });
  }

  async createAdjustment(context: AuthContext, input: Record<string, unknown>) {
    this.requireOwner(context, "financial_adjustments.create");
    const patientId = this.uuid(input.patientId, "patientId");
    const chargeId = this.uuid(input.chargeId, "chargeId");
    const type = this.oneOf(input.type, ADJUSTMENT_TYPES, "type");
    const reason = this.text(input.reason, 1000);
    const key = this.idempotency(input.idempotencyKey);
    const requestedAmount = type === "CHARGE_CORRECTION" ? null : this.positiveMoney(input.amount);
    const requestedEffectiveAmount = type === "CHARGE_CORRECTION" ? this.nonNegativeMoney(input.newEffectiveAmount) : null;
    const commandFingerprint = financialCommandFingerprint("ADJUSTMENT", {
      clinicId: context.clinic.id,
      patientId,
      chargeId,
      type,
      currency: "EGP",
      amount: requestedAmount,
      newEffectiveAmount: requestedEffectiveAmount,
      reason,
    });
    return this.repository.transaction(async (repo) => {
      await this.assertPatientBranchAccess(repo, context, patientId);
      if ((await repo.patientChargeIds(context.clinic.id, patientId, [chargeId])).length !== 1) throw this.notFound("CHARGE_NOT_FOUND");
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "ADJUSTMENT", key, commandFingerprint, () => repo.adjustmentByKey(context.clinic.id, key));
      if (replay) return replay;
      if (!(await repo.lockPatient(context.clinic.id, patientId)))
        throw this.notFound("PATIENT_NOT_FOUND");
      const charges = await repo.outstandingCharges(
        context.clinic.id,
        patientId,
        true,
      );
      const charge = charges.find((row) => row.id === chargeId);
      if (!charge) throw this.notFound("CHARGE_NOT_FOUND");
      let effect: string;
      let original: string | null = null;
      let resulting: string | null = null;
      original = money(charge.effectiveAmount);
      if (type === "CHARGE_CORRECTION") {
        resulting = requestedEffectiveAmount!;
        if (moneyToCents(resulting) < moneyToCents(money(charge.paid)))
          throw this.conflict("ADJUSTMENT_BELOW_ALLOCATED_AMOUNT");
        effect = centsToMoney(moneyToCents(resulting) - moneyToCents(original));
        if (effect === "0.00") throw this.invalid("newEffectiveAmount");
      } else {
        const amount = requestedAmount!;
        if (moneyToCents(amount) > moneyToCents(charge.remaining))
          throw this.conflict("ADJUSTMENT_EXCEEDS_CHARGE_REMAINING");
        effect = centsToMoney(-moneyToCents(amount));
        resulting = centsToMoney(moneyToCents(original) + moneyToCents(effect));
      }
      const reference = await repo.nextReference(context.clinic.id, "ADJ");
      return repo.createAdjustment({
        clinic_id: context.clinic.id,
        patient_id: patientId,
        charge_id: chargeId,
        adjustment_type: type,
        before_effective_amount: original,
        delta_amount: effect,
        after_effective_amount: resulting,
        reason,
        reference_number: reference,
        idempotency_key: key,
        created_by: context.user.id,
        created_at: this.now(),
      });
    });
  }

  async createRefund(context: AuthContext, input: Record<string, unknown>) {
    this.requireOwner(context, "refunds.create");
    const paymentId = this.uuid(input.paymentId, "paymentId");
    const amount = this.positiveMoney(input.amount);
    const method = this.method(input.method);
    const reason = this.text(input.reason, 1000);
    const key = this.idempotency(input.idempotencyKey);
    const requested = this.refundAllocations(input.allocations).map((allocation) => ({ paymentAllocationId: allocation.paymentAllocationId, amount: this.positiveMoney(allocation.amount) }));
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const payment = await repo.lockPayment(context.clinic.id, paymentId);
      if (!payment || payment.status !== "POSTED")
        throw this.notFound("PAYMENT_NOT_REFUNDABLE");
      this.assertBranch(context, payment.branch_id);
      await this.assertPatientBranchAccess(repo, context, payment.patient_id);
      const sourceAllocations = await repo.paymentAllocations(context.clinic.id, paymentId);
      const sourceAllocationIds = new Set(sourceAllocations.map((allocation) => allocation.id));
      if (requested.some((allocation) => !sourceAllocationIds.has(allocation.paymentAllocationId))) throw this.invalid("allocations");
      const commandFingerprint = financialCommandFingerprint("REFUND", {
        clinicId: context.clinic.id,
        paymentId,
        patientId: payment.patient_id,
        branchId: payment.branch_id,
        currency: "EGP",
        amount,
        method,
        reason,
        allocationMode: requested.length ? "EXPLICIT" : "AUTO",
        allocations: requested,
      });
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "REFUND", key, commandFingerprint, () => repo.refundByKey(context.clinic.id, key));
      if (replay) return replay;
      await repo.lockPatient(context.clinic.id, payment.patient_id);
      await this.assertWritable(
        repo,
        context.clinic.id,
        payment.branch_id,
        method,
        -moneyToCents(amount),
        operationAt,
      );
      const source = sourceAllocations;
      const available = new Map(
        source.map((row) => [
          row.id,
          {
            ...row,
            available: centsToMoney(
              moneyToCents(row.amount) - moneyToCents(row.refunded),
            ),
          },
        ]),
      );
      let allocations: Array<{
        payment_allocation_id: string;
        amount: string;
      }> = [];
      if (requested.length) {
        let total = 0n;
        allocations = requested.map((item) => {
          const allocation = available.get(item.paymentAllocationId);
          const value = this.positiveMoney(item.amount);
          if (
            !allocation ||
            moneyToCents(value) > moneyToCents(allocation.available)
          )
            throw this.conflict("REFUND_EXCEEDS_REFUNDABLE_AMOUNT");
          total += moneyToCents(value);
          return { payment_allocation_id: allocation.id, amount: value };
        });
        if (total !== moneyToCents(amount)) throw this.invalid("allocations");
      } else {
        if (source.length !== 1) throw this.invalid("allocations");
        const only = available.get(source[0].id)!;
        if (moneyToCents(amount) > moneyToCents(only.available))
          throw this.conflict("REFUND_EXCEEDS_REFUNDABLE_AMOUNT");
        allocations = [{ payment_allocation_id: only.id, amount }];
      }
      const id = randomUUID();
      const reference = await repo.nextReference(context.clinic.id, "RFD");
      return repo.createRefund(
        {
          id,
          clinic_id: context.clinic.id,
          branch_id: payment.branch_id,
          patient_id: payment.patient_id,
          payment_id: paymentId,
          amount,
          method,
          reason,
          reference_number: reference,
          idempotency_key: key,
          status: "POSTED",
          created_by: context.user.id,
          occurred_at: operationAt,
        },
        allocations,
      );
    });
  }

  async listFinanceRequests(context: AuthContext, input: unknown = {}) {
    this.requireAny(context, [
      "finance_requests.view",
      "finance_requests.review",
      "finance_requests.execute",
    ]);
    const query = typeof input === "string" ? { status: input } : (input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {});
    const value =
      query.status === undefined
        ? undefined
        : this.oneOf(
            query.status,
            [
              "PENDING",
              "APPROVED",
              "READY_TO_EXECUTE",
              "EXECUTED",
              "REJECTED",
              "CANCELLED",
            ] as const,
            "status",
          );
    const patientId = query.patientId === undefined ? undefined : this.uuid(query.patientId, "patientId");
    const rows = await this.repository.listFinanceRequests(
      context.clinic.id,
      context.branches.map((branch) => branch.id),
      value,
      patientId,
    );
    const branchIds = context.branches.map((branch) => branch.id);
    const access = new Map<string, boolean>();
    for (const id of new Set(rows.map((row: Record<string, unknown>) => row.patient_id).filter((id): id is string => typeof id === "string"))) {
      access.set(id, await this.repository.patientHasBranchRelationship(context.clinic.id, id, branchIds));
    }
    return rows.filter((row: Record<string, unknown>) => typeof row.patient_id !== "string" || access.get(row.patient_id) === true);
  }

  async createFinanceRequest(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.require(context, "finance_requests.create");
    const branchId = this.branch(context, input.branchId),
      type = this.oneOf(
        input.type ?? "CLOSED_DAY_EXPENSE",
        [
          "CLOSED_DAY_EXPENSE",
          "PAYMENT_REFUND",
          "CREDIT_REFUND",
          "DISCOUNT",
          "WRITE_OFF",
          "CHARGE_CORRECTION",
          "PAYMENT_REVERSAL",
        ] as const,
        "type",
      ),
      key = this.idempotency(input.idempotencyKey),
      reason = this.text(input.reason ?? input.note ?? input.description, 1000),
      requestedPatientId = type === "CLOSED_DAY_EXPENSE" ? null : this.uuid(input.patientId, "patientId"),
      requestedCategoryId = type === "CLOSED_DAY_EXPENSE" ? this.uuid(input.categoryId, "categoryId") : null,
      requestedSourceCreditId = type === "CREDIT_REFUND" ? this.uuid(input.creditId, "creditId") : null,
      requestedSourcePaymentId = type === "PAYMENT_REFUND" || type === "PAYMENT_REVERSAL" ? this.uuid(input.paymentId, "paymentId") : null,
      requestedChargeId = type === "DISCOUNT" || type === "WRITE_OFF" || type === "CHARGE_CORRECTION" ? this.uuid(input.chargeId, "chargeId") : null;
    const requestAmount = type === "PAYMENT_REVERSAL" || type === "CHARGE_CORRECTION" ? null : this.positiveMoney(input.amount);
    const requestMethod = ["CLOSED_DAY_EXPENSE", "PAYMENT_REFUND", "CREDIT_REFUND"].includes(type) ? this.method(input.method) : null;
    const requestBusinessDate = type === "CLOSED_DAY_EXPENSE" ? this.date(input.businessDate) : null;
    const requestPaidTo = type === "CLOSED_DAY_EXPENSE" ? this.optionalText(input.paidTo, 160) : null;
    const requestDescription = type === "CLOSED_DAY_EXPENSE" ? this.optionalText(input.description, 240) : null;
    const requestExternalReference = type === "CREDIT_REFUND" ? this.optionalText(input.externalReference, 180) : null;
    const requestNewEffectiveAmount = type === "CHARGE_CORRECTION" ? this.nonNegativeMoney(input.newEffectiveAmount) : null;
    const requestAllocations = type === "PAYMENT_REFUND" ? this.refundAllocations(input.allocations).map((allocation) => ({ paymentAllocationId: allocation.paymentAllocationId, amount: this.positiveMoney(allocation.amount) })) : [];
    const requestCorrectObligation = type === "PAYMENT_REFUND" ? input.correctObligation === true : false;
    if (type === "PAYMENT_REFUND" && input.correctObligation !== undefined && typeof input.correctObligation !== "boolean") throw this.invalid("correctObligation");
    const commandFingerprint = financialCommandFingerprint("FINANCE_REQUEST", {
      clinicId: context.clinic.id,
      branchId,
      type,
      patientId: requestedPatientId,
      categoryId: requestedCategoryId,
      sourceCreditId: requestedSourceCreditId,
      sourcePaymentId: requestedSourcePaymentId,
      chargeId: requestedChargeId,
      currency: "EGP",
      amount: requestAmount,
      method: requestMethod,
      reason,
      businessDate: requestBusinessDate,
      paidTo: requestPaidTo,
      description: requestDescription,
      externalReference: requestExternalReference,
      newEffectiveAmount: requestNewEffectiveAmount,
      allocations: requestAllocations,
      correctObligation: requestCorrectObligation,
    });
    return this.repository.transaction(async (repo) => {
      if (requestedPatientId) await this.assertPatientBranchAccess(repo, context, requestedPatientId);
      if (requestedCategoryId && !(await repo.expenseCategory(context.clinic.id, requestedCategoryId))) throw this.notFound("EXPENSE_CATEGORY_NOT_FOUND");
      if (requestedChargeId && requestedPatientId && (await repo.patientChargeIds(context.clinic.id, requestedPatientId, [requestedChargeId])).length !== 1) throw this.notFound("CHARGE_NOT_FOUND");
      if (requestedSourceCreditId) {
        const credit = await repo.creditById(context.clinic.id, requestedSourceCreditId);
        if (!credit || credit.patient_id !== requestedPatientId || credit.branch_id !== branchId) throw this.conflict("CREDIT_SOURCE_NOT_AVAILABLE");
      }
      if (requestedSourcePaymentId) {
        const payment = await repo.lockPayment(context.clinic.id, requestedSourcePaymentId);
        if (!payment || payment.patient_id !== requestedPatientId || payment.branch_id !== branchId) throw this.notFound("PAYMENT_NOT_FOUND");
        if (requestAllocations.length) {
          const allocationIds = new Set((await repo.paymentAllocations(context.clinic.id, requestedSourcePaymentId)).map((allocation) => allocation.id));
          if (requestAllocations.some((allocation) => !allocationIds.has(allocation.paymentAllocationId))) throw this.invalid("allocations");
        }
      }
      const replay = await this.resolveIdempotentCommand(repo, context.clinic.id, "FINANCE_REQUEST", key, commandFingerprint, () => repo.financeRequestByKey(context.clinic.id, key));
      if (replay) return replay;
      let patientId: string | null = requestedPatientId,
        sourcePaymentId: string | null = requestedSourcePaymentId,
        sourceCreditId: string | null = requestedSourceCreditId,
        chargeId: string | null = requestedChargeId,
        categoryId: string | null = requestedCategoryId,
        adjustmentType: string | null = null,
        newEffectiveAmount: string | null = null,
        method: PaymentMethod | null = null,
        amount: string,
        businessDate: string,
        paidTo: string | null = null,
        description: string | null = null,
        payload: Record<string, unknown> = {};
      const timezone =
        (await repo.clinicTimezone(context.clinic.id)) ?? "Africa/Cairo";
      businessDate = localDateAt(this.now(), timezone);
      if (type === "CLOSED_DAY_EXPENSE") {
        if (!categoryId) throw this.invalid("categoryId");
        amount = requestAmount!;
        method = requestMethod;
        businessDate = requestBusinessDate!;
        paidTo = requestPaidTo;
        description = requestDescription;
        const day = await repo.lockCashDay(
          context.clinic.id,
          branchId,
          businessDate,
        );
        if (!day || day.status !== "CLOSED")
          throw this.conflict("FINANCE_REQUEST_REQUIRES_CLOSED_DAY");
      } else {
        if (!patientId) throw this.invalid("patientId");
        if (!(await repo.lockPatient(context.clinic.id, patientId)))
          throw this.notFound("PATIENT_NOT_FOUND");
        if (type === "CREDIT_REFUND") {
          if (!sourceCreditId) throw this.invalid("creditId");
          amount = requestAmount!;
          method = requestMethod;
          const source = (
            await repo.creditBalances(context.clinic.id, patientId, true)
          ).find((row) => row.id === sourceCreditId);
          if (
            !source ||
            source.branchId !== branchId ||
            moneyToCents(amount) > moneyToCents(source.availableAmount)
          )
            throw this.conflict("CREDIT_REFUND_EXCEEDS_AVAILABLE");
          if (source.method !== method)
            throw this.conflict("REFUND_METHOD_NOT_ALLOWED");
          payload = {
            externalReference: requestExternalReference,
          };
        } else if (type === "PAYMENT_REFUND") {
          if (!sourcePaymentId) throw this.invalid("paymentId");
          amount = requestAmount!;
          method = requestMethod;
          const payment = await repo.lockPayment(
            context.clinic.id,
            sourcePaymentId,
          );
          if (
            !payment ||
            payment.patient_id !== patientId ||
            payment.branch_id !== branchId ||
            payment.status !== "POSTED"
          )
            throw this.notFound("PAYMENT_NOT_REFUNDABLE");
          const allocations = requestAllocations,
            available = new Map(
              (
                await repo.paymentAllocations(
                  context.clinic.id,
                  sourcePaymentId,
                )
              ).map((row) => [row.id, row]),
            );
          let total = 0n;
          for (const item of allocations) {
            const row = available.get(item.paymentAllocationId),
              value = moneyToCents(item.amount);
            if (
              !row ||
              value > moneyToCents(row.amount) - moneyToCents(row.refunded)
            )
              throw this.conflict("REFUND_EXCEEDS_REFUNDABLE_AMOUNT");
            total += value;
          }
          if (total !== moneyToCents(amount)) throw this.invalid("allocations");
          const correctObligation = requestCorrectObligation;
          if (correctObligation) {
            const chargeIds = [...new Set(allocations.map((item) => available.get(item.paymentAllocationId)?.chargeId).filter(Boolean))] as string[];
            if (chargeIds.length !== 1) throw this.conflict("REFUND_CORRECTION_SOURCE_REQUIRED");
            const charge = (await repo.outstandingCharges(context.clinic.id, patientId, true)).find((row) => row.id === chargeIds[0]);
            const candidate = await repo.initialExamCorrectionCandidate(context.clinic.id, chargeIds[0]);
            if (!charge || !candidate || moneyToCents(amount) !== moneyToCents(charge.paid)) throw this.conflict("REFUND_CORRECTION_NOT_ALLOWED");
            chargeId = chargeIds[0]; newEffectiveAmount = "0.00";
          }
          payload = { allocations, correctObligation };
        } else if (type === "PAYMENT_REVERSAL") {
          if (!sourcePaymentId) throw this.invalid("paymentId");
          const payment = await repo.lockPayment(
            context.clinic.id,
            sourcePaymentId,
          );
          if (
            !payment ||
            payment.patient_id !== patientId ||
            payment.branch_id !== branchId ||
            payment.status !== "POSTED"
          )
            throw this.notFound("PAYMENT_NOT_FOUND");
          amount = money(payment.amount);
          method = payment.method;
        } else {
          if (!chargeId) throw this.invalid("chargeId");
          const charge = (
            await repo.outstandingCharges(context.clinic.id, patientId, true)
          ).find((row) => row.id === chargeId);
          if (!charge) throw this.notFound("CHARGE_NOT_FOUND");
          adjustmentType = type;
          if (type === "CHARGE_CORRECTION") {
            newEffectiveAmount = requestNewEffectiveAmount;
            if (
              moneyToCents(newEffectiveAmount) < moneyToCents(charge.paid) ||
              newEffectiveAmount === money(charge.effectiveAmount)
            )
              throw this.conflict("INVALID_CHARGE_CORRECTION");
            amount = centsToMoney(
              moneyToCents(newEffectiveAmount) >
                moneyToCents(charge.effectiveAmount)
                ? moneyToCents(newEffectiveAmount) -
                    moneyToCents(charge.effectiveAmount)
                : moneyToCents(charge.effectiveAmount) -
                    moneyToCents(newEffectiveAmount),
            );
          } else {
            amount = requestAmount!;
            if (moneyToCents(amount) > moneyToCents(charge.remaining))
              throw this.conflict("ADJUSTMENT_EXCEEDS_CHARGE_REMAINING");
          }
        }
      }
      return repo.createFinanceRequest({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        requested_by: context.user.id,
        request_type: type,
        patient_id: patientId,
        source_payment_id: sourcePaymentId,
        source_credit_id: sourceCreditId,
        charge_id: chargeId,
        adjustment_type: adjustmentType,
        new_effective_amount: newEffectiveAmount,
        amount,
        category_id: categoryId,
        payment_method: method,
        paid_to: paidTo,
        description,
        note: reason,
        requested_business_date: businessDate,
        status: "PENDING",
        idempotency_key: key,
        request_payload: JSON.stringify(payload),
      });
    });
  }

  async rejectFinanceRequest(
    context: AuthContext,
    idValue: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "finance_requests.review");
    const id = this.uuid(idValue, "requestId"),
      reason = this.text(input.reason, 1000);
    return this.repository.transaction(async (repo) => {
      const request = await repo.lockFinanceRequest(context.clinic.id, id);
      if (!request) throw this.notFound("FINANCE_REQUEST_NOT_FOUND");
      this.assertBranch(context, request.branch_id);
      if (request.patient_id) await this.assertPatientBranchAccess(repo, context, request.patient_id);
      if (request.status === "REJECTED") return request;
      if (request.status !== "PENDING")
        throw this.conflict("FINANCE_REQUEST_NOT_REVIEWABLE");
      return repo.updateFinanceRequest(
        context.clinic.id,
        id,
        {
          status: "REJECTED",
          reviewed_by: context.user.id,
          reviewed_at: this.now(),
          reviewer_note: reason,
        },
        context.user.id,
        "FINANCE_REQUEST_REJECTED",
      );
    });
  }

  async approveFinanceRequest(
    context: AuthContext,
    idValue: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "finance_requests.review");
    const id = this.uuid(idValue, "requestId"),
      note = this.optionalText(input.reviewerNote, 1000);
    return this.repository.transaction(async (repo) => {
      const request = await repo.lockFinanceRequest(context.clinic.id, id);
      if (!request) throw this.notFound("FINANCE_REQUEST_NOT_FOUND");
      this.assertBranch(context, request.branch_id);
      if (request.patient_id) await this.assertPatientBranchAccess(repo, context, request.patient_id);
      if (request.status === "APPROVED") return request;
      if (request.status !== "PENDING")
        throw this.conflict("FINANCE_REQUEST_NOT_REVIEWABLE");
      if (request.requested_by === context.user.id)
        throw this.conflict("FINANCE_REQUEST_SELF_APPROVAL_FORBIDDEN");
      return repo.updateFinanceRequest(
        context.clinic.id,
        id,
        {
          status: "APPROVED",
          reviewed_by: context.user.id,
          reviewed_at: this.now(),
          reviewer_note: note,
          approved_by: context.user.id,
          approved_at: this.now(),
          approved_version: request.request_version,
        },
        context.user.id,
        "FINANCE_REQUEST_APPROVED",
      );
    });
  }

  async executeFinanceRequest(
    context: AuthContext,
    idValue: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "finance_requests.execute");
    const id = this.uuid(idValue, "requestId"),
      version = Number(input.version);
    if (!Number.isInteger(version) || version < 1)
      throw this.invalid("version");
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const request = await repo.lockFinanceRequest(context.clinic.id, id);
      if (!request) throw this.notFound("FINANCE_REQUEST_NOT_FOUND");
      this.assertBranch(context, request.branch_id);
      if (request.patient_id) await this.assertPatientBranchAccess(repo, context, request.patient_id);
      if (request.status === "EXECUTED") return request;
      if (
        !["APPROVED", "READY_TO_EXECUTE"].includes(request.status) ||
        request.request_version !== version ||
        request.approved_version !== version
      )
        throw this.conflict("FINANCE_REQUEST_NOT_EXECUTABLE");
      const resultKey = `finance-request:${id}:v${version}`,
        payload =
          typeof request.request_payload === "string"
            ? JSON.parse(request.request_payload)
            : (request.request_payload ?? {});
      const executionFingerprint = financialCommandFingerprint(
        "FINANCE_REQUEST_EXECUTION",
        {
          requestId: request.id,
          requestVersion: request.request_version,
          approvedVersion: request.approved_version,
          requestType: request.request_type,
          branchId: request.branch_id,
          patientId: request.patient_id,
          chargeId: request.charge_id,
          sourcePaymentId: request.source_payment_id,
          sourceCreditId: request.source_credit_id,
          categoryId: request.category_id,
          amount: request.amount === null ? null : money(request.amount),
          paymentMethod: request.payment_method,
          adjustmentType: request.adjustment_type,
          newEffectiveAmount:
            request.new_effective_amount === null
              ? null
              : money(request.new_effective_amount),
          paidTo: request.paid_to,
          description: request.description,
          note: request.note,
          payload,
        },
      );
      await this.resolveIdempotentCommand(
        repo,
        context.clinic.id,
        this.financeRequestExecutionOperation(request.request_type),
        resultKey,
        executionFingerprint,
        () =>
          this.financeRequestExecutionResult(
            repo,
            context.clinic.id,
            request.request_type,
            resultKey,
          ),
      );
      let entityType = "",
        entityId = "";
      if (request.request_type === "CLOSED_DAY_EXPENSE") {
        await this.assertWritable(
          repo,
          context.clinic.id,
          request.branch_id,
          request.payment_method,
          request.payment_method === "CASH" ? -moneyToCents(request.amount) : 0n,
          operationAt,
        );
        if (
          !(await repo.expenseCategory(context.clinic.id, request.category_id))
        )
          throw this.notFound("EXPENSE_CATEGORY_NOT_FOUND");
        const existing = await repo.expenseByKey(context.clinic.id, resultKey);
        const reference = existing
          ? null
          : await repo.nextReference(context.clinic.id, "EXP");
        const expense =
          existing ??
          (await repo.createExpense({
            clinic_id: context.clinic.id,
            branch_id: request.branch_id,
            category_id: request.category_id,
            amount: money(request.amount),
            method: request.payment_method,
            paid_to: request.paid_to,
            description: request.description,
            note: request.note,
            reference_number: reference,
            idempotency_key: resultKey,
            created_by: context.user.id,
            occurred_at: operationAt,
          }));
        entityType = "EXPENSE";
        entityId = expense.id;
      } else if (request.request_type === "CREDIT_REFUND") {
        const existing = await repo.creditRefundByKey(
          context.clinic.id,
          resultKey,
        );
        if (existing) {
          entityType = "PATIENT_CREDIT_REFUND";
          entityId = existing.id;
        } else {
          if (!(await repo.lockPatient(context.clinic.id, request.patient_id)))
            throw this.notFound("PATIENT_NOT_FOUND");
          await this.assertWritable(
            repo,
            context.clinic.id,
            request.branch_id,
            request.payment_method,
            request.payment_method === "CASH" ? -moneyToCents(request.amount) : 0n,
            operationAt,
          );
          const source = (
            await repo.creditBalances(
              context.clinic.id,
              request.patient_id,
              true,
            )
          ).find((row) => row.id === request.source_credit_id);
          if (
            !source ||
            source.branchId !== request.branch_id ||
            moneyToCents(request.amount) > moneyToCents(source.availableAmount)
          )
            throw this.conflict("FINANCE_REQUEST_STALE");
          if (source.method !== request.payment_method)
            throw this.conflict("REFUND_METHOD_NOT_ALLOWED");
          const reference = await repo.nextReference(context.clinic.id, "CRF"),
            refund = await repo.createCreditRefund({
              clinic_id: context.clinic.id,
              branch_id: request.branch_id,
              patient_id: request.patient_id,
              credit_id: request.source_credit_id,
              amount: money(request.amount),
              method: request.payment_method,
              reason: request.note,
              external_reference: payload.externalReference ?? null,
              reference_number: reference,
              idempotency_key: resultKey,
              business_date: localDateAt(
                operationAt,
                (await repo.clinicTimezone(context.clinic.id)) ??
                  "Africa/Cairo",
              ),
              created_by: context.user.id,
              occurred_at: operationAt,
            });
          entityType = "PATIENT_CREDIT_REFUND";
          entityId = refund.id;
        }
      } else if (request.request_type === "PAYMENT_REFUND") {
        const existing = await repo.refundByKey(context.clinic.id, resultKey);
        if (existing) {
          entityType = "REFUND";
          entityId = existing.id;
        } else {
          const payment = await repo.lockPayment(
            context.clinic.id,
            request.source_payment_id,
          );
          if (
            !payment ||
            payment.patient_id !== request.patient_id ||
            payment.status !== "POSTED"
          )
            throw this.conflict("FINANCE_REQUEST_STALE");
          await repo.lockPatient(context.clinic.id, request.patient_id);
          await this.assertWritable(
            repo,
            context.clinic.id,
            request.branch_id,
            request.payment_method,
            request.payment_method === "CASH" ? -moneyToCents(request.amount) : 0n,
            operationAt,
          );
          const available = new Map(
              (
                await repo.paymentAllocations(context.clinic.id, payment.id)
              ).map((row) => [row.id, row]),
            ),
            allocations = payload.allocations as RefundAllocationInput[];
          let total = 0n;
          const rows = allocations.map((item) => {
            const row = available.get(item.paymentAllocationId),
              value = moneyToCents(item.amount);
            if (
              !row ||
              value > moneyToCents(row.amount) - moneyToCents(row.refunded)
            )
              throw this.conflict("FINANCE_REQUEST_STALE");
            total += value;
            return {
              payment_allocation_id: item.paymentAllocationId,
              amount: item.amount,
            };
          });
          if (total !== moneyToCents(request.amount))
            throw this.conflict("FINANCE_REQUEST_STALE");
          const reference = await repo.nextReference(context.clinic.id, "RFD"),
            refund = await repo.createRefund(
              {
                id: randomUUID(),
                clinic_id: context.clinic.id,
                branch_id: request.branch_id,
                patient_id: request.patient_id,
                payment_id: payment.id,
                amount: money(request.amount),
                method: request.payment_method,
                reason: request.note,
                reference_number: reference,
                idempotency_key: resultKey,
                status: "POSTED",
                created_by: context.user.id,
                occurred_at: operationAt,
              },
              rows,
            );
          entityType = "REFUND";
          entityId = refund.id;
        }
        if (payload.correctObligation === true) {
          if (!request.charge_id) throw this.conflict("FINANCE_REQUEST_STALE");
          await repo.lockPatient(context.clinic.id, request.patient_id);
          const correctionKey = `${resultKey}:CORRECTION`;
          const correctionFingerprint = financialCommandFingerprint(
            "FINANCE_REQUEST_CORRECTION",
            {
              requestId: request.id,
              requestVersion: request.request_version,
              patientId: request.patient_id,
              chargeId: request.charge_id,
              reason: request.note,
            },
          );
          await this.resolveIdempotentCommand(
            repo,
            context.clinic.id,
            "ADJUSTMENT",
            correctionKey,
            correctionFingerprint,
            () => repo.adjustmentByKey(context.clinic.id, correctionKey),
          );
          const existingCorrection = await repo.adjustmentByKey(context.clinic.id, correctionKey);
          if (!existingCorrection) {
            const charge = (await repo.outstandingCharges(context.clinic.id, request.patient_id, true)).find((row) => row.id === request.charge_id);
            const candidate = await repo.initialExamCorrectionCandidate(context.clinic.id, request.charge_id);
            if (!charge || !candidate || moneyToCents(charge.paid) !== 0n) throw this.conflict("FINANCE_REQUEST_STALE");
            const before = money(charge.effectiveAmount);
            await repo.createAdjustment({ clinic_id: context.clinic.id, patient_id: request.patient_id, charge_id: request.charge_id, adjustment_type: "CHARGE_CORRECTION", before_effective_amount: before, delta_amount: centsToMoney(-moneyToCents(before)), after_effective_amount: "0.00", reason: request.note, reference_number: await repo.nextReference(context.clinic.id, "ADJ"), idempotency_key: correctionKey, created_by: context.user.id, created_at: operationAt });
          }
          await repo.cancelInitialExamForCharge(
            context.clinic.id,
            request.charge_id,
            context.user.id,
            operationAt,
          );
        }
      } else if (
        ["DISCOUNT", "WRITE_OFF", "CHARGE_CORRECTION"].includes(
          request.request_type,
        )
      ) {
        const existing = await repo.adjustmentByKey(
          context.clinic.id,
          resultKey,
        );
        if (existing) {
          entityType = "FINANCIAL_ADJUSTMENT";
          entityId = existing.id;
        } else {
          await repo.lockPatient(context.clinic.id, request.patient_id);
          const charge = (
            await repo.outstandingCharges(
              context.clinic.id,
              request.patient_id,
              true,
            )
          ).find((row) => row.id === request.charge_id);
          if (!charge) throw this.conflict("FINANCE_REQUEST_STALE");
          const original = money(charge.effectiveAmount);
          let effect: string, resulting: string;
          if (request.request_type === "CHARGE_CORRECTION") {
            resulting = money(request.new_effective_amount);
            if (
              moneyToCents(resulting) < moneyToCents(charge.paid) ||
              resulting === original
            )
              throw this.conflict("FINANCE_REQUEST_STALE");
            effect = centsToMoney(
              moneyToCents(resulting) - moneyToCents(original),
            );
          } else {
            if (moneyToCents(request.amount) > moneyToCents(charge.remaining))
              throw this.conflict("FINANCE_REQUEST_STALE");
            effect = centsToMoney(-moneyToCents(request.amount));
            resulting = centsToMoney(
              moneyToCents(original) + moneyToCents(effect),
            );
          }
          const reference = await repo.nextReference(context.clinic.id, "ADJ"),
            adjustment = await repo.createAdjustment({
              clinic_id: context.clinic.id,
              patient_id: request.patient_id,
              charge_id: request.charge_id,
              adjustment_type: request.request_type,
              before_effective_amount: original,
              delta_amount: effect,
              after_effective_amount: resulting,
              reason: request.note,
              reference_number: reference,
              idempotency_key: resultKey,
              created_by: context.user.id,
              created_at: operationAt,
            });
          entityType = "FINANCIAL_ADJUSTMENT";
          entityId = adjustment.id;
        }
      } else if (request.request_type === "PAYMENT_REVERSAL") {
        const existing = await repo.paymentReversalByKey(
          context.clinic.id,
          resultKey,
        );
        if (existing) {
          entityType = "PAYMENT_REVERSAL";
          entityId = existing.id;
        } else {
          const payment = await repo.lockPayment(
            context.clinic.id,
            request.source_payment_id,
          );
          if (
            !payment ||
            payment.patient_id !== request.patient_id ||
            payment.status !== "POSTED"
          )
            throw this.conflict("FINANCE_REQUEST_STALE");
          if (
            (await repo.paymentAllocations(context.clinic.id, payment.id)).some(
              (row) => moneyToCents(row.refunded) > 0n,
            )
          )
            throw this.conflict("FINANCE_REQUEST_STALE");
          await this.assertWritable(
            repo,
            context.clinic.id,
            request.branch_id,
            payment.method,
            payment.method === "CASH" ? -moneyToCents(payment.amount) : 0n,
            operationAt,
          );
          const reference = await repo.nextReference(context.clinic.id, "REV"),
            reversal = await repo.reversePayment({
              id: randomUUID(),
              clinic_id: context.clinic.id,
              payment_id: payment.id,
              reason: request.note,
              reference_number: reference,
              idempotency_key: resultKey,
              reversed_by: context.user.id,
              reversed_at: operationAt,
            });
          entityType = "PAYMENT_REVERSAL";
          entityId = reversal.id;
        }
      }
      return repo.updateFinanceRequest(
        context.clinic.id,
        id,
        {
          status: "EXECUTED",
          executed_by: context.user.id,
          executed_at: operationAt,
          resulting_entity_type: entityType,
          resulting_entity_id: entityId,
          ...(entityType === "EXPENSE"
            ? { resulting_expense_id: entityId }
            : {}),
        },
        context.user.id,
        "FINANCE_REQUEST_EXECUTED",
      );
    });
  }

  private async assertWritable(
    repo: KnexFinanceRepository,
    clinicId: string,
    branchId: string,
    method: PaymentMethod,
    cashAdjustment = 0n,
    operationAt = this.now(),
  ) {
    const timezone = (await repo.clinicTimezone(clinicId)) ?? "Africa/Cairo";
    const day = await repo.lockCashDay(
      clinicId,
      branchId,
      localDateAt(operationAt, timezone),
    );
    if (day?.status === "CLOSED") throw this.conflict("CASH_DAY_CLOSED");
    if (method === "CASH" && day?.status !== "OPEN")
      throw this.conflict("CASH_DAY_NOT_OPEN");
    if (method === "CASH") {
      const businessDate = localDateAt(operationAt, timezone);
      const range = localDayUtcRange(businessDate, timezone);
      const current = await repo.cashDrawerExpectedCents({ clinicId, branchId, businessDate, ...range });
      const resulting = applyCashDrawerAdjustment(current, cashAdjustment);
      if (resulting < 0n) throw this.conflict("CASH_DRAWER_INSUFFICIENT_FUNDS");
      if (resulting > MONEY_NUMERIC_12_2_MAX_CENTS) throw this.conflict("CASH_DRAWER_BALANCE_OUT_OF_RANGE");
    }
  }
  private allocations(value: unknown): AllocationInput[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length === 0)
      throw this.invalid("allocations");
    const ids = new Set<string>();
    return value.map((item) => {
      if (!item || typeof item !== "object") throw this.invalid("allocations");
      const row = item as Record<string, unknown>;
      const chargeId = this.uuid(row.chargeId, "allocations");
      if (ids.has(chargeId)) throw this.invalid("allocations");
      ids.add(chargeId);
      return { chargeId, amount: this.positiveMoney(row.amount) };
    });
  }
  private refundAllocations(value: unknown): RefundAllocationInput[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length === 0)
      throw this.invalid("allocations");
    const ids = new Set<string>();
    return value.map((item) => {
      if (!item || typeof item !== "object") throw this.invalid("allocations");
      const row = item as Record<string, unknown>;
      const paymentAllocationId = this.uuid(
        row.paymentAllocationId,
        "allocations",
      );
      if (ids.has(paymentAllocationId)) throw this.invalid("allocations");
      ids.add(paymentAllocationId);
      return { paymentAllocationId, amount: this.positiveMoney(row.amount) };
    });
  }
  private creditSources(value: unknown): CreditSourceInput[] {
    if (!Array.isArray(value) || value.length === 0)
      throw this.invalid("sources");
    const ids = new Set<string>();
    return value.map((item) => {
      if (!item || typeof item !== "object") throw this.invalid("sources");
      const row = item as Record<string, unknown>,
        creditId = this.uuid(row.creditId, "sources");
      if (ids.has(creditId)) throw this.invalid("sources");
      ids.add(creditId);
      return { creditId, amount: this.positiveMoney(row.amount) };
    });
  }
  private method(value: unknown) {
    return this.oneOf(value, PAYMENT_METHODS, "method");
  }
  private paymentCommand(context: AuthContext, input: Record<string, unknown>) {
    const patientId = this.uuid(input.patientId, "patientId");
    const branchId = this.branch(context, input.branchId);
    const amount = this.positiveMoney(input.amount);
    const method = this.method(input.method);
    const key = this.idempotency(input.idempotencyKey);
    const externalReference = this.optionalText(input.externalReference, 180);
    const visitId = input.visitId ? this.uuid(input.visitId, "visitId") : null;
    const requested = this.allocations(input.allocations).map((allocation) => ({
      chargeId: allocation.chargeId,
      amount: this.positiveMoney(allocation.amount),
    }));
    return {
      patientId,
      branchId,
      amount,
      method,
      key,
      externalReference,
      visitId,
      requested,
      commandFingerprint: financialCommandFingerprint("PAYMENT", {
        clinicId: context.clinic.id,
        patientId,
        branchId,
        visitId,
        currency: "EGP",
        amount,
        method,
        externalReference,
        allocationMode: requested.length ? "EXPLICIT" : "AUTO",
        allocations: requested,
      }),
    };
  }
  private prepaymentCommand(context: AuthContext, input: Record<string, unknown>) {
    const patientId = this.uuid(input.patientId, "patientId");
    const branchId = this.branch(context, input.branchId);
    const amount = this.positiveMoney(input.amount);
    const method = this.method(input.method);
    const key = this.idempotency(input.idempotencyKey);
    const externalReference = this.optionalText(input.externalReference, 180);
    const note = this.optionalText(input.note ?? input.administrativeNote, 1000);
    return {
      patientId,
      branchId,
      amount,
      method,
      key,
      externalReference,
      note,
      commandFingerprint: financialCommandFingerprint("PREPAYMENT", {
        clinicId: context.clinic.id,
        patientId,
        branchId,
        currency: "EGP",
        amount,
        method,
        externalReference,
        administrativeNote: note,
      }),
    };
  }
  private creditApplicationCommand(context: AuthContext, input: Record<string, unknown>) {
    const patientId = this.uuid(input.patientId, "patientId");
    const branchId = this.branch(context, input.branchId);
    const amount = this.positiveMoney(input.amount);
    const key = this.idempotency(input.idempotencyKey);
    const sources = this.creditSources(input.sources)
      .map((source) => ({ creditId: source.creditId, amount: this.positiveMoney(source.amount) }))
      .sort((left, right) => left.creditId.localeCompare(right.creditId));
    const chargesRequested = this.allocations(input.allocations)
      .map((allocation) => ({ chargeId: allocation.chargeId, amount: this.positiveMoney(allocation.amount) }))
      .sort((left, right) => left.chargeId.localeCompare(right.chargeId));
    return {
      patientId,
      branchId,
      amount,
      key,
      sources,
      chargesRequested,
      commandFingerprint: financialCommandFingerprint("CREDIT_APPLICATION", {
        clinicId: context.clinic.id,
        patientId,
        branchId,
        currency: "EGP",
        amount,
        sources,
        allocations: chargesRequested,
      }),
    };
  }
  private recoverableCommand(
    context: AuthContext,
    operationType: RecoverableOperation,
    input: Record<string, unknown>,
  ) {
    if (operationType === "PAYMENT")
      return { ...this.paymentCommand(context, input), permission: "payments.create" };
    if (operationType === "PREPAYMENT")
      return { ...this.prepaymentCommand(context, input), permission: "patient_credits.create" };
    return { ...this.creditApplicationCommand(context, input), permission: "patient_credits.apply" };
  }
  private recoverableResult(clinicId: string, operationType: RecoverableOperation, key: string) {
    if (operationType === "PAYMENT")
      return this.repository.paymentByKey(clinicId, key);
    if (operationType === "PREPAYMENT")
      return this.repository.creditByKey(clinicId, key);
    return this.repository.creditApplicationByKey(clinicId, key);
  }
  private async assertPatientBranchAccess(
    repository: KnexFinanceRepository,
    context: AuthContext,
    patientId: string,
  ) {
    const allowed = await repository.patientHasBranchRelationship(
      context.clinic.id,
      patientId,
      context.branches.map((branch) => branch.id),
    );
    if (!allowed) throw this.notFound("PATIENT_NOT_FOUND");
  }
  private assertReplayBinding(
    record: Record<string, unknown>,
    expected: Record<string, string | null>,
  ) {
    if (Object.entries(expected).some(([field, value]) => (record[field] ?? null) !== value)) {
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
    }
  }

  private async resolveIdempotentCommand<T extends Record<string, unknown>>(
    repo: KnexFinanceRepository,
    clinicId: string,
    operationType: string,
    key: string,
    requestFingerprint: string,
    findResult: () => Promise<T | undefined>,
  ): Promise<T | null> {
    const [existingResult, existingCommand] = await Promise.all([
      findResult(),
      repo.idempotencyCommand(clinicId, operationType, key),
    ]);
    if (existingResult || existingCommand) {
      if (!existingResult || !existingCommand)
        throw this.conflict("IDEMPOTENCY_KEY_REUSE");
      this.assertCommandFingerprint(existingCommand, requestFingerprint);
      return existingResult;
    }
    const claim = await repo.claimIdempotencyCommand(
      clinicId,
      operationType,
      key,
      requestFingerprint,
    );
    this.assertCommandFingerprint(claim.row, requestFingerprint);
    if (claim.created) return null;
    const replay = await findResult();
    if (!replay) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
    return replay;
  }

  private financeRequestExecutionResult(
    repo: KnexFinanceRepository,
    clinicId: string,
    requestType: string,
    key: string,
  ): Promise<Record<string, unknown> | undefined> {
    if (requestType === "CLOSED_DAY_EXPENSE")
      return repo.expenseByKey(clinicId, key);
    if (requestType === "CREDIT_REFUND")
      return repo.creditRefundByKey(clinicId, key);
    if (requestType === "PAYMENT_REFUND")
      return repo.refundByKey(clinicId, key);
    if (["DISCOUNT", "WRITE_OFF", "CHARGE_CORRECTION"].includes(requestType))
      return repo.adjustmentByKey(clinicId, key);
    if (requestType === "PAYMENT_REVERSAL")
      return repo.paymentReversalByKey(clinicId, key);
    throw this.conflict("FINANCE_REQUEST_NOT_EXECUTABLE");
  }

  private financeRequestExecutionOperation(requestType: string): string {
    if (requestType === "CLOSED_DAY_EXPENSE") return "EXPENSE";
    if (requestType === "CREDIT_REFUND") return "CREDIT_REFUND";
    if (requestType === "PAYMENT_REFUND") return "REFUND";
    if (["DISCOUNT", "WRITE_OFF", "CHARGE_CORRECTION"].includes(requestType))
      return "ADJUSTMENT";
    if (requestType === "PAYMENT_REVERSAL") return "PAYMENT_REVERSAL";
    throw this.conflict("FINANCE_REQUEST_NOT_EXECUTABLE");
  }

  private assertCommandFingerprint(
    command: Record<string, unknown> | undefined,
    requestFingerprint: string,
  ) {
    if (
      !command ||
      Number(command.canonical_version) !== 1 ||
      command.request_fingerprint !== requestFingerprint
    )
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
  }
  private assertChargePayable(charge: Record<string, unknown>) {
    if (charge.payableNow === false)
      throw this.conflict("AGREEMENT_INSTALLMENT_NOT_DUE");
  }
  private positiveMoney(value: unknown) {
    const amount = this.nonNegativeMoney(value);
    if (moneyToCents(amount) <= 0n) throw this.invalid("amount");
    return amount;
  }
  private nonNegativeMoney(value: unknown) {
    try {
      const normalized = normalizeMoneyWithin(value, MONEY_NUMERIC_12_2_MAX_CENTS);
      if (moneyToCents(normalized) < 0n) throw new Error();
      return normalized;
    } catch {
      throw this.invalid("amount");
    }
  }
  private idempotency(value: unknown) {
    if (
      typeof value !== "string" ||
      value.trim().length < 8 ||
      value.length > 120
    )
      throw this.invalid("idempotencyKey");
    return value.trim();
  }
  private text(value: unknown, max: number) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max)
      throw this.invalid("reason");
    return value.trim();
  }
  private optionalText(value: unknown, max: number) {
    return value === undefined || value === null || value === ""
      ? null
      : this.text(value, max);
  }
  private date(value: unknown) {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(`${value}T12:00:00Z`))
    )
      throw this.invalid("businessDate");
    return value;
  }
  private uuid(value: unknown, field: string) {
    if (typeof value !== "string" || !UUID.test(value))
      throw this.invalid(field);
    return value;
  }
  private branch(context: AuthContext, value: unknown) {
    const id = this.uuid(value, "branchId");
    this.assertBranch(context, id);
    return id;
  }
  private assertBranch(context: AuthContext, id: string) {
    if (!context.branches.some((branch) => branch.id === id))
      throw new AppError("Branch access denied", 403, "AUTH_FORBIDDEN");
  }
  private oneOf<T extends readonly string[]>(
    value: unknown,
    values: T,
    field: string,
  ) {
    if (typeof value !== "string" || !values.includes(value))
      throw this.invalid(field);
    return value as T[number];
  }
  private require(context: AuthContext, permission: string) {
    if (!context.permissions.includes(permission))
      throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }
  private requireOwner(context: AuthContext, permission: string) {
    if (
      !context.roles.includes("OWNER") ||
      !context.permissions.includes(permission)
    )
      throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }
  private requireAny(context: AuthContext, permissions: string[]) {
    if (
      !permissions.some((permission) =>
        context.permissions.includes(permission),
      )
    )
      throw new AppError("Forbidden", 403, "AUTH_FORBIDDEN");
  }
  private invalid(field: string) {
    return new AppError("Invalid finance input", 400, "FINANCE_INVALID_INPUT", {
      field,
    });
  }
  private conflict(code: string) {
    return new AppError(
      "Financial operation conflicts with current state",
      409,
      code,
    );
  }
  private notFound(code: string) {
    return new AppError("Financial record not found", 404, code);
  }
}
