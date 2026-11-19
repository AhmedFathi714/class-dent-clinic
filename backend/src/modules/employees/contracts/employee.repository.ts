import type {
  Employee,
  EmployeeCreateFields,
  EmployeeMutationResult,
  EmployeePage,
  EmployeeSearchCriteria,
  EmployeeUpdateFields,
} from "../employee.types";

export interface EmployeeRepository {
  authorizeMutation(clinicId: string, actorUserId: string, permission: string, requestedBranchIds?: string[], targetEmployeeId?: string, requireOwner?: boolean): Promise<void>;
  search(clinicId: string, criteria: EmployeeSearchCriteria): Promise<EmployeePage>;
  findById(clinicId: string, employeeId: string): Promise<Employee | null>;
  roleIdsBelongToClinic(clinicId: string, roleIds: string[]): Promise<boolean>;
  roleCodesForIds(clinicId: string, roleIds: string[]): Promise<string[]>;
  branchIdsBelongToClinic(clinicId: string, branchIds: string[]): Promise<boolean>;
  roleIdsIncludeOwner(clinicId: string, roleIds: string[]): Promise<boolean>;
  getLinkedAccessContext(clinicId: string, employeeId: string): Promise<{ accessBranchIds: string[]; isOwner: boolean } | null>;
  hasFutureDoctorAppointments(clinicId: string, employeeId: string, now: Date): Promise<boolean>;
  create(clinicId: string, actorUserId: string, userId: string, input: EmployeeCreateFields): Promise<Employee>;
  update(
    clinicId: string,
    employeeId: string,
    actorUserId: string,
    expectedVersion: number,
    input: EmployeeUpdateFields,
  ): Promise<EmployeeMutationResult | null>;
  deactivate(clinicId: string, employeeId: string, actorUserId: string, now: Date): Promise<EmployeeMutationResult | null>;
  reactivate(clinicId: string, employeeId: string, actorUserId: string): Promise<EmployeeMutationResult | null>;
}

