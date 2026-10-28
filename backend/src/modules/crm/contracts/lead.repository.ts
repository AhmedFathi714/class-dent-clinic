import type { ContactConsentEvent, ContactRestrictionReason, Lead, LeadAssignee, LeadCommunication, LeadDuplicateCandidate, LeadPage, LeadStatus } from "../crm.types";

export type LeadCreateRecord = {
  id: string;
  clinicId: string;
  branchId: string;
  fullName: string;
  phone: string;
  normalizedPhone: string;
  secondaryPhone: string | null;
  email: string | null;
  acquisitionSource: string;
  acquisitionNote: string | null;
  assignedEmployeeId: string | null;
  idempotencyKey: string;
  actorUserId: string;
};

export type LeadListCriteria = {
  search?: string;
  normalizedPhoneQuery?: string;
  status?: LeadStatus;
  followUp?: "UPCOMING" | "OVERDUE";
  page: number;
  limit: number;
  now: Date;
};

export type LeadCommunicationRecord = {
  id: string;
  clinicId: string;
  branchId: string;
  leadId: string;
  actorUserId: string;
  channel: string;
  direction: "INBOUND" | "OUTBOUND";
  outcome: string;
  reason: string | null;
  note: string | null;
  nextFollowUpAt: Date | null;
  appointmentId: string | null;
  idempotencyKey: string;
  occurredAt: Date;
};

export type ContactSubject = {
  id: string;
  identityKey: string;
  identityVerified: boolean;
  leadId: string | null;
  patientId: string | null;
};

export type ConsentEventRecord = {
  id: string;
  clinicId: string;
  subjectId: string;
  branchId: string;
  leadId: string;
  patientId: string | null;
  identityKey: string;
  eventType: "SUPPRESSED" | "RESTORED";
  channel: "ALL" | "CALL" | "WHATSAPP";
  reason: string;
  consentProviderName: string | null;
  providerRelationship: string | null;
  contactPurpose: string | null;
  verificationMethod: string | null;
  approvedBy: string;
  idempotencyKey: string;
  requestFingerprint: string;
  occurredAt: Date;
};

export interface LeadRepository {
  transaction<T>(work: (repository: LeadRepository) => Promise<T>): Promise<T>;
  findByIdempotencyKey(clinicId: string, key: string): Promise<Lead | null>;
  findScoped(clinicId: string, branchIds: string[], leadId: string, forUpdate?: boolean): Promise<Lead | null>;
  create(input: LeadCreateRecord): Promise<Lead>;
  list(clinicId: string, branchIds: string[], criteria: LeadListCriteria): Promise<LeadPage>;
  duplicateCandidates(clinicId: string, branchIds: string[], fullName: string, normalizedPhone: string): Promise<LeadDuplicateCandidate[]>;
  assignedEmployeeExists(clinicId: string, branchId: string, employeeId: string): Promise<boolean>;
  listAssignees(clinicId: string, branchIds: string[]): Promise<LeadAssignee[]>;
  updateVersioned(clinicId: string, leadId: string, expectedVersion: number, fields: Record<string, unknown>): Promise<Lead | null>;
  findCommunicationByKey(clinicId: string, key: string): Promise<LeadCommunication | null>;
  createCommunication(input: LeadCommunicationRecord): Promise<LeadCommunication>;
  listCommunications(clinicId: string, leadId: string): Promise<LeadCommunication[]>;
  appointmentMatchesLead(clinicId: string, branchId: string, appointmentId: string, patientId: string): Promise<boolean>;
  ensureContactSubject(input: { clinicId: string; leadId: string; patientId?: string | null; fullName: string; normalizedPhone: string; identityKey: string; identityVerified: boolean; actorUserId: string }): Promise<ContactSubject>;
  updateContactSubjectIdentity(input: { clinicId: string; leadId: string; fullName: string; normalizedPhone: string; identityKey: string; actorUserId: string }): Promise<ContactSubject>;
  verifyContactSubject(clinicId: string, subjectId: string, actorUserId: string): Promise<ContactSubject>;
  attachContactSubjectPatient(clinicId: string, leadId: string, patientId: string): Promise<void>;
  contactRestriction(clinicId: string, leadId: string, channel: "CALL" | "WHATSAPP"): Promise<{ restricted: boolean; reason: ContactRestrictionReason | null; subject: ContactSubject | null }>;
  findConsentEventByKey(clinicId: string, key: string): Promise<ContactConsentEvent | null>;
  recordConsentEvent(input: ConsentEventRecord): Promise<ContactConsentEvent>;
  audit(clinicId: string, actorUserId: string, action: string, leadId: string, branchId: string, metadata: Record<string, unknown>): Promise<void>;
}
