import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type {
  ConsentEventRecord,
  ContactSubject,
  LeadCommunicationRecord,
  LeadCreateRecord,
  LeadListCriteria,
  LeadRepository,
} from "../contracts/lead.repository";
import type { ContactConsentEvent, ContactRestrictionReason, Lead, LeadCommunication, LeadDuplicateCandidate, LeadPage } from "../crm.types";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

const toLead = (row: Row, restrictionReason?: ContactRestrictionReason | null): Lead => {
  const resolvedRestriction = restrictionReason === undefined
    ? row.identity_verified_at === null || row.identity_verified_at === undefined
      ? "IDENTITY_UNVERIFIED"
      : row.call_allowed === false || row.whatsapp_allowed === false
        ? "DO_NOT_CONTACT"
        : null
    : restrictionReason;
  return ({
  id: row.id,
  clinicId: row.clinic_id,
  branchId: row.branch_id,
  fullName: row.full_name,
  phone: row.phone,
  normalizedPhone: row.normalized_phone,
  secondaryPhone: row.secondary_phone ?? null,
  email: row.email ?? null,
  acquisitionSource: row.acquisition_source,
  acquisitionNote: row.acquisition_note ?? null,
  status: row.status,
  assignedEmployeeId: row.assigned_employee_id ?? null,
  assignedEmployeeName: row.assigned_employee_name ?? null,
  latestOutcome: row.latest_outcome ?? null,
  latestCommunicationAt: row.latest_communication_at ?? null,
  patientId: row.patient_id ?? null,
  convertedAt: row.converted_at ?? null,
  closedReason: row.closed_reason ?? null,
  doNotContact: row.call_allowed !== undefined || row.whatsapp_allowed !== undefined
    ? row.call_allowed === false || row.whatsapp_allowed === false
    : Boolean(row.do_not_contact),
  identityVerified: row.identity_verified_at !== null && row.identity_verified_at !== undefined,
  contactRestricted: resolvedRestriction !== null,
  contactRestrictionReason: resolvedRestriction,
  nextFollowUpAt: row.next_follow_up_at ?? null,
  followUpReason: row.follow_up_reason ?? null,
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  });
};

const toCommunication = (row: Row): LeadCommunication => ({
  id: row.id,
  clinicId: row.clinic_id,
  branchId: row.branch_id,
  leadId: row.lead_id,
  actorUserId: row.actor_user_id,
  channel: row.channel,
  direction: row.direction ?? "OUTBOUND",
  outcome: row.outcome,
  reason: row.reason ?? null,
  note: row.note ?? null,
  nextFollowUpAt: row.next_follow_up_at ?? null,
  appointmentId: row.appointment_id ?? null,
  occurredAt: row.occurred_at,
});

export class KnexLeadRepository implements LeadRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: LeadRepository) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) return work(this);
    return (this.connection as Knex).transaction((trx) => work(new KnexLeadRepository(trx)));
  }

  async findByIdempotencyKey(clinicId: string, key: string) {
    const row = await this.connection("crm_leads").where({ clinic_id: clinicId, idempotency_key: key }).first();
    return row ? this.hydrateLead(row) : null;
  }

  async findScoped(clinicId: string, branchIds: string[], leadId: string, forUpdate = false) {
    if (branchIds.length === 0) return null;
    const query = this.connection("crm_leads")
      .where({ clinic_id: clinicId, id: leadId })
      .whereIn("branch_id", branchIds);
    if (forUpdate) query.forUpdate();
    const row = await query.first();
    return row ? this.hydrateLead(row) : null;
  }

  async create(input: LeadCreateRecord) {
    const [row] = await this.connection("crm_leads").insert({
      id: input.id,
      clinic_id: input.clinicId,
      branch_id: input.branchId,
      full_name: input.fullName,
      phone: input.phone,
      normalized_phone: input.normalizedPhone,
      secondary_phone: input.secondaryPhone,
      email: input.email,
      acquisition_source: input.acquisitionSource,
      acquisition_note: input.acquisitionNote,
      assigned_employee_id: input.assignedEmployeeId,
      idempotency_key: input.idempotencyKey,
      created_by: input.actorUserId,
      updated_by: input.actorUserId,
    }).returning("*");
    return toLead({ ...row, identity_verified_at: null, call_allowed: true, whatsapp_allowed: true });
  }

  async list(clinicId: string, branchIds: string[], criteria: LeadListCriteria): Promise<LeadPage> {
    if (branchIds.length === 0) return { items: [], page: criteria.page, limit: criteria.limit, total: 0, totalPages: 0 };
    const base = this.connection("crm_leads").where({ "crm_leads.clinic_id": clinicId }).whereIn("crm_leads.branch_id", branchIds);
    if (criteria.status) base.where("crm_leads.status", criteria.status);
    if (criteria.search) {
      base.where((builder) => builder
        .whereILike("crm_leads.full_name", `%${criteria.search}%`)
        .orWhere("crm_leads.normalized_phone", "like", `%${criteria.normalizedPhoneQuery ?? criteria.search}%`));
    }
    if (criteria.followUp === "OVERDUE") base.whereNotNull("crm_leads.next_follow_up_at").where("crm_leads.next_follow_up_at", "<", criteria.now);
    if (criteria.followUp === "UPCOMING") base.whereNotNull("crm_leads.next_follow_up_at").where("crm_leads.next_follow_up_at", ">=", criteria.now);
    const countQuery = base.clone().clearSelect().clearOrder().count<{ count: string }>("* as count").first();
    const rowsQuery = base.clone()
      .leftJoin("employees as assigned_employee", function joinAssignedEmployee() {
        this.on("assigned_employee.id", "=", "crm_leads.assigned_employee_id")
          .andOn("assigned_employee.clinic_id", "=", "crm_leads.clinic_id");
      })
      .leftJoin("crm_contact_subjects as contact_subject", function joinContactSubject() {
        this.on("contact_subject.lead_id", "=", "crm_leads.id")
          .andOn("contact_subject.clinic_id", "=", "crm_leads.clinic_id");
      })
      .leftJoin("crm_contact_consent_states as consent_state", function joinConsentState() {
        this.on("consent_state.identity_key", "=", "contact_subject.identity_key")
          .andOn("consent_state.clinic_id", "=", "contact_subject.clinic_id");
      })
      .select(
        "crm_leads.*",
        "assigned_employee.full_name as assigned_employee_name",
        "contact_subject.identity_verified_at",
        "consent_state.call_allowed",
        "consent_state.whatsapp_allowed",
        this.connection.raw(`(
          select communication.outcome
          from crm_lead_communications as communication
          where communication.clinic_id = crm_leads.clinic_id
            and communication.lead_id = crm_leads.id
          order by communication.occurred_at desc, communication.id desc
          limit 1
        ) as latest_outcome`),
        this.connection.raw(`(
          select communication.occurred_at
          from crm_lead_communications as communication
          where communication.clinic_id = crm_leads.clinic_id
            and communication.lead_id = crm_leads.id
          order by communication.occurred_at desc, communication.id desc
          limit 1
        ) as latest_communication_at`),
      )
      .orderByRaw("crm_leads.next_follow_up_at ASC NULLS LAST, crm_leads.created_at DESC")
      .limit(criteria.limit).offset((criteria.page - 1) * criteria.limit);
    const [countRow, rows] = await Promise.all([countQuery, rowsQuery]);
    const restrictions = await this.contactRestrictions(clinicId, rows.map((row) => row.id));
    const total = Number(countRow?.count ?? 0);
    return { items: rows.map((row) => toLead(row, restrictions.get(row.id)?.reason)), page: criteria.page, limit: criteria.limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / criteria.limit) };
  }

  async duplicateCandidates(clinicId: string, branchIds: string[], fullName: string, normalizedPhone: string): Promise<LeadDuplicateCandidate[]> {
    if (branchIds.length === 0) return [];
    const [leads, patients] = await Promise.all([
      this.connection("crm_leads").select("id", "full_name", "phone", "normalized_phone")
        .where({ clinic_id: clinicId }).whereIn("branch_id", branchIds)
        .andWhere((builder) => builder.where("normalized_phone", normalizedPhone).orWhereRaw("lower(full_name) = lower(?)", [fullName]))
        .limit(10),
      this.connection("patients as patient")
        .distinct("patient.id", "patient.file_number", "patient.full_name", "patient.phone", "patient.normalized_phone")
        .join("patient_registration_origins as origin", function joinOrigin() {
          this.on("origin.patient_id", "=", "patient.id").andOn("origin.clinic_id", "=", "patient.clinic_id");
        })
        .where({ "patient.clinic_id": clinicId }).whereIn("origin.branch_id", branchIds)
        .andWhere((builder) => builder.where("patient.normalized_phone", normalizedPhone).orWhereRaw("lower(patient.full_name) = lower(?)", [fullName]))
        .limit(10),
    ]);
    const leadCandidates = leads.map((row) => ({ type: "LEAD" as const, id: row.id, displayReference: null, fullName: row.full_name, phone: row.phone, reasons: [row.normalized_phone === normalizedPhone ? "SAME_PHONE" as const : "SAME_NAME" as const] }));
    const patientCandidates = patients.map((row) => ({ type: "PATIENT" as const, id: row.id, displayReference: row.file_number ?? null, fullName: row.full_name, phone: row.phone, reasons: [row.normalized_phone === normalizedPhone ? "SAME_PHONE" as const : "SAME_NAME" as const] }));
    return [...leadCandidates, ...patientCandidates];
  }

  async assignedEmployeeExists(clinicId: string, branchId: string, employeeId: string) {
    return Boolean(await this.connection("employees as employee")
      .join("employee_branches as assignment", function joinAssignment() {
        this.on("assignment.employee_id", "=", "employee.id").andOn("assignment.clinic_id", "=", "employee.clinic_id");
      })
      .join("user_roles as user_role", "user_role.user_id", "employee.user_id")
      .join("roles as role", function joinRole() {
        this.on("role.id", "=", "user_role.role_id").andOn("role.clinic_id", "=", "employee.clinic_id");
      })
      .where({ "employee.clinic_id": clinicId, "employee.id": employeeId, "employee.employment_status": "ACTIVE", "assignment.branch_id": branchId })
      .whereIn("role.code", ["OWNER", "CALL_CENTER"])
      .first("employee.id"));
  }

  async listAssignees(clinicId: string, branchIds: string[]) {
    if (branchIds.length === 0) return [];
    const rows = await this.connection("employees as employee")
      .distinct("employee.id", "employee.full_name", "assignment.branch_id")
      .join("employee_branches as assignment", function joinAssignment() {
        this.on("assignment.employee_id", "=", "employee.id").andOn("assignment.clinic_id", "=", "employee.clinic_id");
      })
      .join("user_roles as user_role", "user_role.user_id", "employee.user_id")
      .join("roles as role", function joinRole() {
        this.on("role.id", "=", "user_role.role_id").andOn("role.clinic_id", "=", "employee.clinic_id");
      })
      .where({ "employee.clinic_id": clinicId, "employee.employment_status": "ACTIVE" })
      .whereIn("assignment.branch_id", branchIds)
      .whereIn("role.code", ["OWNER", "CALL_CENTER"])
      .orderBy("employee.full_name");
    const byId = new Map<string, { id: string; name: string; branchIds: string[] }>();
    for (const row of rows) {
      const current: { id: string; name: string; branchIds: string[] } = byId.get(row.id)
        ?? { id: row.id, name: row.full_name, branchIds: [] };
      if (!current.branchIds.includes(row.branch_id)) current.branchIds.push(row.branch_id);
      byId.set(row.id, current);
    }
    return [...byId.values()];
  }

  async updateVersioned(clinicId: string, leadId: string, expectedVersion: number, fields: Record<string, unknown>) {
    const [row] = await this.connection("crm_leads").where({ clinic_id: clinicId, id: leadId, version: expectedVersion })
      .update({ ...fields, version: expectedVersion + 1, updated_at: this.connection.fn.now() }).returning("*");
    return row ? this.hydrateLead(row) : null;
  }

  async findCommunicationByKey(clinicId: string, key: string) {
    const row = await this.connection("crm_lead_communications").where({ clinic_id: clinicId, idempotency_key: key }).first();
    return row ? toCommunication(row) : null;
  }

  async createCommunication(input: LeadCommunicationRecord) {
    const [row] = await this.connection("crm_lead_communications").insert({
      id: input.id,
      clinic_id: input.clinicId,
      branch_id: input.branchId,
      lead_id: input.leadId,
      actor_user_id: input.actorUserId,
      channel: input.channel,
      direction: input.direction,
      outcome: input.outcome,
      reason: input.reason,
      note: input.note,
      next_follow_up_at: input.nextFollowUpAt,
      appointment_id: input.appointmentId,
      idempotency_key: input.idempotencyKey,
      occurred_at: input.occurredAt,
    }).returning("*");
    return toCommunication(row);
  }

  async listCommunications(clinicId: string, leadId: string) {
    const rows = await this.connection("crm_lead_communications").where({ clinic_id: clinicId, lead_id: leadId }).orderBy("occurred_at", "desc");
    return rows.map(toCommunication);
  }

  async appointmentMatchesLead(clinicId: string, branchId: string, appointmentId: string, patientId: string) {
    return Boolean(await this.connection("appointments").where({ clinic_id: clinicId, branch_id: branchId, id: appointmentId, patient_id: patientId }).first("id"));
  }

  async ensureContactSubject(input: { clinicId: string; leadId: string; patientId?: string | null; fullName: string; normalizedPhone: string; identityKey: string; identityVerified: boolean; actorUserId: string }): Promise<ContactSubject> {
    const existing = await this.connection("crm_contact_subjects")
      .where({ clinic_id: input.clinicId, lead_id: input.leadId })
      .first();
    if (existing) return this.toContactSubject(existing);
    const [row] = await this.connection("crm_contact_subjects").insert({
      clinic_id: input.clinicId,
      lead_id: input.leadId,
      patient_id: input.patientId ?? null,
      normalized_name: input.fullName,
      normalized_phone: input.normalizedPhone,
      identity_key: input.identityKey,
      identity_verified_at: input.identityVerified ? this.connection.fn.now() : null,
      identity_verified_by: input.identityVerified ? input.actorUserId : null,
      created_by: input.actorUserId,
    }).returning("*");
    await this.connection("crm_contact_consent_states")
      .insert({ clinic_id: input.clinicId, identity_key: input.identityKey })
      .onConflict(["clinic_id", "identity_key"])
      .ignore();
    return this.toContactSubject(row);
  }

  async updateContactSubjectIdentity(input: { clinicId: string; leadId: string; fullName: string; normalizedPhone: string; identityKey: string; actorUserId: string }): Promise<ContactSubject> {
    const current = await this.connection("crm_contact_subjects")
      .where({ clinic_id: input.clinicId, lead_id: input.leadId })
      .forUpdate()
      .first();
    if (!current) {
      return this.ensureContactSubject({ ...input, identityVerified: false });
    }
    const identityChanged = current.identity_key !== input.identityKey;
    if (identityChanged) {
      const previousState = await this.connection("crm_contact_consent_states")
        .where({ clinic_id: input.clinicId, identity_key: current.identity_key })
        .first();
      await this.connection("crm_contact_consent_states")
        .insert({
          clinic_id: input.clinicId,
          identity_key: input.identityKey,
          call_allowed: previousState?.call_allowed ?? true,
          whatsapp_allowed: previousState?.whatsapp_allowed ?? true,
        })
        .onConflict(["clinic_id", "identity_key"])
        .merge({
          call_allowed: this.connection.raw("crm_contact_consent_states.call_allowed AND EXCLUDED.call_allowed"),
          whatsapp_allowed: this.connection.raw("crm_contact_consent_states.whatsapp_allowed AND EXCLUDED.whatsapp_allowed"),
          updated_at: this.connection.fn.now(),
        });
    }
    const identityVerification = identityChanged
      ? { identity_verified_at: null, identity_verified_by: null }
      : {};
    const [row] = await this.connection("crm_contact_subjects")
      .where({ clinic_id: input.clinicId, lead_id: input.leadId })
      .update({
        normalized_name: input.fullName,
        normalized_phone: input.normalizedPhone,
        identity_key: input.identityKey,
        ...identityVerification,
        updated_at: this.connection.fn.now(),
      })
      .returning("*");
    return this.toContactSubject(row);
  }

  async attachContactSubjectPatient(clinicId: string, leadId: string, patientId: string) {
    await this.connection("crm_contact_subjects")
      .where({ clinic_id: clinicId, lead_id: leadId })
      .update({ patient_id: patientId, updated_at: this.connection.fn.now() });
  }

  async verifyContactSubject(clinicId: string, subjectId: string, actorUserId: string) {
    const [row] = await this.connection("crm_contact_subjects")
      .where({ clinic_id: clinicId, id: subjectId })
      .update({
        identity_verified_at: this.connection.fn.now(),
        identity_verified_by: actorUserId,
        updated_at: this.connection.fn.now(),
      })
      .returning("*");
    if (!row) throw new Error("CRM_CONTACT_SUBJECT_NOT_FOUND");
    return this.toContactSubject(row);
  }

  async contactRestriction(clinicId: string, leadId: string, channel: "CALL" | "WHATSAPP") {
    const restriction = (await this.contactRestrictions(clinicId, [leadId], channel)).get(leadId);
    return restriction ?? { restricted: true, reason: "IDENTITY_UNVERIFIED" as const, subject: null };
  }

  async findConsentEventByKey(clinicId: string, key: string): Promise<ContactConsentEvent | null> {
    const row = await this.connection("crm_contact_consent_events")
      .where({ clinic_id: clinicId, idempotency_key: key })
      .first();
    return row ? this.toConsentEvent(row) : null;
  }

  async recordConsentEvent(input: ConsentEventRecord): Promise<ContactConsentEvent> {
    await this.connection("crm_contact_consent_states")
      .insert({ clinic_id: input.clinicId, identity_key: input.identityKey })
      .onConflict(["clinic_id", "identity_key"])
      .ignore();
    await this.connection("crm_contact_consent_states")
      .where({ clinic_id: input.clinicId, identity_key: input.identityKey })
      .forUpdate()
      .first();
    const inserted = await this.connection("crm_contact_consent_events").insert({
      id: input.id,
      clinic_id: input.clinicId,
      subject_id: input.subjectId,
      identity_key: input.identityKey,
      branch_id: input.branchId,
      lead_id: input.leadId,
      patient_id: input.patientId,
      event_type: input.eventType,
      channel: input.channel,
      reason: input.reason,
      consent_provider_name: input.consentProviderName,
      provider_relationship: input.providerRelationship,
      contact_purpose: input.contactPurpose,
      verification_method: input.verificationMethod,
      approved_by: input.approvedBy,
      idempotency_key: input.idempotencyKey,
      request_fingerprint: input.requestFingerprint,
      occurred_at: input.occurredAt,
    }).onConflict(["clinic_id", "idempotency_key"]).ignore().returning("*");
    if (inserted.length === 0) {
      const existing = await this.connection("crm_contact_consent_events")
        .where({ clinic_id: input.clinicId, idempotency_key: input.idempotencyKey })
        .first();
      if (!existing) throw new Error("CRM_CONSENT_IDEMPOTENCY_CONFLICT");
      if (existing.request_fingerprint !== input.requestFingerprint) throw new Error("CRM_CONSENT_IDEMPOTENCY_CONFLICT");
      return this.toConsentEvent(existing);
    }
    const [row] = inserted;
    const allowed = input.eventType === "RESTORED";
    const fields: Record<string, unknown> = {
      last_event_id: input.id,
      version: this.connection.raw("version + 1"),
      updated_at: input.occurredAt,
    };
    if (input.channel === "ALL" || input.channel === "CALL") fields.call_allowed = allowed;
    if (input.channel === "ALL" || input.channel === "WHATSAPP") fields.whatsapp_allowed = allowed;
    await this.connection("crm_contact_consent_states")
      .where({ clinic_id: input.clinicId, identity_key: input.identityKey })
      .update(fields);
    return this.toConsentEvent(row);
  }

  async audit(clinicId: string, actorUserId: string, action: string, leadId: string, branchId: string, metadata: Record<string, unknown>) {
    await this.connection("audit_logs").insert({ clinic_id: clinicId, branch_id: branchId, actor_user_id: actorUserId, action, entity_type: "CRM_LEAD", entity_id: leadId, metadata: JSON.stringify(metadata) });
  }

  private async hydrateLead(row: Row) {
    const contact = await this.connection("crm_contact_subjects as subject")
      .leftJoin("crm_contact_consent_states as state", function joinState() {
        this.on("state.clinic_id", "=", "subject.clinic_id")
          .andOn("state.identity_key", "=", "subject.identity_key");
      })
      .where({ "subject.clinic_id": row.clinic_id, "subject.lead_id": row.id })
      .first("subject.identity_verified_at", "state.call_allowed", "state.whatsapp_allowed");
    const restriction = (await this.contactRestrictions(row.clinic_id, [row.id])).get(row.id);
    return toLead({ ...row, ...(contact ?? {}) }, restriction?.reason);
  }

  private async contactRestrictions(clinicId: string, leadIds: string[], channel?: "CALL" | "WHATSAPP") {
    const result = new Map<string, { restricted: boolean; reason: ContactRestrictionReason | null; subject: ContactSubject | null }>();
    if (leadIds.length === 0) return result;
    const subjects = await this.connection("crm_contact_subjects as subject")
      .leftJoin("crm_contact_consent_states as state", function joinState() {
        this.on("state.clinic_id", "=", "subject.clinic_id")
          .andOn("state.identity_key", "=", "subject.identity_key");
      })
      .where({ "subject.clinic_id": clinicId })
      .whereIn("subject.lead_id", leadIds)
      .select("subject.*", "state.call_allowed", "state.whatsapp_allowed");
    const phones = [...new Set(subjects.map((subject) => subject.normalized_phone))];
    const deniedIdentities = phones.length === 0 ? [] : await this.connection("crm_contact_subjects as subject")
      .join("crm_contact_consent_states as state", function joinState() {
        this.on("state.clinic_id", "=", "subject.clinic_id")
          .andOn("state.identity_key", "=", "subject.identity_key");
      })
      .where({ "subject.clinic_id": clinicId })
      .whereIn("subject.normalized_phone", phones)
      .andWhere((builder) => builder.where("state.call_allowed", false).orWhere("state.whatsapp_allowed", false))
      .distinct("subject.normalized_phone", "subject.identity_key", "state.call_allowed", "state.whatsapp_allowed");
    const subjectIds = subjects.map((subject) => subject.id);
    const restorations = subjectIds.length === 0 ? [] : await this.connection("crm_contact_consent_events")
      .where({ clinic_id: clinicId, event_type: "RESTORED" })
      .whereIn("subject_id", subjectIds)
      .select("subject_id", "identity_key", "channel");
    for (const row of subjects) {
      const subject = this.toContactSubject(row);
      let reason: ContactRestrictionReason | null = null;
      if (!subject.identityVerified) {
        reason = "IDENTITY_UNVERIFIED";
      } else {
        const channels = channel ? [channel] : ["CALL", "WHATSAPP"] as const;
        if (channels.some((candidate) => candidate === "CALL" ? row.call_allowed === false : row.whatsapp_allowed === false)) {
          reason = "DO_NOT_CONTACT";
        } else {
          const ambiguous = channels.some((candidate) => {
            const anotherIdentityIsDenied = deniedIdentities.some((denied) => denied.normalized_phone === row.normalized_phone
              && denied.identity_key !== row.identity_key
              && (candidate === "CALL" ? denied.call_allowed === false : denied.whatsapp_allowed === false));
            const explicitlyRestored = restorations.some((event) => event.subject_id === row.id
              && event.identity_key === row.identity_key
              && (event.channel === "ALL" || event.channel === candidate));
            return anotherIdentityIsDenied && !explicitlyRestored;
          });
          if (ambiguous) reason = "IDENTITY_AMBIGUOUS";
        }
      }
      result.set(row.lead_id, { restricted: reason !== null, reason, subject });
    }
    return result;
  }

  private toContactSubject(row: Row): ContactSubject {
    return {
      id: row.id,
      identityKey: row.identity_key,
      identityVerified: Boolean(row.identity_verified_at),
      leadId: row.lead_id ?? null,
      patientId: row.patient_id ?? null,
    };
  }

  private toConsentEvent(row: Row): ContactConsentEvent {
    return {
      id: row.id,
      subjectId: row.subject_id,
      identityKey: row.identity_key,
      branchId: row.branch_id,
      leadId: row.lead_id,
      patientId: row.patient_id ?? null,
      eventType: row.event_type,
      channel: row.channel,
      reason: row.reason,
      consentProviderName: row.consent_provider_name ?? null,
      providerRelationship: row.provider_relationship ?? null,
      contactPurpose: row.contact_purpose ?? null,
      verificationMethod: row.verification_method ?? null,
      approvedBy: row.approved_by,
      requestFingerprint: row.request_fingerprint,
      occurredAt: row.occurred_at,
    };
  }
}
