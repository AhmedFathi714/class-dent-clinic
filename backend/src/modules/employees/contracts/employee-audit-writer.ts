export type EmployeeAuditAction =
  | "EMPLOYEE_CREATED"
  | "EMPLOYEE_UPDATED"
  | "EMPLOYEE_DEACTIVATED"
  | "EMPLOYEE_REACTIVATED";

export interface EmployeeAuditEvent {
  clinicId: string;
  actorUserId: string;
  employeeId: string;
  action: EmployeeAuditAction;
  changedFields?: string[];
}

export interface EmployeeAuditWriter {
  record(event: EmployeeAuditEvent): Promise<void>;
  recordAccountCreated(clinicId: string, actorUserId: string, userId: string): Promise<void>;
  recordAccountDisabled(clinicId: string, actorUserId: string, userId: string): Promise<void>;
  recordDoctorArchived(clinicId: string, actorUserId: string, doctorProfileId: string): Promise<void>;
}
