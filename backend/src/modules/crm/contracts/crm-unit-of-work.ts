import type { LeadRepository } from "./lead.repository";
import type { PatientRegistration } from "./patient-registration";
import type { LeadBooking } from "./lead-booking";

export interface CrmTransaction {
  leads: LeadRepository;
  patients: PatientRegistration;
  bookings: LeadBooking;
}

export interface CrmUnitOfWork {
  execute<T>(work: (transaction: CrmTransaction) => Promise<T>): Promise<T>;
}
