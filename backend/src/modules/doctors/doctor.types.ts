export type DoctorStatus = "ACTIVE" | "INACTIVE";

export interface DoctorProfile {
  id: string;
  clinicId: string;
  employeeId: string;
  specialty: string | null;
  status: DoctorStatus;
  employee: {
    fullName: string;
    employmentStatus: "ACTIVE" | "INACTIVE";
    workBranches: Array<{ id: string; name: string }>;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface DoctorSearchCriteria {
  activeOnly: boolean;
  employeeId?: string;
}
