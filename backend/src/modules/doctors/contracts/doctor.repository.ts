import type { DoctorProfile, DoctorSearchCriteria, DoctorStatus } from "../doctor.types";

export interface DoctorRepository {
  list(clinicId: string, criteria: DoctorSearchCriteria): Promise<DoctorProfile[]>;
  findById(clinicId: string, doctorId: string): Promise<DoctorProfile | null>;
  employeeCanBecomeDoctor(clinicId: string, employeeId: string): Promise<boolean>;
  create(clinicId: string, employeeId: string, specialty: string | null, actorUserId: string): Promise<DoctorProfile>;
  update(clinicId: string, doctorId: string, specialty: string | null, actorUserId: string): Promise<DoctorProfile | null>;
  setStatus(clinicId: string, doctorId: string, status: DoctorStatus, actorUserId: string, now: Date): Promise<DoctorProfile | null>;
}
