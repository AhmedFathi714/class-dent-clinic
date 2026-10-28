export const APPOINTMENT_SOURCES = ["CALL_CENTER", "RECEPTION", "WALK_IN"] as const;
export const APPOINTMENT_PURPOSES = ["DENTAL_EXAM", "ORTHODONTIC_EXAM", "GENERAL_FOLLOW_UP", "ORTHODONTIC_FOLLOW_UP", "PROSTHODONTIC_FOLLOW_UP", "IMPLANT_FOLLOW_UP", "TREATMENT_SESSION"] as const;
export const JOURNEY_STATES = ["NOT_STARTED", "ARRIVED", "WAITING", "WITH_DOCTOR", "READY_FOR_CHECKOUT", "COMPLETED"] as const;
export const PAYMENT_METHODS = ["CASH", "CARD", "INSTAPAY", "BANK_TRANSFER", "ELECTRONIC_WALLET"] as const;
export type AppointmentSource = typeof APPOINTMENT_SOURCES[number];
export type AppointmentPurpose = typeof APPOINTMENT_PURPOSES[number];
export const APPOINTMENT_PURPOSE_DURATION_MINUTES: Record<Exclude<AppointmentPurpose, "TREATMENT_SESSION">, number> = {
  DENTAL_EXAM: 30,
  ORTHODONTIC_EXAM: 30,
  GENERAL_FOLLOW_UP: 10,
  ORTHODONTIC_FOLLOW_UP: 15,
  PROSTHODONTIC_FOLLOW_UP: 10,
  IMPLANT_FOLLOW_UP: 10,
};
export type JourneyState = typeof JOURNEY_STATES[number];
export type PaymentMethod = typeof PAYMENT_METHODS[number];
export type AppointmentOutcome = "CANCELLED" | "NO_SHOW" | "LEFT_BEFORE_SEEN" | null;
export const FOLLOW_UP_SPECIALIZATIONS = ["ORTHODONTICS", "PROSTHODONTICS_OTHER"] as const;
export type FollowUpSpecialization = typeof FOLLOW_UP_SPECIALIZATIONS[number];

export interface ServiceLineInput {
  clientLineId: string;
  serviceId: string;
  treatmentPlanItemId: string | null;
  executionOutcome: "PARTIAL" | "COMPLETE" | null;
  actualCharge: string;
  toothNumbers: number[];
  surfaces: string[];
  note: string | null;
  zeroChargeReason: string | null;
  restoration: null | {
    mode: "SINGLE_CROWN" | "BRIDGE";
    materialCode: string;
    priceVersionId: string;
    prostheticUnitCount: number;
    authorizedUnitPrice: string;
  };
}
export interface VisitDraftInput {
  followUpPlanItemId?: string | null;
  followUpPlanVersion?: number | null;
  reason: string | null; diagnosis: string | null; doctorNotes: string | null; administrativeHandoffNote: string | null; administrativeDiagnosisSummary: string | null; paymentNotes: string | null;
  needsFollowUp: boolean; followUpReason: string | null; recommendedDate: string | null; suggestedDurationMinutes: number | null; preferredDoctorId: string | null;
  followUpSpecialization: FollowUpSpecialization | null; followUpBookingPurpose: AppointmentPurpose | null; followUpPreferredTimeMinutes: number | null;
  outcome: "PERFORMED_SERVICES" | "CONSULTATION_NO_PROCEDURE" | null;
  serviceLines: ServiceLineInput[];
  treatmentPlan: null | { expectedVersion: number | null; notes: string | null; items: Array<{ id: string | null; serviceId: string | null; description: string; sequence: number; notes: string | null; toothNumber: number | null; surfaces: string[]; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; estimatedCost: string | null; approvalStatus: "PENDING" | "APPROVED" | "DECLINED"; executionStatus: "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "SKIPPED" }> };
  orthodonticNote?: { mainNote: string | null; upperArchNote: string | null; lowerArchNote: string | null; patientInstructions: string | null; nextStepNote: string | null };
}
