export type ScheduleExceptionType = "UNAVAILABLE" | "AVAILABLE_OVERRIDE";
export type ScheduleExceptionStatus = "ACTIVE" | "CANCELLED";

export interface WeeklyInterval {
  id: string;
  branchId: string;
  weekdayIso: number;
  startMinute: number;
  endMinute: number;
}

export interface ScheduleVersion {
  id: string;
  doctorId: string;
  effectiveFrom: string;
  revision: number;
  cancelledAt: Date | null;
  intervals: WeeklyInterval[];
}

export interface BookingWindow {
  id: string;
  effectiveFrom: string;
  revision: number;
  startMinute: number;
  endMinute: number;
}

export interface ScheduleException {
  id: string;
  doctorId: string;
  branchId: string | null;
  exceptionType: ScheduleExceptionType;
  startsAt: Date;
  endsAt: Date;
  status: ScheduleExceptionStatus;
  version: number;
  reason: string | null;
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
}

export interface ScheduleDoctorContext {
  id: string;
  userId: string | null;
  fullName: string;
  specialty: string | null;
  doctorStatus: "ACTIVE" | "INACTIVE";
  employmentStatus: "ACTIVE" | "INACTIVE";
  workBranches: Array<{ id: string; name: string; isActive: boolean }>;
}

export interface NewWeeklyInterval {
  branchId: string;
  weekdayIso: number;
  startMinute: number;
  endMinute: number;
}

export interface WorkingInterval {
  start: Date;
  end: Date;
}
