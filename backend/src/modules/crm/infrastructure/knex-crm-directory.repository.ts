import type { Knex } from "knex";
import { patientHasBranchRelationship } from "../../../shared/authorization/patient-branch-access";
import { db } from "../../../shared/database/knex";
import type { CrmDirectoryRepository, RecognitionItem } from "../contracts/crm-directory.repository";

type Connection = Knex | Knex.Transaction;
type Row = Record<string, any>;

export class KnexCrmDirectoryRepository implements CrmDirectoryRepository {
  constructor(private readonly connection: Connection = db) {}

  async recognize(clinicId: string, branchIds: string[], query: string, normalizedPhone: string | null): Promise<RecognitionItem[]> {
    if (branchIds.length === 0) return [];
    const leadQuery = this.connection("crm_leads as lead")
      .leftJoin("crm_contact_subjects as subject", function joinSubject() {
        this.on("subject.clinic_id", "=", "lead.clinic_id").andOn("subject.lead_id", "=", "lead.id");
      })
      .leftJoin("crm_contact_consent_states as consent", function joinConsent() {
        this.on("consent.clinic_id", "=", "subject.clinic_id").andOn("consent.identity_key", "=", "subject.identity_key");
      })
      .where({ "lead.clinic_id": clinicId })
      .whereIn("lead.branch_id", branchIds)
      .where((builder) => {
        builder.whereILike("lead.full_name", `%${query}%`);
        if (normalizedPhone) builder.orWhere("lead.normalized_phone", "like", `%${normalizedPhone}%`);
      })
      .limit(20)
      .select(
        "lead.*",
        "subject.id as subject_id",
        "subject.identity_key",
        "subject.normalized_phone as subject_phone",
        "subject.identity_verified_at",
        "consent.call_allowed",
        "consent.whatsapp_allowed",
      );
    const patientQuery = this.connection("patients as patient")
      .where({ "patient.clinic_id": clinicId })
      .where((builder) => {
        builder.whereILike("patient.full_name", `%${query}%`).orWhereILike("patient.file_number", `%${query}%`);
        if (normalizedPhone) builder.orWhere("patient.normalized_phone", "like", `%${normalizedPhone}%`);
      })
      .limit(20)
      .select(
        "patient.id",
        "patient.full_name",
        "patient.phone",
        "patient.file_number",
        this.connection.raw("patient.date_of_birth::text as date_of_birth"),
        "patient.status",
      );
    const [leadRows, candidatePatients] = await Promise.all([leadQuery, patientQuery]);
    const patientRows: Row[] = [];
    for (const patient of candidatePatients) {
      if (await patientHasBranchRelationship(this.connection, clinicId, patient.id, branchIds)) patientRows.push(patient);
    }
    const phones = [...new Set(leadRows.map((lead) => lead.subject_phone).filter(Boolean))];
    const deniedIdentities = phones.length === 0 ? [] : await this.connection("crm_contact_subjects as subject")
      .join("crm_contact_consent_states as state", function joinState() {
        this.on("state.clinic_id", "=", "subject.clinic_id").andOn("state.identity_key", "=", "subject.identity_key");
      })
      .where({ "subject.clinic_id": clinicId })
      .whereIn("subject.normalized_phone", phones)
      .andWhere((builder) => builder.where("state.call_allowed", false).orWhere("state.whatsapp_allowed", false))
      .distinct("subject.normalized_phone", "subject.identity_key", "state.call_allowed", "state.whatsapp_allowed");
    const subjectIds = leadRows.map((lead) => lead.subject_id).filter(Boolean);
    const restorations = subjectIds.length === 0 ? [] : await this.connection("crm_contact_consent_events")
      .where({ clinic_id: clinicId, event_type: "RESTORED" })
      .whereIn("subject_id", subjectIds)
      .select("subject_id", "identity_key", "channel");
    const hasAmbiguousChannel = (lead: Row, channel: "CALL" | "WHATSAPP") => {
      const anotherIdentityIsDenied = deniedIdentities.some((denied) => denied.normalized_phone === lead.subject_phone
        && denied.identity_key !== lead.identity_key
        && (channel === "CALL" ? denied.call_allowed === false : denied.whatsapp_allowed === false));
      const explicitlyRestored = restorations.some((event) => event.subject_id === lead.subject_id
        && event.identity_key === lead.identity_key
        && (event.channel === "ALL" || event.channel === channel));
      return anotherIdentityIsDenied && !explicitlyRestored;
    };
    return [
      ...leadRows.map((row): RecognitionItem => ({
        kind: "LEAD",
        id: row.id,
        fullName: row.full_name,
        phone: row.phone,
        displayReference: `LD-${String(row.id).slice(0, 8).toUpperCase()}`,
        dateOfBirth: null,
        branchId: row.branch_id,
        status: row.status,
        contactRestricted: !row.identity_verified_at
          || row.call_allowed === false
          || row.whatsapp_allowed === false
          || hasAmbiguousChannel(row, "CALL")
          || hasAmbiguousChannel(row, "WHATSAPP"),
      })),
      ...patientRows.map((row): RecognitionItem => ({
        kind: "PATIENT",
        id: row.id,
        fullName: row.full_name,
        phone: row.phone,
        displayReference: row.file_number ?? null,
        dateOfBirth: row.date_of_birth ?? null,
        branchId: null,
        status: row.status,
        contactRestricted: false,
      })),
    ];
  }
}
