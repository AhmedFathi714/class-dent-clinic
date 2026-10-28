import type { AuthContext } from "../../auth/auth.types";
import type { Lead } from "../crm.types";

export type CrmPatientSummary = {
  id: string;
  fileNumber: string | null;
  fullName: string;
  phone: string;
  status: string;
};

export interface PatientRegistration {
  createFromLead(context: AuthContext, lead: Lead, allowPossibleDuplicate: boolean): Promise<CrmPatientSummary>;
  getAuthorizedExisting(context: AuthContext, lead: Lead, patientId: string): Promise<CrmPatientSummary>;
}
