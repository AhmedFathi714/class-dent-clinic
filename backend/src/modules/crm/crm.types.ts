export const LEAD_STATUSES = ["NEW", "ACTIVE", "CONVERTED", "CLOSED"] as const;
export const LEAD_CHANNELS = ["CALL", "WHATSAPP"] as const;
export const LEAD_OUTCOMES = ["BOOKED", "NO_ANSWER", "NO_BOOKING", "FOLLOW_UP_REQUIRED", "DO_NOT_CONTACT"] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type LeadChannel = (typeof LEAD_CHANNELS)[number];
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];
export type LeadCommunicationDirection = "INBOUND" | "OUTBOUND";
export type ContactRestrictionReason = "DO_NOT_CONTACT" | "IDENTITY_UNVERIFIED" | "IDENTITY_AMBIGUOUS";

export interface Lead {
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
  status: LeadStatus;
  assignedEmployeeId: string | null;
  assignedEmployeeName: string | null;
  latestOutcome: LeadOutcome | null;
  latestCommunicationAt: Date | null;
  patientId: string | null;
  convertedAt: Date | null;
  closedReason: string | null;
  doNotContact: boolean;
  contactRestricted: boolean;
  contactRestrictionReason: ContactRestrictionReason | null;
  identityVerified: boolean;
  nextFollowUpAt: Date | null;
  followUpReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeadCommunication {
  id: string;
  clinicId: string;
  branchId: string;
  leadId: string;
  actorUserId: string;
  channel: LeadChannel;
  direction: LeadCommunicationDirection;
  outcome: LeadOutcome;
  reason: string | null;
  note: string | null;
  nextFollowUpAt: Date | null;
  appointmentId: string | null;
  occurredAt: Date;
}

export interface ContactConsentEvent {
  id: string;
  subjectId: string;
  identityKey: string;
  branchId: string;
  leadId: string;
  patientId: string | null;
  eventType: "SUPPRESSED" | "RESTORED";
  channel: "ALL" | LeadChannel;
  reason: string;
  consentProviderName: string | null;
  providerRelationship: string | null;
  contactPurpose: string | null;
  verificationMethod: string | null;
  approvedBy: string;
  requestFingerprint: string;
  occurredAt: Date;
}

export interface LeadPage {
  items: Lead[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface LeadDuplicateCandidate {
  type: "LEAD" | "PATIENT";
  id: string;
  displayReference: string | null;
  fullName: string;
  phone: string;
  reasons: Array<"SAME_PHONE" | "SAME_NAME">;
}

export interface LeadAssignee {
  id: string;
  name: string;
  branchIds: string[];
}
