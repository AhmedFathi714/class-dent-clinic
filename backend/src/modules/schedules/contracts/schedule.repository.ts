import type { Knex } from "knex";
import type {
  BookingWindow,
  NewWeeklyInterval,
  ScheduleDoctorContext,
  ScheduleException,
  ScheduleExceptionType,
  ScheduleVersion,
} from "../schedule.types";

export interface NewExceptionRecord {
  branchId: string | null;
  exceptionType: ScheduleExceptionType;
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
}

export interface ScheduleRepository {
  transaction<T>(work: (repository: ScheduleRepository) => Promise<T>): Promise<T>;
  lockDoctor(clinicId: string, doctorId: string): Promise<void>;
  findDoctorContext(clinicId: string, doctorId: string): Promise<ScheduleDoctorContext | null>;
  findClinicTimezone(clinicId: string): Promise<string | null>;
  findEffectiveBookingWindow(clinicId: string, localDate: string): Promise<BookingWindow | null>;
  findEffectiveSchedule(clinicId: string, doctorId: string, localDate: string): Promise<ScheduleVersion | null>;
  listScheduleVersions(clinicId: string, doctorId: string): Promise<ScheduleVersion[]>;
  listScheduleExceptions(clinicId: string, doctorId: string): Promise<ScheduleException[]>;
  findLatestRevision(clinicId: string, doctorId: string): Promise<number>;
  findScheduleVersion(clinicId: string, doctorId: string, versionId: string): Promise<ScheduleVersion | null>;
  findNextEffectiveDate(clinicId: string, doctorId: string, afterDate: string): Promise<string | null>;
  listActiveAppointments(clinicId: string, doctorId: string, startsAt: Date, endsBefore?: Date): Promise<Array<{ branchId: string; startsAt: Date; endsAt: Date }>>;
  countOverlappingAppointments(clinicId: string, doctorId: string, branchId: string | null, startsAt: Date, endsAt: Date): Promise<number>;
  listActiveExceptions(clinicId: string, doctorId: string, startsBefore: Date, endsAfter: Date): Promise<ScheduleException[]>;
  findException(clinicId: string, doctorId: string, exceptionId: string): Promise<ScheduleException | null>;
  createScheduleVersion(input: {
    clinicId: string; doctorId: string; effectiveFrom: string; revision: number;
    actorUserId: string; intervals: NewWeeklyInterval[];
  }): Promise<ScheduleVersion>;
  cancelScheduleVersion(input: { clinicId: string; doctorId: string; versionId: string; actorUserId: string; cancelledAt: Date }): Promise<ScheduleVersion | null>;
  createException(input: { clinicId: string; doctorId: string; actorUserId: string; exception: NewExceptionRecord }): Promise<ScheduleException>;
  updateException(input: { clinicId: string; doctorId: string; exceptionId: string; expectedVersion: number; actorUserId: string; exception: NewExceptionRecord }): Promise<ScheduleException | "VERSION_CONFLICT" | null>;
  cancelException(input: { clinicId: string; doctorId: string; exceptionId: string; expectedVersion: number; actorUserId: string; cancelledAt: Date }): Promise<ScheduleException | "VERSION_CONFLICT" | null>;
}

export type ScheduleConnection = Knex | Knex.Transaction;
