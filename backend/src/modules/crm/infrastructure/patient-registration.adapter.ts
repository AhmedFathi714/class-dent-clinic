import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import type { PatientService } from "../../patients/application/patient.service";
import type { PatientRepository } from "../../patients/contracts/patient.repository";
import type { Patient } from "../../patients/patient.types";
import type { PatientRegistration, CrmPatientSummary } from "../contracts/patient-registration";
import type { Lead } from "../crm.types";

export class PatientRegistrationAdapter implements PatientRegistration {
  constructor(private readonly patients: PatientService, private readonly repository: PatientRepository) {}

  async createFromLead(context: AuthContext, lead: Lead, allowPossibleDuplicate: boolean): Promise<CrmPatientSummary> {
    const result = await this.patients.create(context, {
      fullName: lead.fullName,
      phone: lead.phone,
      secondaryPhone: lead.secondaryPhone ?? undefined,
      email: lead.email ?? undefined,
      referralSource: "OTHER",
      referralSourceNote: lead.acquisitionSource.slice(0, 240),
      allowPossibleDuplicate,
      registrationBranchId: lead.branchId,
      idempotencyKey: `crm-lead-${lead.id}`,
    });
    return this.summary(result.patient as Patient);
  }

  async getAuthorizedExisting(context: AuthContext, lead: Lead, patientId: string): Promise<CrmPatientSummary> {
    const patient = await this.repository.findById(context.clinic.id, patientId);
    const authorized = patient && await this.repository.patientHasBranchRelationship(context.clinic.id, patientId, [lead.branchId]);
    if (!patient || !authorized) throw new AppError("Patient was not found", 404, "PATIENT_NOT_FOUND");
    return this.summary(patient);
  }

  private summary(patient: Patient): CrmPatientSummary {
    return { id: patient.id, fileNumber: patient.fileNumber, fullName: patient.fullName, phone: patient.phone, status: patient.status };
  }
}
