import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import type { CrmUnitOfWork } from "../contracts/crm-unit-of-work";
import type { LeadRepository } from "../contracts/lead.repository";
import type { CrmDirectoryRepository } from "../contracts/crm-directory.repository";
import { LEAD_CHANNELS, LEAD_OUTCOMES, LEAD_STATUSES, type ContactRestrictionReason, type Lead, type LeadStatus } from "../crm.types";
import { contactIdentityKey, normalizeEgyptianPhone, normalizePersonName } from "../domain/contact-identity";
import { contactConsentCommandFingerprint } from "../domain/contact-consent";

type Input = Record<string, unknown>;
type ListInput = { search?: unknown; status?: unknown; followUp?: unknown; branchId?: unknown; page?: unknown; limit?: unknown };

export class CrmService {
  constructor(
    private readonly repository: LeadRepository,
    private readonly unitOfWork: CrmUnitOfWork,
    private readonly directory: CrmDirectoryRepository,
    private readonly now = () => new Date(),
  ) {}

  async create(context: AuthContext, input: Input) {
    this.require(context, "leads.create");
    const branchId = this.branch(context, input.branchId);
    const fullName = this.text(input.fullName, "fullName", 2, 200);
    const phone = this.text(input.phone, "phone", 7, 50);
    const normalizedPhone = this.normalizePhone(phone);
    const secondaryPhone = this.optionalText(input.secondaryPhone, "secondaryPhone", 50);
    const email = this.email(input.email);
    const acquisitionSource = this.text(input.acquisitionSource, "acquisitionSource", 2, 120);
    const acquisitionNote = this.optionalText(input.acquisitionNote, "acquisitionNote", 1000);
    const assignedEmployeeId = this.optionalUuid(input.assignedEmployeeId, "assignedEmployeeId");
    const idempotencyKey = this.text(input.idempotencyKey, "idempotencyKey", 8, 120);
    if (input.identityConfirmed !== undefined && typeof input.identityConfirmed !== "boolean") throw this.invalid("identityConfirmed");
    const identityConfirmed = input.identityConfirmed === true;
    return this.unitOfWork.execute(async ({ leads: repository }) => {
      if (assignedEmployeeId && !(await repository.assignedEmployeeExists(context.clinic.id, branchId, assignedEmployeeId))) {
        throw this.invalid("assignedEmployeeId");
      }
      const retry = await repository.findByIdempotencyKey(context.clinic.id, idempotencyKey);
      if (retry) {
        if (retry.branchId !== branchId || retry.fullName !== fullName || retry.normalizedPhone !== normalizedPhone
          || retry.secondaryPhone !== secondaryPhone || retry.email !== email || retry.acquisitionSource !== acquisitionSource
          || retry.acquisitionNote !== acquisitionNote || retry.assignedEmployeeId !== assignedEmployeeId
          || retry.identityVerified !== identityConfirmed) {
          throw new AppError("Lead idempotency key was already used", 409, "LEAD_IDEMPOTENCY_KEY_REUSED");
        }
        return { lead: retry, duplicateCandidates: [] };
      }
      const duplicateCandidates = await repository.duplicateCandidates(context.clinic.id, context.branches.map((branch) => branch.id), fullName, normalizedPhone);
      const lead = await repository.create({
        id: randomUUID(), clinicId: context.clinic.id, branchId, fullName, phone, normalizedPhone,
        secondaryPhone, email, acquisitionSource, acquisitionNote, assignedEmployeeId, idempotencyKey, actorUserId: context.user.id,
      });
      await repository.ensureContactSubject({
        clinicId: context.clinic.id,
        leadId: lead.id,
        fullName: normalizePersonName(fullName),
        normalizedPhone,
        identityKey: contactIdentityKey(fullName, normalizedPhone),
        identityVerified: identityConfirmed,
        actorUserId: context.user.id,
      });
      await repository.audit(context.clinic.id, context.user.id, "LEAD_CREATED", lead.id, branchId, {
        branchId, status: lead.status, duplicateCandidateCount: duplicateCandidates.length, identityConfirmed,
      });
      return {
        lead: await repository.findScoped(context.clinic.id, [branchId], lead.id) ?? lead,
        duplicateCandidates,
      };
    });
  }

  async list(context: AuthContext, input: ListInput) {
    this.require(context, "leads.view");
    const branchIds = input.branchId === undefined
      ? context.branches.map((branch) => branch.id)
      : [this.branch(context, input.branchId)];
    const search = this.optionalText(input.search, "search", 200) ?? undefined;
    const status = input.status === undefined || input.status === "" ? undefined : this.oneOf(input.status, LEAD_STATUSES, "status");
    const followUp = input.followUp === undefined || input.followUp === "" ? undefined : this.oneOf(input.followUp, ["UPCOMING", "OVERDUE"] as const, "followUp");
    const page = this.positiveInteger(input.page, "page", 1, 1_000_000);
    const limit = this.positiveInteger(input.limit, "limit", 20, 100);
    return this.repository.list(context.clinic.id, branchIds, {
      search, normalizedPhoneQuery: search ? this.normalizePhoneSearch(search) : undefined, status, followUp, page, limit, now: this.now(),
    });
  }

  async get(context: AuthContext, leadId: string) {
    this.require(context, "leads.view");
    const lead = await this.scoped(context, leadId);
    return { lead, communications: await this.repository.listCommunications(context.clinic.id, lead.id) };
  }

  async assignees(context: AuthContext) {
    this.require(context, "leads.view");
    return this.repository.listAssignees(context.clinic.id, context.branches.map((branch) => branch.id));
  }

  async recognize(context: AuthContext, input: Input) {
    this.require(context, "leads.view");
    const branchIds = input.branchId === undefined
      ? context.branches.map((branch) => branch.id)
      : [this.branch(context, input.branchId)];
    const query = this.text(input.query, "query", 2, 200);
    let normalizedPhone: string | null = null;
    try { normalizedPhone = normalizeEgyptianPhone(query); } catch { normalizedPhone = null; }
    const items = await this.directory.recognize(context.clinic.id, branchIds, query, normalizedPhone);
    const phoneCounts = new Map<string, number>();
    for (const item of items) {
      const phone = this.normalizePhone(item.phone);
      phoneCounts.set(phone, (phoneCounts.get(phone) ?? 0) + 1);
    }
    return {
      items,
      requiresIdentityConfirmation: [...phoneCounts.values()].some((count) => count > 1),
    };
  }

  async update(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.update");
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    return this.unitOfWork.execute(async ({ leads: repository }) => {
      const current = await this.scoped(context, leadId, repository, true);
      if (current.status === "CONVERTED") throw this.conflict("LEAD_ALREADY_CONVERTED");
      const fields: Record<string, unknown> = { updated_by: context.user.id };
      const changedFields: string[] = [];
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const add = (name: string, column: string, value: unknown, previous: unknown) => {
        fields[column] = value;
        changedFields.push(name);
        changes[name] = { from: previous, to: value };
      };
      if ("fullName" in input) add("fullName", "full_name", this.text(input.fullName, "fullName", 2, 200), current.fullName);
      if ("phone" in input) {
        const phone = this.text(input.phone, "phone", 7, 50);
        add("phone", "phone", phone, current.phone);
        fields.normalized_phone = this.normalizePhone(phone);
      }
      if ("secondaryPhone" in input) add("secondaryPhone", "secondary_phone", this.optionalText(input.secondaryPhone, "secondaryPhone", 50), current.secondaryPhone);
      if ("email" in input) add("email", "email", this.email(input.email), current.email);
      if ("acquisitionSource" in input) add("acquisitionSource", "acquisition_source", this.text(input.acquisitionSource, "acquisitionSource", 2, 120), current.acquisitionSource);
      if ("acquisitionNote" in input) add("acquisitionNote", "acquisition_note", this.optionalText(input.acquisitionNote, "acquisitionNote", 1000), current.acquisitionNote);
      if ("assignedEmployeeId" in input) {
        const employeeId = this.optionalUuid(input.assignedEmployeeId, "assignedEmployeeId");
        if (employeeId && !(await repository.assignedEmployeeExists(context.clinic.id, current.branchId, employeeId))) throw this.invalid("assignedEmployeeId");
        add("assignedEmployeeId", "assigned_employee_id", employeeId, current.assignedEmployeeId);
      }
      if (changedFields.length === 0) throw this.invalid("fields");
      const updated = await repository.updateVersioned(context.clinic.id, current.id, expectedVersion, fields);
      if (!updated) throw this.conflict("LEAD_VERSION_CONFLICT");
      if (changedFields.includes("fullName") || changedFields.includes("phone")) {
        const identityName = changedFields.includes("fullName") ? String(fields.full_name) : current.fullName;
        const identityPhone = changedFields.includes("phone") ? String(fields.normalized_phone) : current.normalizedPhone;
        await repository.updateContactSubjectIdentity({
          clinicId: context.clinic.id,
          leadId: current.id,
          fullName: normalizePersonName(identityName),
          normalizedPhone: identityPhone,
          identityKey: contactIdentityKey(identityName, identityPhone),
          actorUserId: context.user.id,
        });
      }
      await repository.audit(context.clinic.id, context.user.id, "LEAD_UPDATED", current.id, current.branchId, { changedFields, changes });
      return await repository.findScoped(context.clinic.id, [current.branchId], current.id) ?? updated;
    });
  }

  async communicate(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.communicate");
    const channel = this.oneOf(input.channel, LEAD_CHANNELS, "channel");
    const direction = input.direction === undefined
      ? "OUTBOUND"
      : this.oneOf(input.direction, ["INBOUND", "OUTBOUND"] as const, "direction");
    const outcome = this.oneOf(input.outcome, LEAD_OUTCOMES, "outcome");
    const reason = this.optionalText(input.reason, "reason", 1000);
    const note = this.optionalText(input.note, "note", 2000);
    const appointmentId = input.appointmentId === undefined || input.appointmentId === null ? null : this.uuid(input.appointmentId, "appointmentId");
    const idempotencyKey = this.text(input.idempotencyKey, "idempotencyKey", 8, 120);
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    const followUpAt = input.nextFollowUpAt === undefined || input.nextFollowUpAt === null ? null : this.futureDate(input.nextFollowUpAt, "nextFollowUpAt");
    if (outcome === "FOLLOW_UP_REQUIRED" && (!followUpAt || !reason)) throw this.invalid("nextFollowUpAt");
    if (outcome !== "FOLLOW_UP_REQUIRED" && followUpAt) throw this.invalid("nextFollowUpAt");
    if (outcome === "DO_NOT_CONTACT" && !reason) throw this.invalid("reason");
    if (outcome === "BOOKED" && !appointmentId) throw this.invalid("appointmentId");
    if (outcome !== "BOOKED" && appointmentId) throw this.invalid("appointmentId");

    return this.unitOfWork.execute(async ({ leads: repository }) => {
      const retry = await repository.findCommunicationByKey(context.clinic.id, idempotencyKey);
      if (retry) {
        const lead = await repository.findScoped(context.clinic.id, context.branches.map((branch) => branch.id), leadId);
        const sameFollowUp = retry.nextFollowUpAt?.toISOString() === followUpAt?.toISOString();
        if (!lead || retry.leadId !== leadId || retry.channel !== channel || retry.direction !== direction || retry.outcome !== outcome
          || retry.reason !== reason || retry.note !== note || retry.appointmentId !== appointmentId || !sameFollowUp) {
          throw this.conflict("LEAD_COMMUNICATION_IDEMPOTENCY_REUSED");
        }
        return { lead, communication: retry };
      }
      const lead = await repository.findScoped(context.clinic.id, context.branches.map((branch) => branch.id), this.uuid(leadId, "leadId"), true);
      if (!lead) throw this.notFound();
      if (lead.version !== expectedVersion) throw this.conflict("LEAD_VERSION_CONFLICT");
      if (lead.status === "CLOSED" || (lead.status === "CONVERTED" && outcome !== "BOOKED")) throw this.conflict("LEAD_NOT_ACTIONABLE");
      if (direction === "OUTBOUND" && outcome !== "DO_NOT_CONTACT") {
        const restriction = await repository.contactRestriction(context.clinic.id, lead.id, channel);
        if (restriction.restricted) throw this.conflict(this.contactRestrictionCode(restriction.reason));
      }
      if (outcome === "BOOKED") {
        if (!lead.patientId || !(await repository.appointmentMatchesLead(context.clinic.id, lead.branchId, appointmentId!, lead.patientId))) {
          throw this.conflict("LEAD_APPOINTMENT_MISMATCH");
        }
      }
      const occurredAt = this.now();
      const communication = await repository.createCommunication({
        id: randomUUID(), clinicId: context.clinic.id, branchId: lead.branchId, leadId: lead.id,
        actorUserId: context.user.id, channel, direction, outcome, reason, note, nextFollowUpAt: followUpAt,
        appointmentId, idempotencyKey, occurredAt,
      });
      const stateFields: Record<string, unknown> = {
        status: outcome === "DO_NOT_CONTACT" ? "CLOSED" : outcome === "BOOKED" ? lead.status : "ACTIVE",
        next_follow_up_at: outcome === "FOLLOW_UP_REQUIRED" ? followUpAt : null,
        follow_up_reason: outcome === "FOLLOW_UP_REQUIRED" ? reason : null,
        updated_by: context.user.id,
      };
      if (outcome === "DO_NOT_CONTACT") Object.assign(stateFields, {
        closed_reason: reason, closed_at: occurredAt, closed_by: context.user.id,
        do_not_contact: true, do_not_contact_reason: reason, do_not_contact_at: occurredAt, do_not_contact_by: context.user.id,
      });
      if (outcome === "DO_NOT_CONTACT") {
        const restriction = await repository.contactRestriction(context.clinic.id, lead.id, channel);
        if (!restriction.subject) throw this.conflict("LEAD_IDENTITY_UNVERIFIED");
        const consentRecord = {
          id: randomUUID(),
          clinicId: context.clinic.id,
          subjectId: restriction.subject.id,
          branchId: lead.branchId,
          leadId: lead.id,
          patientId: restriction.subject.patientId,
          identityKey: restriction.subject.identityKey,
          eventType: "SUPPRESSED" as const,
          channel: "ALL" as const,
          reason: reason!,
          consentProviderName: null,
          providerRelationship: null,
          contactPurpose: null,
          verificationMethod: null,
          approvedBy: context.user.id,
          idempotencyKey: this.consentIdempotencyKey("suppress", idempotencyKey),
          requestFingerprint: contactConsentCommandFingerprint({
            operation: "SUPPRESSED",
            clinicId: context.clinic.id,
            branchId: lead.branchId,
            subjectId: restriction.subject.id,
            identityKey: restriction.subject.identityKey,
            leadId: lead.id,
            patientId: restriction.subject.patientId,
            actorUserId: context.user.id,
            channel: "ALL",
            reason: reason!,
            consentProviderName: null,
            providerRelationship: null,
            contactPurpose: null,
            verificationMethod: null,
          }),
          occurredAt,
        };
        await this.recordConsentEvent(repository, consentRecord);
      }
      const updated = await repository.updateVersioned(context.clinic.id, lead.id, expectedVersion, stateFields);
      if (!updated) throw this.conflict("LEAD_VERSION_CONFLICT");
      await repository.audit(context.clinic.id, context.user.id, "LEAD_CONTACT_RECORDED", lead.id, lead.branchId, { channel, direction, outcome, hasFollowUp: Boolean(followUpAt) });
      if (outcome === "DO_NOT_CONTACT") {
        await repository.audit(context.clinic.id, context.user.id, "LEAD_CLOSED", lead.id, lead.branchId, { from: lead.status, to: "CLOSED", source: "DO_NOT_CONTACT" });
      }
      return {
        lead: await repository.findScoped(context.clinic.id, [lead.branchId], lead.id) ?? updated,
        communication,
      };
    });
  }

  async close(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.close");
    const reason = this.text(input.reason, "reason", 2, 1000);
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    return this.unitOfWork.execute(async ({ leads: repository }) => {
      const current = await this.scoped(context, leadId, repository, true);
      if (current.status === "CLOSED") {
        if (current.closedReason === reason) return current;
        throw this.conflict("LEAD_ALREADY_CLOSED");
      }
      return this.transition(context, current, expectedVersion, "CLOSED", "LEAD_CLOSED", {
        closed_reason: reason, closed_at: this.now(), closed_by: context.user.id,
        next_follow_up_at: null, follow_up_reason: null,
      }, repository);
    });
  }

  async reopen(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.reopen");
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    return this.unitOfWork.execute(async ({ leads: repository }) => {
      const current = await this.scoped(context, leadId, repository, true);
      if (current.status !== "CLOSED") throw this.conflict("LEAD_NOT_CLOSED");
      const restriction = await repository.contactRestriction(context.clinic.id, current.id, "CALL");
      if (restriction.restricted) throw this.conflict(this.contactRestrictionCode(restriction.reason));
      const updated = await repository.updateVersioned(context.clinic.id, current.id, expectedVersion, {
        status: "ACTIVE", closed_reason: null, closed_at: null, closed_by: null, updated_by: context.user.id,
      });
      if (!updated) throw this.conflict("LEAD_VERSION_CONFLICT");
      await repository.audit(context.clinic.id, context.user.id, "LEAD_REOPENED", current.id, current.branchId, { from: "CLOSED", to: "ACTIVE" });
      return updated;
    });
  }

  async convert(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.convert");
    const mode = this.oneOf(input.mode, ["EXISTING", "CREATE_NEW"] as const, "mode");
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    const requestedPatientId = mode === "EXISTING" ? this.uuid(input.patientId, "patientId") : null;
    const validatedLeadId = this.uuid(leadId, "leadId");

    return this.unitOfWork.execute(async ({ leads: repository, patients }) => {
      const current = await repository.findScoped(context.clinic.id, context.branches.map((branch) => branch.id), validatedLeadId, true);
      if (!current) throw this.notFound();
      if (current.status === "CONVERTED") {
        if (requestedPatientId && current.patientId !== requestedPatientId) throw this.conflict("LEAD_ALREADY_CONVERTED");
        const patient = await patients.getAuthorizedExisting(context, current, current.patientId!);
        return { lead: current, patient };
      }
      const restriction = await repository.contactRestriction(context.clinic.id, current.id, "CALL");
      if (current.status === "CLOSED" || restriction.restricted) throw this.conflict("LEAD_NOT_ACTIONABLE");
      if (current.version !== expectedVersion) throw this.conflict("LEAD_VERSION_CONFLICT");
      const patient = mode === "EXISTING"
        ? await patients.getAuthorizedExisting(context, current, requestedPatientId!)
        : await patients.createFromLead(context, current, input.allowPossibleDuplicate === true);
      const convertedAt = this.now();
      const converted = await repository.updateVersioned(context.clinic.id, current.id, expectedVersion, {
        status: "CONVERTED", patient_id: patient.id, converted_at: convertedAt, converted_by: context.user.id,
        next_follow_up_at: null, follow_up_reason: null, updated_by: context.user.id,
      });
      if (!converted) throw this.conflict("LEAD_VERSION_CONFLICT");
      await repository.attachContactSubjectPatient(context.clinic.id, current.id, patient.id);
      await repository.audit(context.clinic.id, context.user.id, "LEAD_CONVERTED", current.id, current.branchId, { mode, patientId: patient.id });
      return { lead: converted, patient };
    });
  }

  async bookLead(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.convert");
    this.require(context, "appointments.create");
    const mode = this.oneOf(input.mode, ["EXISTING", "CREATE_NEW"] as const, "mode");
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    const requestedPatientId = mode === "EXISTING" ? this.uuid(input.patientId, "patientId") : null;
    const channel = input.channel === undefined ? "CALL" : this.oneOf(input.channel, LEAD_CHANNELS, "channel");
    const note = this.optionalText(input.note, "note", 2000);
    const idempotencyKey = this.text(input.idempotencyKey, "idempotencyKey", 8, 120);
    const appointmentKey = this.consentIdempotencyKey("lead-book", idempotencyKey);
    const communicationKey = this.consentIdempotencyKey("lead-booked", idempotencyKey);
    const appointmentInput: Record<string, unknown> = {};
    for (const field of ["branchId", "doctorId", "startsLocal", "source", "purpose", "serviceId", "durationMinutes", "followUpTaskId", "waitlistRequestId", "patientAgreed", "slotExceptionId"]) {
      if (field in input) appointmentInput[field] = input[field];
    }
    return this.unitOfWork.execute(async ({ leads: repository, patients, bookings }) => {
      const current = await this.scoped(context, leadId, repository, true);
      const existingCommunication = await repository.findCommunicationByKey(context.clinic.id, communicationKey);
      if (existingCommunication) {
        if (!current.patientId || existingCommunication.leadId !== current.id || existingCommunication.channel !== channel
          || existingCommunication.outcome !== "BOOKED" || existingCommunication.note !== note) {
          throw this.conflict("LEAD_BOOKING_IDEMPOTENCY_REUSED");
        }
        const patient = await patients.getAuthorizedExisting(context, current, current.patientId);
        const appointment = await bookings.create(context, { ...appointmentInput, patientId: patient.id, idempotencyKey: appointmentKey });
        if (existingCommunication.appointmentId !== appointment.id) throw this.conflict("LEAD_BOOKING_IDEMPOTENCY_REUSED");
        return { lead: current, patient, appointment, communication: existingCommunication };
      }
      if (current.status === "CLOSED") throw this.conflict("LEAD_NOT_ACTIONABLE");
      if (current.status !== "CONVERTED" && current.version !== expectedVersion) throw this.conflict("LEAD_VERSION_CONFLICT");
      const restriction = await repository.contactRestriction(context.clinic.id, current.id, channel);
      if (restriction.restricted) throw this.conflict(this.contactRestrictionCode(restriction.reason));
      const patient = current.status === "CONVERTED"
        ? await patients.getAuthorizedExisting(context, current, current.patientId!)
        : mode === "EXISTING"
          ? await patients.getAuthorizedExisting(context, current, requestedPatientId!)
          : await patients.createFromLead(context, current, input.allowPossibleDuplicate === true);
      const appointment = await bookings.create(context, { ...appointmentInput, patientId: patient.id, idempotencyKey: appointmentKey });
      let lead = current;
      if (current.status !== "CONVERTED") {
        const converted = await repository.updateVersioned(context.clinic.id, current.id, expectedVersion, {
          status: "CONVERTED", patient_id: patient.id, converted_at: this.now(), converted_by: context.user.id,
          next_follow_up_at: null, follow_up_reason: null, updated_by: context.user.id,
        });
        if (!converted) throw this.conflict("LEAD_VERSION_CONFLICT");
        lead = converted;
        await repository.attachContactSubjectPatient(context.clinic.id, current.id, patient.id);
        await repository.audit(context.clinic.id, context.user.id, "LEAD_CONVERTED", current.id, current.branchId, { mode, patientId: patient.id, source: "BOOKING" });
      }
      const communication = await repository.createCommunication({
        id: randomUUID(), clinicId: context.clinic.id, branchId: current.branchId, leadId: current.id,
        actorUserId: context.user.id, channel, direction: "OUTBOUND", outcome: "BOOKED",
        reason: null, note, nextFollowUpAt: null, appointmentId: appointment.id,
        idempotencyKey: communicationKey, occurredAt: this.now(),
      });
      await repository.audit(context.clinic.id, context.user.id, "LEAD_CONTACT_RECORDED", current.id, current.branchId, {
        channel, direction: "OUTBOUND", outcome: "BOOKED", appointmentId: appointment.id,
      });
      return { lead, patient, appointment, communication };
    });
  }

  async restoreContactConsent(context: AuthContext, leadId: string, input: Input) {
    this.require(context, "leads.update");
    if (!context.roles.includes("OWNER")) throw new AppError("Owner authorization is required", 403, "AUTH_FORBIDDEN");
    const expectedVersion = this.expectedVersion(input.expectedVersion);
    const channel = this.oneOf(input.channel, ["ALL", "CALL", "WHATSAPP"] as const, "channel");
    const reason = this.text(input.reason, "reason", 2, 1000);
    const consentProviderName = this.text(input.consentProviderName, "consentProviderName", 2, 200);
    const providerRelationship = this.text(input.providerRelationship, "providerRelationship", 2, 120);
    const contactPurpose = this.text(input.contactPurpose, "contactPurpose", 2, 240);
    const verificationMethod = this.text(input.verificationMethod, "verificationMethod", 2, 240);
    const idempotencyKey = this.text(input.idempotencyKey, "idempotencyKey", 8, 120);
    return this.unitOfWork.execute(async ({ leads: repository }) => {
      const lead = await this.scoped(context, leadId, repository, true);
      if (lead.version !== expectedVersion) throw this.conflict("LEAD_VERSION_CONFLICT");
      const restriction = await repository.contactRestriction(context.clinic.id, lead.id, channel === "WHATSAPP" ? "WHATSAPP" : "CALL");
      if (!restriction.subject) throw this.conflict("LEAD_IDENTITY_UNVERIFIED");
      const requestFingerprint = contactConsentCommandFingerprint({
        operation: "RESTORED",
        clinicId: context.clinic.id,
        branchId: lead.branchId,
        subjectId: restriction.subject.id,
        identityKey: restriction.subject.identityKey,
        leadId: lead.id,
        patientId: restriction.subject.patientId,
        actorUserId: context.user.id,
        channel,
        reason,
        consentProviderName,
        providerRelationship,
        contactPurpose,
        verificationMethod,
      });
      const retry = await repository.findConsentEventByKey(context.clinic.id, idempotencyKey);
      if (retry) {
        if (retry.requestFingerprint !== requestFingerprint) throw this.conflict("LEAD_CONSENT_IDEMPOTENCY_REUSED");
        return retry;
      }
      const event = await this.recordConsentEvent(repository, {
        id: randomUUID(), clinicId: context.clinic.id, subjectId: restriction.subject.id,
        branchId: lead.branchId, leadId: lead.id, patientId: restriction.subject.patientId,
        identityKey: restriction.subject.identityKey, eventType: "RESTORED", channel, reason,
        consentProviderName, providerRelationship, contactPurpose, verificationMethod,
        approvedBy: context.user.id, idempotencyKey, requestFingerprint, occurredAt: this.now(),
      });
      if (!restriction.subject.identityVerified) {
        await repository.verifyContactSubject(context.clinic.id, restriction.subject.id, context.user.id);
      }
      await repository.audit(context.clinic.id, context.user.id, "LEAD_CONTACT_CONSENT_RESTORED", lead.id, lead.branchId, {
        channel, providerRelationship, contactPurpose, verificationMethod,
        subjectId: restriction.subject.id, consentEventId: event.id, patientId: restriction.subject.patientId,
      });
      return event;
    });
  }

  private async recordConsentEvent(repository: LeadRepository, input: Parameters<LeadRepository["recordConsentEvent"]>[0]) {
    try {
      return await repository.recordConsentEvent(input);
    } catch (error) {
      if (error instanceof Error && error.message === "CRM_CONSENT_IDEMPOTENCY_CONFLICT") {
        throw this.conflict("LEAD_CONSENT_IDEMPOTENCY_REUSED");
      }
      throw error;
    }
  }

  private async transition(context: AuthContext, current: Lead, expectedVersion: number, status: LeadStatus, action: string, fields: Record<string, unknown>, repository: LeadRepository): Promise<Lead> {
    if (current.status === "CONVERTED") throw this.conflict("LEAD_ALREADY_CONVERTED");
    if (current.status === status) return current;
    const updated = await repository.updateVersioned(context.clinic.id, current.id, expectedVersion, { ...fields, status, updated_by: context.user.id });
    if (!updated) throw this.conflict("LEAD_VERSION_CONFLICT");
    await repository.audit(context.clinic.id, context.user.id, action, current.id, current.branchId, { from: current.status, to: status });
    return updated;
  }

  private async scoped(context: AuthContext, leadId: string, repository: LeadRepository = this.repository, forUpdate = false) {
    const lead = await repository.findScoped(context.clinic.id, context.branches.map((branch) => branch.id), this.uuid(leadId, "leadId"), forUpdate);
    if (!lead) throw this.notFound();
    return lead;
  }

  private branch(context: AuthContext, value: unknown) {
    const branchId = value === undefined && context.branches.length === 1 ? context.branches[0].id : this.uuid(value, "branchId");
    if (!context.branches.some((branch) => branch.id === branchId)) throw this.notFound();
    return branchId;
  }
  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN"); }
  private uuid(value: unknown, field: string) { if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw this.invalid(field); return value; }
  private optionalUuid(value: unknown, field: string) { return value === undefined || value === null || value === "" ? null : this.uuid(value, field); }
  private text(value: unknown, field: string, min: number, max: number) { if (typeof value !== "string") throw this.invalid(field); const clean = value.trim().replace(/\s+/g, " "); if (clean.length < min || clean.length > max) throw this.invalid(field); return clean; }
  private optionalText(value: unknown, field: string, max: number) { return value === undefined || value === null || value === "" ? null : this.text(value, field, 1, max); }
  private oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T { if (typeof value !== "string" || !values.includes(value as T)) throw this.invalid(field); return value as T; }
  private email(value: unknown) { const email = this.optionalText(value, "email", 320)?.toLowerCase() ?? null; if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw this.invalid("email"); return email; }
  private normalizePhone(phone: string) { try { return normalizeEgyptianPhone(phone); } catch { throw this.invalid("phone"); } }
  private normalizePhoneSearch(value: string) { return value.replace(/\D/g, ""); }
  private expectedVersion(value: unknown) { if (!Number.isInteger(value) || Number(value) < 1) throw this.invalid("expectedVersion"); return Number(value); }
  private positiveInteger(value: unknown, field: string, fallback: number, max: number) { if (value === undefined || value === "") return fallback; const parsed = Number(value); if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw this.invalid(field); return parsed; }
  private futureDate(value: unknown, field: string) { const date = new Date(String(value)); if (!Number.isFinite(date.getTime()) || date <= this.now()) throw this.invalid(field); return date; }
  private consentIdempotencyKey(prefix: string, key: string) { return `${prefix}-${createHash("sha256").update(key).digest("hex")}`; }
  private contactRestrictionCode(reason: ContactRestrictionReason | null) {
    if (reason === "IDENTITY_UNVERIFIED") return "LEAD_IDENTITY_UNVERIFIED";
    if (reason === "IDENTITY_AMBIGUOUS") return "LEAD_CONTACT_IDENTITY_AMBIGUOUS";
    return "LEAD_DO_NOT_CONTACT";
  }
  private invalid(field: string) { return new AppError("Invalid Lead input", 400, "LEAD_INVALID_INPUT", { field }); }
  private conflict(code: string) { return new AppError("Lead request conflicts with current state", 409, code); }
  private notFound() { return new AppError("Lead was not found", 404, "LEAD_NOT_FOUND"); }
}
