import type { AdminUserSummary, CreateInvitedUserInput } from "../auth/auth.types";

export const EMPLOYMENT_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];

export interface Employee {
  id: string;
  clinicId: string;
  userId: string | null;
  fullName: string;
  phone: string | null;
  dateOfBirth: string | null;
  hireDate: string | null;
  jobTitle: string | null;
  department: string | null;
  employmentStatus: EmploymentStatus;
  version: number;
  workBranches: Array<{ id: string; name: string }>;
  account: AdminUserSummary | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmployeePage {
  items: Employee[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface EmployeeSearchCriteria {
  query?: string;
  status?: EmploymentStatus;
  department?: string;
  branchId?: string;
  page: number;
  limit: number;
}

export interface EmployeeFields {
  fullName: string;
  phone: string | null;
  dateOfBirth: string | null;
  hireDate: string | null;
  jobTitle: string | null;
  department: string | null;
}

export interface EmployeeCreateFields extends EmployeeFields {
  workBranchIds: string[];
}

export type EmployeeUpdateFields = Partial<EmployeeFields> & { workBranchIds?: string[] };

export interface EmployeeProvisioningInput {
  employee: EmployeeCreateFields;
  account: CreateInvitedUserInput;
}

export type EmployeeMutationResult =
  | {
      value: Employee;
      changed?: boolean;
      employeeChanged?: boolean;
      doctorProfileId?: string;
      doctorChanged?: boolean;
      userId?: string;
      accountChanged?: boolean;
    }
  | {
      blockedReason: "LAST_ACTIVE_OWNER" | "VERSION_CONFLICT" | "ALREADY_ACTIVE" | "ALREADY_INACTIVE" | "FUTURE_APPOINTMENTS";
      conflictDetails?: {
        affectedCount: number;
        affectedIntervals: Array<{ branchId: string; startsAt: string; endsAt: string }>;
        remainingCount: number;
      };
    };
