import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../../shared/errors/appError";
import { calendarDate } from "../../../shared/time/calendar-date";
import { financialCommandFingerprint } from "../../../shared/financial-command-identity";
import {
  centsToMoney as formatCents,
  MONEY_NUMERIC_12_2_MAX_CENTS,
  moneyToCents as cents,
} from "../../../shared/money";
import { applyCashDrawerAdjustment } from "../../../shared/cash-drawer";
import type { AuthContext } from "../../auth/auth.types";
import type { ScheduleService } from "../../schedules/application/schedule.service";
import {
  addLocalDays,
  assertLocalDate,
  localDateAt,
  zonedLocalDateTimeToUtc,
} from "../../schedules/domain/clinic-time";
import { KnexJourneyRepository } from "../infrastructure/knex-journey.repository";
import {
  APPOINTMENT_PURPOSE_DURATION_MINUTES,
  APPOINTMENT_PURPOSES,
  APPOINTMENT_SOURCES,
  FOLLOW_UP_SPECIALIZATIONS,
  ORTHODONTIC_CONTEXT_PURPOSES,
  PAYMENT_METHODS,
  type AppointmentPurpose,
  type AppointmentSource,
  type FollowUpSpecialization,
  type PaymentMethod,
  type ServiceLineInput,
  type VisitDraftInput,
} from "../journey.types";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONEY = /^(0|[1-9]\d{0,9})(\.\d{1,2})?$/;
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const INSIDE_CLINIC_STATES = [
  "ARRIVED",
  "WAITING",
  "WITH_DOCTOR",
  "AWAITING_PAYMENT",
  "READY_TO_RETURN_TO_DOCTOR",
  "READY_FOR_CHECKOUT",
] as const;
const APPOINTMENT_REQUEST_CANONICAL_VERSION = 1;
const ORTHODONTIC_CONTEXT_PURPOSE_SET = new Set<string>(ORTHODONTIC_CONTEXT_PURPOSES);

export class JourneyService {
  constructor(
    private readonly repository: KnexJourneyRepository,
    private readonly schedules: ScheduleService,
    private readonly now = () => new Date(),
  ) {}

  async listAppointments(context: AuthContext, input: Record<string, unknown>) {
    this.requireAny(context, [
      "appointments.view",
      "appointments.create",
      "visits.view",
    ]);
    const timezone = await this.timezone(context.clinic.id);
    const today = localDateAt(this.now(), timezone);
    const date =
      input.date === "today" || input.date === undefined
        ? today
        : this.date(input.date);
    const rangeStart =
      input.dateFrom === undefined ? date : this.date(input.dateFrom);
    const rangeEnd =
      input.dateTo === undefined ? rangeStart : this.date(input.dateTo);
    if (rangeEnd < rangeStart || this.dateDistance(rangeStart, rangeEnd) > 366)
      throw this.invalid("dateRange");
    if (
      this.receptionOnly(context) &&
      (rangeStart !== today || rangeEnd !== today)
    )
      throw new AppError(
        "Reception appointment operations are limited to today's clinic business date",
        403,
        "RECEPTION_APPOINTMENTS_TODAY_ONLY",
        { businessDate: today },
      );
    const range = {
      start: this.toUtc(`${rangeStart}T00:00`, timezone),
      end: this.toUtc(`${addLocalDays(rangeEnd, 1)}T00:00`, timezone),
    };
    let doctorId = this.optionalUuid(input.doctorId);
    const patientId = this.optionalUuid(input.patientId);
    const insideClinic = input.scope === "inside-clinic";
    const doctorWorkspace =
      context.roles.includes("DOCTOR") && !context.roles.includes("OWNER");
    const openDoctorVisits = input.scope === "doctor-open-visits";
    if (openDoctorVisits && !doctorWorkspace) throw new AppError("Doctor workspace required", 403, "AUTH_FORBIDDEN");
    if (
      doctorWorkspace ||
      (!context.permissions.includes("appointments.view") &&
        !context.permissions.includes("appointments.create"))
    ) {
      doctorId = await this.repository.doctorIdForUser(
        context.clinic.id,
        context.user.id,
      );
      if (!doctorId)
        throw new AppError(
          "Doctor profile is required",
          403,
          "DOCTOR_PROFILE_REQUIRED",
        );
    }
    const [rows, confirmationLeadHours] = await Promise.all([
      this.repository.listAppointments(
        context.clinic.id,
        range.start,
        range.end,
        {
          ...(doctorId ? { doctorId } : {}),
          ...(patientId ? { patientId } : {}),
          ...(insideClinic ? { journeyStates: [...INSIDE_CLINIC_STATES] } : {}),
          ...(openDoctorVisits ? { openDoctorVisits: true } : {}),
        },
      ),
      doctorWorkspace
        ? Promise.resolve(0)
        : this.repository.confirmationLeadHours(context.clinic.id),
    ]);
    const visible = rows
      .filter((row) =>
        context.branches.some((branch) => branch.id === row.branchId),
      )
      .map((row) => {
        const appointment = this.appointmentProjection(context, row);
        if (doctorWorkspace) return appointment;
        const confirmationDueAt = new Date(
          new Date(row.plannedStartAt).getTime() -
            confirmationLeadHours * 60 * 60_000,
        );
        const confirmationQueueBucket =
          row.communicationStatus === "CONFIRMED_BY_PATIENT"
            ? "NONE"
            : row.failedContactAttemptCount >= 3
              ? "EXHAUSTED"
              : confirmationDueAt.getTime() <= this.now().getTime()
                ? "ACTIONABLE"
                : "UPCOMING";
        return {
          ...appointment,
          confirmationLeadHours,
          confirmationDueAt,
          confirmationQueueBucket,
        };
      });
    const counts = Object.fromEntries(
      [
        "NOT_STARTED",
        "ARRIVED",
        "WAITING",
        "WITH_DOCTOR",
        "AWAITING_PAYMENT",
        "READY_TO_RETURN_TO_DOCTOR",
        "READY_FOR_CHECKOUT",
        "COMPLETED",
        "CANCELLED",
        "NO_SHOW",
        "LEFT_BEFORE_SEEN",
      ].map((state) => [
        state,
        visible.filter((row) => (row.outcome ?? row.journeyState) === state)
          .length,
      ]),
    );
    const doctors = new Map<
      string,
      {
        id: string;
        name: string;
        specialty: string | null;
        waiting: number;
        withDoctor: number;
        ready: number;
        completed: number;
        total: number;
      }
    >();
    for (const row of visible) {
      const summary = doctors.get(row.doctorId) ?? {
        id: row.doctorId,
        name: row.doctorName,
        specialty: row.doctorSpecialty,
        waiting: 0,
        withDoctor: 0,
        ready: 0,
        completed: 0,
        total: 0,
      };
      summary.total += 1;
      if (row.journeyState === "WAITING" && !row.outcome) summary.waiting += 1;
      if (row.journeyState === "WITH_DOCTOR" && !row.outcome)
        summary.withDoctor += 1;
      if (row.journeyState === "READY_FOR_CHECKOUT" && !row.outcome)
        summary.ready += 1;
      if (row.journeyState === "COMPLETED" && !row.outcome)
        summary.completed += 1;
      doctors.set(row.doctorId, summary);
    }
    return {
      date: rangeStart,
      dateFrom: rangeStart,
      dateTo: rangeEnd,
      items: visible,
      counts,
      doctors: [...doctors.values()],
    };
  }

  async listSlotExceptions(context: AuthContext) {
    this.requireAny(context, ["appointments.create", "appointments.check_in", "visits.edit"]);
    const doctorOnly = context.roles.includes("DOCTOR") && !context.roles.includes("OWNER");
    const doctorId = doctorOnly ? await this.repository.doctorIdForUser(context.clinic.id, context.user.id) : undefined;
    if (doctorOnly && !doctorId) throw this.notFound("DOCTOR_NOT_FOUND");
    return this.repository.listSlotExceptions(context.clinic.id, context.branches.map(branch => branch.id), doctorId,
      context.roles.includes("CALL_CENTER") ? context.user.id : undefined);
  }

  async requestSlotException(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "appointments.create");
    const taskId = this.uuid(input.followUpTaskId, "followUpTaskId");
    const key = this.idempotency(input.idempotencyKey);
    const startsLocal = this.localDateTime(input.startsLocal);
    const proposed = this.duration(input.proposedDurationMinutes);
    return this.repository.transaction(async repo => {
      const task = await repo.lockFollowUp(context.clinic.id, taskId);
      if (!task) throw this.notFound("FOLLOW_UP_NOT_FOUND");
      await this.assertTaskAccess(context, task, true);
      const retry = await repo.slotExceptionByKey(context.clinic.id, key);
      const start = this.toUtc(startsLocal, await this.timezone(context.clinic.id));
      if (retry) {
        if (retry.follow_up_task_id !== taskId || retry.proposed_duration !== proposed || new Date(retry.starts_at).getTime() !== start.getTime())
          throw this.conflict("IDEMPOTENCY_KEY_REUSED");
        return retry;
      }
      if (!["OPEN", "IN_PROGRESS"].includes(task.status)) throw this.conflict("FOLLOW_UP_NOT_BOOKABLE");
      const original = await this.bookingDuration(context, "TREATMENT_SESSION", { followUpTaskId: taskId }, task.preferred_doctor_id, task.branch_id, task.patient_id, repo);
      if (proposed >= original || start <= this.now()) throw this.invalid("proposedDurationMinutes");
      // The task lock serializes requests even when separate browser tabs use different keys.
      const active = await repo.activeSlotException(context.clinic.id, taskId, start, proposed);
      if (active) throw this.conflict("SLOT_EXCEPTION_ALREADY_REQUESTED");
      await this.assertBookable(context, task.patient_id, task.preferred_doctor_id, task.branch_id, startsLocal.slice(0, 10), start, new Date(start.getTime() + proposed * 60_000));
      return repo.createSlotException({ clinic_id: context.clinic.id, follow_up_task_id: taskId, branch_id: task.branch_id, patient_id: task.patient_id,
        doctor_id: task.preferred_doctor_id, plan_item_id: task.treatment_plan_item_id, plan_version: task.treatment_plan_version,
        original_duration: original, proposed_duration: proposed, starts_at: start, request_note: this.optionalText(input.note, 1000), requested_by: context.user.id, idempotency_key: key });
    });
  }

  async decideSlotException(context: AuthContext, id: string, input: Record<string, unknown>) {
    const method = this.oneOf(input.method, ["DOCTOR_ACCOUNT", "VERBAL", "PHONE", "IN_PERSON"] as const, "method");
    this.require(context, method === "DOCTOR_ACCOUNT" ? "visits.edit" : "appointments.check_in");
    const status = this.oneOf(input.decision, ["APPROVED", "REJECTED", "FULL_DURATION_REQUIRED"] as const, "decision");
    const expected = this.version(input.expectedVersion);
    const candidate = await this.repository.slotException(context.clinic.id, this.uuid(id, "id"));
    if (!candidate) throw this.notFound("SLOT_EXCEPTION_NOT_FOUND");
    this.assertBranch(context, candidate.branch_id);
    if (method === "DOCTOR_ACCOUNT") await this.assertAssignedDoctor(context, candidate.doctor_id);
    else if (input.doctorId !== candidate.doctor_id || input.doctorConfirmed !== true)
      throw this.invalid("doctorConfirmed");
    return this.repository.transaction(async repo => {
      const task = await repo.lockFollowUp(context.clinic.id, candidate.follow_up_task_id);
      const row = await repo.slotException(context.clinic.id, id, true);
      if (!row || row.version !== expected || row.status !== "PENDING_APPROVAL") throw this.conflict("SLOT_EXCEPTION_STALE");
      if (!task || !["OPEN", "IN_PROGRESS"].includes(task.status) || new Date(row.starts_at) <= this.now()) throw this.conflict("SLOT_EXCEPTION_STALE");
      const item = await repo.treatmentSessionItem(context.clinic.id, row.patient_id, row.plan_item_id);
      if (!item || item.version !== row.plan_version || !["PROPOSED", "IN_PROGRESS"].includes(item.status) || !["PLANNED", "IN_PROGRESS"].includes(item.execution_status)) throw this.conflict("TREATMENT_REQUEST_CHANGED");
      const duration = status === "APPROVED" ? this.duration(input.approvedDurationMinutes) : null;
      if (duration && duration > row.proposed_duration) throw this.invalid("approvedDurationMinutes");
      return repo.updateSlotException(context.clinic.id, id, { status, approved_duration: duration, decision_method: method,
        decision_note: this.requiredText(input.note, 1000), decided_by: context.user.id, decided_at: this.now() }, context.user.id);
    });
  }

  async availability(context: AuthContext, input: Record<string, unknown>) {
    this.requireAny(context, ["appointments.view", "appointments.create"]);
    const doctorId = this.uuid(input.doctorId, "doctorId");
    const branchId = this.branch(context, input.branchId);
    const date = this.date(input.date);
    const purpose = this.oneOf(input.purpose, APPOINTMENT_PURPOSES, "purpose") as AppointmentPurpose;
    const duration = await this.bookingDuration(context, purpose, input, doctorId, branchId);
    const working = await this.schedules.getWorkingIntervalsForBooking(
      context.clinic.id,
      doctorId,
      branchId,
      date,
    );
    const timezone = await this.timezone(context.clinic.id);
    const range = this.dayRange(date, timezone);
    const blocking = await this.repository.blockingAppointments(
      context.clinic.id,
      doctorId,
      range.start,
      range.end,
    );
    const free = this.subtract(
      working,
      blocking.map((row) => ({
        start: row.planned_start_at as Date,
        end: row.planned_end_at as Date,
      })),
    );
    const available = free.filter(
      (interval) =>
        interval.end.getTime() - interval.start.getTime() >= duration * 60_000,
    );
    return {
      date,
      timezone,
      durationMinutes: duration,
      shortIntervals: purpose === "TREATMENT_SESSION" ? free.filter(interval => interval.end.getTime() - interval.start.getTime() < duration * 60_000) : [],
      intervals: available.map((interval) => ({
        start: interval.start,
        end: interval.end,
      })),
    };
  }
  async nearestAvailability(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["appointments.view", "appointments.create"]);
    const timezone = await this.timezone(context.clinic.id);
    const branchId = this.branch(context, input.branchId);
    const fromDate = input.fromDate
      ? this.date(input.fromDate)
      : localDateAt(this.now(), timezone);
    const doctorId = this.optionalUuid(input.doctorId);
    const purpose = this.oneOf(input.purpose, APPOINTMENT_PURPOSES, "purpose") as AppointmentPurpose;
    const duration = await this.bookingDuration(context, purpose, input, doctorId, branchId);
    const slotStepMinutes = purpose === "TREATMENT_SESSION" ? 1 : purpose === "ORTHODONTIC_FOLLOW_UP" ? duration : 10;
    const lookahead =
      input.lookahead === undefined
        ? 14
        : this.integer(input.lookahead, "lookahead");
    if (![14, 30].includes(lookahead)) throw this.invalid("lookahead");
    const doctors = await this.repository.bookingDoctors(
      context.clinic.id,
      branchId,
      doctorId ?? undefined,
    );
    if (doctorId && doctors.length === 0)
      throw this.notFound("DOCTOR_NOT_FOUND");
    const slots: Array<{
      doctorId: string;
      doctorName: string;
      date: string;
      start: Date;
      end: Date;
    }> = [];
    for (let offset = 0; offset < lookahead && slots.length < 10; offset += 1) {
      const date = addLocalDays(fromDate, offset);
      const rows = await Promise.all(
        doctors.map(async (doctor) => {
          const working = await this.schedules.getWorkingIntervalsForBooking(
            context.clinic.id,
            doctor.id,
            branchId,
            date,
          );
          const range = this.dayRange(date, timezone);
          const blocking = await this.repository.blockingAppointments(
            context.clinic.id,
            doctor.id,
            range.start,
            range.end,
          );
          const free = this.subtract(
            working,
            blocking.map((row) => ({
              start: row.planned_start_at as Date,
              end: row.planned_end_at as Date,
            })),
          );
          const candidates: Array<{
            doctorId: string;
            doctorName: string;
            date: string;
            start: Date;
            end: Date;
          }> = [];
          for (const interval of free) {
            let cursor = new Date(
              Math.max(interval.start.getTime(), this.now().getTime()),
            );
            const slotStepMs = slotStepMinutes * 60_000;
            cursor = new Date(Math.ceil(cursor.getTime() / slotStepMs) * slotStepMs);
            while (
              cursor.getTime() + duration * 60_000 <= interval.end.getTime() &&
              candidates.length < 4
            ) {
              candidates.push({
                doctorId: doctor.id,
                doctorName: doctor.name,
                date,
                start: new Date(cursor),
                end: new Date(cursor.getTime() + duration * 60_000),
              });
              cursor = new Date(cursor.getTime() + slotStepMs);
            }
          }
          return candidates;
        }),
      );
      slots.push(
        ...rows
          .flat()
          .sort((a, b) => a.start.getTime() - b.start.getTime())
          .slice(0, 10 - slots.length),
      );
    }
    return {
      fromDate,
      lookahead,
      durationMinutes: duration,
      slots: slots
        .sort((a, b) => a.start.getTime() - b.start.getTime())
        .slice(0, 10),
    };
  }
  async setCommunication(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.communication.manage");
    const id = this.uuid(appointmentId, "appointmentId");
    const status = this.oneOf(
      input.status,
      [
        "NOT_CONTACTED",
        "CONFIRMED_BY_PATIENT",
        "NO_ANSWER",
        "RESCHEDULE_REQUESTED",
        "CANCEL_REQUESTED",
      ] as const,
      "status",
    );
    const note = this.optionalText(input.note, 2000);
    return this.repository.transaction(async (repo) => {
      const appointment = await repo.lockAppointment(context.clinic.id, id);
      if (!appointment) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, appointment.branch_id);
      return repo.setCommunication({
        clinic_id: context.clinic.id,
        appointment_id: id,
        status,
        note,
        updated_by: context.user.id,
        updated_at: this.now(),
      });
    });
  }

  async createAppointment(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.create");
    this.rejectUnexpected(input, [
      "branchId",
      "patientId",
      "doctorId",
      "startsLocal",
      "source",
      "purpose",
      "serviceId",
      "durationMinutes",
      "idempotencyKey",
      "followUpTaskId",
      "waitlistRequestId",
      "patientAgreed",
      "slotExceptionId",
    ]);
    const branchId = this.branch(context, input.branchId);
    const patientId = this.uuid(input.patientId, "patientId");
    const doctorId = this.uuid(input.doctorId, "doctorId");
    const startsLocal = this.localDateTime(input.startsLocal);
    const source = this.oneOf(
      input.source,
      APPOINTMENT_SOURCES,
      "source",
    ) as AppointmentSource;
    const purpose = this.oneOf(
      input.purpose,
      APPOINTMENT_PURPOSES,
      "purpose",
    ) as AppointmentPurpose;
    const serviceId = input.serviceId
      ? this.uuid(input.serviceId, "serviceId")
      : null;
    const timezone = await this.timezone(context.clinic.id);
    const start = this.toUtc(startsLocal, timezone);
    const key = this.idempotency(input.idempotencyKey);
    const followUpTaskId = input.followUpTaskId
      ? this.uuid(input.followUpTaskId, "followUpTaskId")
      : null;
    const waitlistRequestId = input.waitlistRequestId
      ? this.uuid(input.waitlistRequestId, "waitlistRequestId")
      : null;
    const patientAgreed = input.patientAgreed === true;
    const slotExceptionId = input.slotExceptionId
      ? this.uuid(input.slotExceptionId, "slotExceptionId")
      : null;
    type ReplayRecord = NonNullable<Awaited<ReturnType<KnexJourneyRepository["appointmentByIdempotency"]>>>;
    const requestFingerprint = (duration: number) => this.appointmentRequestFingerprint({
      clinicId: context.clinic.id,
      branchId,
      patientId,
      doctorId,
      start,
      duration,
      source,
      purpose,
      serviceId,
      followUpTaskId,
      waitlistRequestId,
      patientAgreed,
      slotExceptionId,
    });
    const retryProjection = (record: ReplayRecord) => {
      const appointment = record.appointment;
      if (appointment.patientId !== patientId || appointment.doctorId !== doctorId || appointment.branchId !== branchId || appointment.purpose !== purpose
        || new Date(appointment.plannedStartAt).getTime() !== start.getTime() || appointment.quotedServiceId !== serviceId || appointment.source !== source)
        throw this.conflict("IDEMPOTENCY_KEY_REUSED");
      if (record.requestFingerprint !== null) {
        if (record.requestCanonicalVersion !== APPOINTMENT_REQUEST_CANONICAL_VERSION
          || record.requestFingerprint !== requestFingerprint(Number(appointment.durationMinutes)))
          throw this.conflict("IDEMPOTENCY_KEY_REUSED");
      } else {
        // Historical rows do not contain enough command intent to prove that a
        // retry is identical, even when their persisted Appointment fields match.
        throw this.conflict("IDEMPOTENCY_KEY_REUSED");
      }
      return this.appointmentProjection(context, appointment);
    };
    const authorizedRetry = await this.repository.transaction(async (repo) => {
      const retry = await repo.appointmentByIdempotency(context.clinic.id, key);
      if (!retry) return null;
      await this.assertLiveAppointmentMutationAuthorization(repo, context, branchId, "appointments.create");
      return retryProjection(retry);
    });
    if (authorizedRetry) return authorizedRetry;
    const quotedService = serviceId
      ? await this.repository.serviceForBooking(context.clinic.id, serviceId)
      : null;
    if (serviceId && !quotedService) throw this.notFound("SERVICE_NOT_FOUND");
    const duration = await this.bookingDuration(context, purpose, input, doctorId, branchId, patientId);
    const fingerprint = requestFingerprint(duration);
    const end = new Date(start.getTime() + duration * 60_000);
    const localDate = startsLocal.slice(0, 10);
    const requestedTask = followUpTaskId
      ? await this.repository.followUpById(context.clinic.id, followUpTaskId)
      : null;
    const requestedWaitlist = waitlistRequestId
      ? await this.repository.waitlistById(context.clinic.id, waitlistRequestId)
      : null;
    if (followUpTaskId && !requestedTask)
      throw this.notFound("FOLLOW_UP_NOT_FOUND");
    if (waitlistRequestId && !requestedWaitlist)
      throw this.notFound("WAITLIST_NOT_FOUND");
    if (requestedTask) {
      await this.assertTaskAccess(context, requestedTask, true);
      if (
        requestedTask.patient_id !== patientId ||
        requestedTask.branch_id !== branchId
      )
        throw this.conflict("FOLLOW_UP_NOT_BOOKABLE");
      if (requestedTask.booking_purpose !== purpose)
        throw this.conflict("FOLLOW_UP_PURPOSE_MISMATCH");
      if (
        requestedTask.specialization === "ORTHODONTICS" &&
        requestedTask.preferred_doctor_id !== doctorId
      )
        throw this.conflict("ORTHODONTIC_DOCTOR_CONTINUITY_REQUIRED");
      if (!patientAgreed)
        throw this.conflict("FOLLOW_UP_PATIENT_AGREEMENT_REQUIRED");
    }
    if (requestedWaitlist) {
      this.require(context, "waitlist.manage");
      if (!patientAgreed)
        throw this.conflict("WAITLIST_PATIENT_AGREEMENT_REQUIRED");
      if (
        !["OPEN", "OFFERED"].includes(requestedWaitlist.status) ||
        requestedWaitlist.patient_id !== patientId ||
        requestedWaitlist.branch_id !== branchId ||
        requestedWaitlist.purpose !== purpose
      )
        throw this.conflict("WAITLIST_NOT_BOOKABLE");
      if (
        requestedWaitlist.required_doctor_id &&
        requestedWaitlist.required_doctor_id !== doctorId
      )
        throw this.conflict("WAITLIST_DOCTOR_REQUIRED");
      if (
        localDate < calendarDate(requestedWaitlist.desired_from) ||
        localDate > calendarDate(requestedWaitlist.desired_to)
      )
        throw this.conflict("WAITLIST_DATE_OUTSIDE_WINDOW");
    }
    await this.assertBookable(
      context,
      patientId,
      doctorId,
      branchId,
      localDate,
      start,
      end,
    );
    try {
      return await this.repository.transaction(async (repo) => {
        const retry = await repo.appointmentByIdempotency(context.clinic.id, key);
        if (retry) {
          await this.assertLiveAppointmentMutationAuthorization(repo, context, branchId, "appointments.create");
          return retryProjection(retry);
        }
        if (followUpTaskId) {
          const task = await repo.lockFollowUp(
            context.clinic.id,
            followUpTaskId,
          );
          if (!task) throw this.notFound("FOLLOW_UP_NOT_FOUND");
          await this.assertTaskAccess(context, task, true);
          if (purpose === "TREATMENT_SESSION") {
            const lockedDuration = await this.bookingDuration(context, purpose, input, doctorId, branchId, patientId, repo);
            if (lockedDuration !== duration) throw this.conflict("TREATMENT_REQUEST_CHANGED");
          }
          if (
            task.patient_id !== patientId ||
            task.branch_id !== branchId ||
            !["OPEN", "IN_PROGRESS"].includes(task.status)
          )
            throw this.conflict("FOLLOW_UP_NOT_BOOKABLE");
        }
        let waitlistVersion: number | null = null;
        if (waitlistRequestId) {
          const request = await repo.lockWaitlist(
            context.clinic.id,
            waitlistRequestId,
          );
          if (
            !request ||
            !["OPEN", "OFFERED"].includes(request.status) ||
            request.patient_id !== patientId ||
            request.branch_id !== branchId
          )
            throw this.conflict("WAITLIST_NOT_BOOKABLE");
          waitlistVersion = Number(request.version);
        }
        if (!await repo.lockBookableDoctor(context.clinic.id, doctorId, branchId)) {
          throw this.conflict("DOCTOR_NOT_AVAILABLE");
        }
        await this.assertLiveAppointmentMutationAuthorization(repo, context, branchId, "appointments.create");
        const serializedRetry = await repo.appointmentByIdempotency(context.clinic.id, key);
        if (serializedRetry) return retryProjection(serializedRetry);
        // The Doctor row is the shared scheduling resource lock. Revalidate the
        // committed availability only after acquiring it so a concurrent
        // schedule withdrawal or deactivation cannot race this booking.
        await this.assertBookable(
          context,
          patientId,
          doctorId,
          branchId,
          localDate,
          start,
          end,
        );
        const appointment = await repo.createAppointment({
          clinic_id: context.clinic.id,
          branch_id: branchId,
          patient_id: patientId,
          doctor_id: doctorId,
          planned_start_at: start,
          planned_end_at: end,
          planned_duration_minutes: duration,
          source,
          purpose,
          idempotency_key: key,
          request_canonical_version: APPOINTMENT_REQUEST_CANONICAL_VERSION,
          request_fingerprint: fingerprint,
          ...(purpose === "TREATMENT_SESSION" ? { treatment_request_id: followUpTaskId } : {}),
          created_by: context.user.id,
          ...(quotedService
            ? {
                quoted_service_id: quotedService.id,
                quoted_service_name: quotedService.name,
                quoted_amount: quotedService.reference_price,
                quoted_at: this.now(),
                quoted_by: context.user.id,
                quote_source: "SERVICE_CATALOG_REFERENCE",
              }
            : {}),
        });
        if (!appointment) throw this.conflict("APPOINTMENT_CREATE_FAILED");
        if (purpose === "TREATMENT_SESSION" && input.slotExceptionId) {
          await repo.updateSlotException(context.clinic.id, this.uuid(input.slotExceptionId, "slotExceptionId"),
            { status: "BOOKED", appointment_id: appointment.id }, context.user.id);
        }
        if (patientAgreed)
          await repo.setCommunication({
            clinic_id: context.clinic.id,
            appointment_id: appointment.id,
            status: "CONFIRMED_BY_PATIENT",
            note: "CONFIRMED_AT_BOOKING",
            updated_by: context.user.id,
            updated_at: this.now(),
          });
        if (followUpTaskId)
          await repo.completeFollowUp(
            context.clinic.id,
            followUpTaskId,
            context.user.id,
            appointment.id,
            this.now(),
          );
        if (waitlistRequestId && waitlistVersion !== null) {
          const completed = await repo.completeWaitlist(
            context.clinic.id,
            waitlistRequestId,
            waitlistVersion,
            context.user.id,
            appointment.id,
            this.now(),
          );
          if (!completed) throw this.conflict("WAITLIST_VERSION_CONFLICT");
        }
        return this.appointmentProjection(context, appointment);
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "constraint" in error &&
        String((error as { constraint?: string }).constraint) ===
          "appointments_idempotency_unique"
      ) {
        const winner = await this.repository.appointmentByIdempotency(
          context.clinic.id,
          key,
        );
        if (winner) return retryProjection(winner);
      }
      this.translateConstraint(error);
    }
  }

  async reschedule(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.reschedule");
    this.uuid(appointmentId, "appointmentId");
    const expected = this.version(input.expectedVersion);
    const branchId = this.branch(context, input.branchId);
    const doctorId = this.uuid(input.doctorId, "doctorId");
    const startsLocal = this.localDateTime(input.startsLocal);
    const reason = this.optionalText(input.reason, 500);
    const patientAgreed = input.patientAgreed === true;
    const timezone = await this.timezone(context.clinic.id);
    const start = this.toUtc(startsLocal, timezone);
    return this.repository.transaction(async (repo) => {
      const current = await repo.lockAppointment(
        context.clinic.id,
        appointmentId,
      );
      if (!current) throw this.notFound("APPOINTMENT_NOT_FOUND");
      if (!context.branches.some((branch) => branch.id === current.branch_id))
        throw this.notFound("APPOINTMENT_NOT_FOUND");
      if (current.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (current.outcome || current.journey_state !== "NOT_STARTED")
        throw this.conflict("APPOINTMENT_NOT_RESCHEDULABLE");
      const linkedTask = await repo.followUpByLinkedAppointment(
        context.clinic.id,
        appointmentId,
      );
      if (
        linkedTask &&
        (linkedTask.branch_id !== branchId ||
          linkedTask.booking_purpose !== current.purpose)
      )
        throw this.conflict("FOLLOW_UP_NOT_BOOKABLE");
      if (
        (linkedTask?.specialization === "ORTHODONTICS" || current.purpose === "TREATMENT_SESSION") &&
        linkedTask.preferred_doctor_id !== doctorId
      )
        throw this.conflict("ORTHODONTIC_DOCTOR_CONTINUITY_REQUIRED");
      const duration = Number(current.planned_duration_minutes);
      if (current.purpose === "TREATMENT_SESSION" && (!linkedTask || duration !== linkedTask.suggested_duration_minutes))
        throw this.conflict("SHORT_SESSION_RESCHEDULE_REQUIRES_NEW_APPROVAL");
      const end = new Date(start.getTime() + duration * 60_000);
      if (!await repo.lockBookableDoctor(context.clinic.id, doctorId, branchId)) {
        throw this.conflict("DOCTOR_NOT_AVAILABLE");
      }
      await this.assertLiveAppointmentMutationAuthorization(repo, context, branchId, "appointments.reschedule");
      await this.assertBookable(
        context,
        current.patient_id,
        doctorId,
        branchId,
        startsLocal.slice(0, 10),
        start,
        end,
        appointmentId,
      );
      try {
        const updated = await repo.updateAppointment(
          context.clinic.id,
          appointmentId,
          expected,
          {
            branch_id: branchId,
            doctor_id: doctorId,
            planned_start_at: start,
            planned_end_at: end,
            planned_duration_minutes: duration,
          },
          "RESCHEDULED",
          context.user.id,
          {
            oldDoctorId: current.doctor_id,
            newDoctorId: doctorId,
            oldStartAt: current.planned_start_at,
            newStartAt: start,
            reason,
          },
        );
        if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        await repo.setCommunication({
          clinic_id: context.clinic.id,
          appointment_id: appointmentId,
          status: patientAgreed ? "CONFIRMED_BY_PATIENT" : "NOT_CONTACTED",
          note: patientAgreed
            ? "CONFIRMED_AT_RESCHEDULE"
            : "INTERNAL_RESCHEDULE_REQUIRES_CONFIRMATION",
          updated_by: context.user.id,
          updated_at: this.now(),
        });
        return this.appointmentProjection(context, updated);
      } catch (error) {
        this.translateConstraint(error);
      }
    });
  }

  async cancel(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.cancel");
    return this.outcome(context, id, input, "CANCELLED");
  }
  async noShow(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.mark_no_show");
    return this.outcome(context, id, input, "NO_SHOW");
  }
  async correctOutcome(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.outcome.correct");
    const appointmentId = this.uuid(id, "appointmentId");
    const expected = this.version(input.expectedVersion);
    const reason = this.requiredText(input.reason, 1000);
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, appointmentId);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (!(["CANCELLED", "NO_SHOW"] as const).includes(row.outcome))
        throw this.conflict("APPOINTMENT_OUTCOME_NOT_CORRECTABLE");
      if (row.version !== expected || row.journey_state !== "NOT_STARTED")
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (new Date(row.planned_end_at).getTime() <= this.now().getTime())
        throw this.conflict("APPOINTMENT_SLOT_NO_LONGER_RESTORABLE");
      const timezone = await this.timezone(context.clinic.id);
      if (!await repo.lockBookableDoctor(context.clinic.id, row.doctor_id, row.branch_id)) {
        throw this.conflict("DOCTOR_NOT_AVAILABLE");
      }
      await this.assertLiveAppointmentMutationAuthorization(repo, context, row.branch_id, "appointments.outcome.correct");
      await this.assertBookable(
        context,
        row.patient_id,
        row.doctor_id,
        row.branch_id,
        localDateAt(new Date(row.planned_start_at), timezone),
        new Date(row.planned_start_at),
        new Date(row.planned_end_at),
        appointmentId,
      );
      await repo.cancelOutcomeRecoveryTasks(
        context.clinic.id,
        appointmentId,
        context.user.id,
        this.now(),
      );
      try {
        const updated = await repo.correctAppointmentOutcome(
          context.clinic.id,
          row,
          reason,
          context.user.id,
          this.now(),
        );
        if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        return updated;
      } catch (error) {
        if ((error as { code?: string }).code === "23P01")
          throw this.conflict("APPOINTMENT_TIME_CONFLICT");
        throw error;
      }
    });
  }
  async checkIn(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.check_in");
    const appointmentId = this.uuid(id, "appointmentId");
    const expected = this.version(input.expectedVersion);
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, appointmentId);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (row.outcome) throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      if (row.journey_state === "ARRIVED") {
        const existing = await repo.appointment(
          context.clinic.id,
          appointmentId,
        );
        if (!existing) throw this.notFound("APPOINTMENT_NOT_FOUND");
        return existing;
      }
      if (row.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (row.journey_state !== "NOT_STARTED")
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      const issuance = await repo.issuePatientFileNumber(
        context.clinic.id,
        row.patient_id,
        context.user.id,
        this.now(),
      );
      if (!issuance) throw this.conflict("PATIENT_FILE_ISSUANCE_FAILED");
      if (["DENTAL_EXAM", "ORTHODONTIC_EXAM"].includes(row.purpose)) {
        const existingExam = await repo.initialExaminationForPatient(
          context.clinic.id,
          row.patient_id,
        );
        if (!existingExam) {
          if (input.initialExamHistoryDecision === undefined)
            throw this.conflict("INITIAL_EXAM_HISTORY_DECISION_REQUIRED");
          const decision = this.oneOf(
            input.initialExamHistoryDecision,
            ["NO_PRIOR_COMPLETED_EXAM", "PRIOR_COMPLETED_EXAM"] as const,
            "initialExamHistoryDecision",
          );
          await repo.prepareInitialExamination({
            clinicId: context.clinic.id,
            patientId: row.patient_id,
            appointmentId,
            examKind: row.purpose,
            decision,
            actor: context.user.id,
            now: this.now(),
          });
        }
      }
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointmentId,
        expected,
        { journey_state: "ARRIVED" },
        "CHECKED_IN",
        context.user.id,
        {
          fromState: "NOT_STARTED",
          toState: "ARRIVED",
          fileNumberIssued: issuance.issued,
        },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (row.purpose === "ORTHODONTIC_FOLLOW_UP") {
        const timezone = await this.timezone(context.clinic.id);
        await repo.triggerAttendanceInstallment({
          clinicId: context.clinic.id,
          patientId: row.patient_id,
          appointmentId,
          actor: context.user.id,
          dueDate: localDateAt(this.now(), timezone),
          now: this.now(),
        });
      }
      return updated;
    });
  }
  async markWaiting(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.mark_waiting");
    const appointmentId = this.uuid(id, "appointmentId"),
      expected = this.version(input.expectedVersion);
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, appointmentId);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (
        row.version !== expected ||
        row.outcome ||
        row.journey_state !== "ARRIVED"
      )
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      if (["DENTAL_EXAM", "ORTHODONTIC_EXAM"].includes(row.purpose)) {
        const exam = await repo.initialExaminationState(
          context.clinic.id,
          appointmentId,
        );
        if (exam && cents(exam.remaining) > 0n)
          throw this.conflict("INITIAL_EXAM_PAYMENT_REQUIRED");
      }
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointmentId,
        expected,
        { journey_state: "WAITING" },
        "WAITING",
        context.user.id,
        { fromState: "ARRIVED", toState: "WAITING" },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      return updated;
    });
  }
  async markLeftBeforeSeen(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "appointments.mark_left_before_seen");
    const appointmentId = this.uuid(id, "appointmentId");
    const expected = this.version(input.expectedVersion);
    const reason = this.oneOf(
      input.reason,
      [
        "DOCTOR_DELAY",
        "CANNOT_WAIT",
        "PATIENT_EMERGENCY",
        "PATIENT_REQUEST",
        "BOOKING_ISSUE",
        "OTHER",
      ] as const,
      "reason",
    );
    const note = this.optionalText(input.note, 1000);
    if (reason === "OTHER" && !note) throw this.invalid("note");
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, appointmentId);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (row.outcome === "LEFT_BEFORE_SEEN")
        return repo.appointment(context.clinic.id, appointmentId);
      if (row.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (row.outcome || !["ARRIVED", "WAITING"].includes(row.journey_state))
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      const now = this.now();
      const arrivedAt = await repo.appointmentArrivalAt(
        context.clinic.id,
        appointmentId,
      );
      if (!arrivedAt) throw this.conflict("APPOINTMENT_ARRIVAL_REQUIRED");
      const waitingDurationMinutes = Math.max(
        0,
        Math.floor((now.getTime() - new Date(arrivedAt).getTime()) / 60_000),
      );
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointmentId,
        expected,
        {
          outcome: "LEFT_BEFORE_SEEN",
          left_at: now,
          left_by: context.user.id,
          left_reason: reason,
          left_note: note,
          waiting_duration_minutes: waitingDurationMinutes,
        },
        "LEFT_BEFORE_SEEN",
        context.user.id,
        { fromState: row.journey_state, toState: row.journey_state, reason },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (reason === "DOCTOR_DELAY") {
        const timezone = await this.timezone(context.clinic.id);
        const specialization =
          row.purpose === "ORTHODONTIC_FOLLOW_UP"
            ? "ORTHODONTICS"
            : "PROSTHODONTICS_OTHER";
        const orthodonticCase =
          specialization === "ORTHODONTICS"
            ? await repo.activeOrthodonticCase(
                context.clinic.id,
                row.patient_id,
              )
            : null;
        const assigned = await repo.eligiblePrimaryAssignee(
          context.clinic.id,
          row.branch_id,
          specialization,
        );
        await repo.createLeftBeforeSeenFollowUp({
          clinic_id: context.clinic.id,
          branch_id: row.branch_id,
          patient_id: row.patient_id,
          source_visit_id: null,
          source_appointment_id: appointmentId,
          preferred_doctor_id:
            orthodonticCase?.responsible_doctor_id ?? row.doctor_id,
          orthodontic_case_id: orthodonticCase?.id ?? null,
          assigned_employee_id: assigned?.employee_id ?? null,
          due_date: localDateAt(now, timezone),
          reason: "المريض غادر قبل الكشف بسبب تأخر الطبيب — تواصل لإعادة الحجز",
          reason_type: "LEFT_BEFORE_SEEN",
          specialization,
          booking_purpose: row.purpose,
          preferred_time_minutes: await repo.appointmentLocalTimeMinutes(
            context.clinic.id,
            appointmentId,
          ),
          request_source: "LEFT_BEFORE_SEEN",
          suggested_duration_minutes: row.planned_duration_minutes,
          status: "OPEN",
          created_by: context.user.id,
        });
      }
      return updated;
    });
  }

  async startVisit(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.start");
    this.uuid(appointmentId, "appointmentId");
    const expected = this.version(input.expectedVersion);
    if (typeof input.healthHistoryChanged !== "boolean")
      throw this.invalid("healthHistoryChanged");
    const healthHistoryChanged = input.healthHistoryChanged;
    const healthHistoryVersion = this.positiveVersion(
      input.medicalHistoryVersion,
      "medicalHistoryVersion",
    );
    return this.repository.transaction(async (repo) => {
      const current = await repo.lockAuthorizedDoctorAppointmentMutation(
        context.clinic.id,
        appointmentId,
        context.user.id,
        [["visits.start"]],
      );
      if (!current) throw this.notFound("APPOINTMENT_NOT_FOUND");
      const existing = await repo.visitByAppointment(
        context.clinic.id,
        appointmentId,
      );
      if (current.purpose === "ORTHODONTIC_FOLLOW_UP") {
        // Share the responsible-Doctor -> case lock order with case transitions.
        // A terminal historical case must not acquire/resume a new open visit.
        const caseForStart = await repo.lockOrthodonticCaseForVisit(context.clinic.id, current.patient_id);
        if (caseForStart && (caseForStart.status !== "ACTIVE"
          || caseForStart.responsible_doctor_id !== current.doctor_id
          || caseForStart.origin_branch_id !== current.branch_id)) {
          throw this.conflict("ORTHODONTIC_CASE_REQUIRED");
        }
      }
      if (existing && current.journey_state === "WITH_DOCTOR")
        return this.visitProjection(context, existing);
      if (current.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      await repo.lockDoctorConsultation(context.clinic.id, current.doctor_id);
      const occupied = await repo.activeDoctorConsultation(
        context.clinic.id,
        current.doctor_id,
        appointmentId,
      );
      if (occupied)
        throw new AppError(
          "The Doctor already has an active consultation",
          409,
          "DOCTOR_ALREADY_IN_CONSULTATION",
        );
      if (
        existing &&
        existing.status === "DRAFT" &&
        current.journey_state === "READY_TO_RETURN_TO_DOCTOR"
      ) {
        const resumed = await repo.updateAppointment(
          context.clinic.id,
          appointmentId,
          expected,
          { journey_state: "WITH_DOCTOR" },
          "VISIT_RETURNED_FROM_CASHIER",
          context.user.id,
          { fromState: "READY_TO_RETURN_TO_DOCTOR", toState: "WITH_DOCTOR" },
        );
        if (!resumed) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        return this.visitProjection(context, existing);
      }
      if (current.outcome || current.journey_state !== "WAITING")
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      if (["DENTAL_EXAM", "ORTHODONTIC_EXAM"].includes(current.purpose)) {
        const exam = await repo.initialExaminationState(
          context.clinic.id,
          appointmentId,
        );
        if (exam && cents(exam.remaining) > 0n)
          throw this.conflict("INITIAL_EXAM_PAYMENT_REQUIRED");
      }
      const medical = await repo.medicalSafetySnapshot(
        context.clinic.id,
        current.patient_id,
      );
      if (!medical) throw this.conflict("MEDICAL_HISTORY_REQUIRED");
      if (Number(medical.version) !== healthHistoryVersion)
        throw this.conflict("MEDICAL_HISTORY_STALE");
      const visit = await repo.startVisit(
        {
          id: current.id,
          clinicId: current.clinic_id,
          branchId: current.branch_id,
          patientId: current.patient_id,
          doctorId: current.doctor_id,
        },
        context.user.id,
        this.now(),
        healthHistoryChanged,
        healthHistoryVersion,
      );
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointmentId,
        expected,
        { journey_state: "WITH_DOCTOR" },
        "VISIT_STARTED",
        context.user.id,
        { fromState: "WAITING", toState: "WITH_DOCTOR" },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      return this.visitProjection(context, visit);
    });
  }
  async sendVisitToCashier(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.edit");
    const expectedVisit = this.version(input.expectedVisitVersion);
    const expectedAppointment = this.version(input.expectedAppointmentVersion);
    return this.repository.transaction(async (repo) => {
      const visit = await repo.lockAuthorizedDoctorVisitMutation(
        context.clinic.id,
        this.uuid(visitId, "visitId"),
        context.user.id,
        [["visits.edit"]],
      );
      if (!visit) throw this.notFound("VISIT_NOT_FOUND");
      const appointment = await repo.lockAppointment(
        context.clinic.id,
        visit.appointment_id,
      );
      if (!appointment) throw this.notFound("APPOINTMENT_NOT_FOUND");
      if (
        visit.status === "DRAFT" &&
        appointment.journey_state === "AWAITING_PAYMENT"
      )
        return this.cashierHandoffProjection(
          context,
          await repo.appointment(context.clinic.id, appointment.id),
          await repo.visitById(context.clinic.id, visitId),
        );
      if (visit.status !== "DRAFT" || Number(visit.version) !== expectedVisit)
        throw this.conflict("VISIT_VERSION_CONFLICT");
      if (
        Number(appointment.version) !== expectedAppointment ||
        appointment.journey_state !== "WITH_DOCTOR"
      )
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      const amount = await repo.cashierPayableAmount(
        context.clinic.id,
        visit.patient_id,
        appointment.id,
      );
      if (cents(amount) <= 0n)
        throw this.conflict("CASHIER_PAYMENT_SOURCE_REQUIRED");
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointment.id,
        expectedAppointment,
        { journey_state: "AWAITING_PAYMENT" },
        "VISIT_SENT_TO_CASHIER",
        context.user.id,
        { fromState: "WITH_DOCTOR", toState: "AWAITING_PAYMENT", amount },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      return this.cashierHandoffProjection(
        context,
        await repo.appointment(context.clinic.id, appointment.id),
        await repo.visitById(context.clinic.id, visitId),
      );
    });
  }
  async confirmCashierPayment(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "payments.create");
    const expectedAppointment = this.version(input.expectedAppointmentVersion);
    return this.repository.transaction(async (repo) => {
      const appointment = await repo.lockAppointment(
        context.clinic.id,
        this.uuid(appointmentId, "appointmentId"),
      );
      if (!appointment) throw this.notFound("APPOINTMENT_NOT_FOUND");
      const visit = await repo.visitByAppointment(
        context.clinic.id,
        appointment.id,
      );
      if (!visit) throw this.notFound("VISIT_NOT_FOUND");
      this.assertBranch(context, appointment.branch_id);
      if (
        visit.status === "DRAFT" &&
        appointment.journey_state === "READY_TO_RETURN_TO_DOCTOR"
      )
        return repo.appointment(context.clinic.id, appointment.id);
      if (
        visit.status !== "DRAFT" ||
        Number(appointment.version) !== expectedAppointment ||
        appointment.journey_state !== "AWAITING_PAYMENT"
      )
        throw this.conflict("CASHIER_PAYMENT_INVALID_STATE");
      const remaining = await repo.cashierPayableAmount(
        context.clinic.id,
        visit.patientId,
        appointment.id,
      );
      if (cents(remaining) > 0n)
        throw this.conflict("CASHIER_PAYMENT_STILL_DUE");
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointment.id,
        expectedAppointment,
        { journey_state: "READY_TO_RETURN_TO_DOCTOR" },
        "CASHIER_PAYMENT_CONFIRMED",
        context.user.id,
        { fromState: "AWAITING_PAYMENT", toState: "READY_TO_RETURN_TO_DOCTOR" },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      return repo.appointment(context.clinic.id, appointment.id);
    });
  }
  async getVisit(context: AuthContext, appointmentId: string) {
    this.requireAny(context, ["visits.view", "clinical.visit.view"]);
    const visit = await this.repository.visitByAppointment(
      context.clinic.id,
      this.uuid(appointmentId, "appointmentId"),
    );
    if (!visit) throw this.notFound("VISIT_NOT_FOUND");
    this.assertBranch(context, visit.branchId);
    if (context.roles.includes("DOCTOR") && !context.roles.includes("OWNER")) {
      await this.assertAssignedDoctor(context, visit.doctorId);
    }
    return this.visitProjection(context, visit);
  }
  async orthodonticFiles(context: AuthContext, input: Record<string, unknown>) {
    this.requireAny(context, ["visits.view", "clinical.visit.view"]);
    const branchIds = input.branchId
      ? [this.branch(context, input.branchId)]
      : context.branches.map((branch) => branch.id);
    const doctorId = await this.repository.doctorIdForUser(
      context.clinic.id,
      context.user.id,
    );
    if (!doctorId)
      throw new AppError(
        "Doctor profile is required",
        403,
        "DOCTOR_PROFILE_REQUIRED",
      );
    if (input.scope === "all") {
      const search = input.search
        ? (this.optionalText(input.search, 120) ?? undefined)
        : undefined;
      const status = input.status
        ? this.oneOf(
            input.status,
            ["ACTIVE", "COMPLETED", "CANCELLED"] as const,
            "status",
          )
        : undefined;
      const stage = input.stage
        ? (this.optionalText(input.stage, 160) ?? undefined)
        : undefined;
      const rows = await this.repository.orthodonticCasesForDoctor(
        context.clinic.id,
        doctorId,
        branchIds,
        { search, status, stage },
      );
      return {
        scope: "all",
        items: rows.map((row: any) => {
          const pendingDiagnosticCount = Number(row.pending_diagnostic_count ?? 0);
          const waitingReviewCount = Number(row.waiting_review_count ?? 0);
          const nextAction = waitingReviewCount > 0
            ? "مراجعة نتيجة الأشعة"
            : pendingDiagnosticCount > 0
              ? "استلام أو ربط نتيجة الأشعة"
              : !row.has_current_proposal
                ? "استكمال التقييم ومقترح العلاج"
                : row.next_appointment_at
                  ? "متابعة محجوزة"
                  : "تحديد الخطوة التالية";
          return ({
          caseId: row.case_id,
          appointmentId: row.appointment_id,
          patientId: row.patient_id,
          patientName: row.patient_name,
          fileNumber: row.file_number,
          clinicalStage: row.clinical_stage,
          status: row.status,
          actualStartDate: row.actual_start_date
            ? calendarDate(row.actual_start_date)
            : null,
          nextAppointmentAt: row.next_appointment_at,
          lastFollowUpAt: row.last_follow_up_at,
          pendingDiagnosticCount,
          waitingReviewCount,
          nextAction,
        });}),
      };
    }
    const timezone = await this.timezone(context.clinic.id);
    const date =
      input.date === undefined
        ? localDateAt(this.now(), timezone)
        : this.date(input.date);
    const range = this.dayRange(date, timezone);
    const rows = await this.repository.orthodonticFilesToday(
      context.clinic.id,
      doctorId,
      branchIds,
      range.start,
      range.end,
    );
    return {
      date,
      items: rows.map((row: any) => ({
        appointmentId: row.appointment_id,
        patientId: row.patient_id,
        patientName: row.patient_name,
        fileNumber: row.file_number,
        plannedStartAt: row.planned_start_at,
        purpose: row.purpose,
        journeyState: row.journey_state,
        outcome: row.outcome,
        version: Number(row.version),
        caseId: row.case_id,
        hasActiveCase: Boolean(row.case_id),
        lastFollowUpAt: row.last_follow_up_at,
      })),
    };
  }
  async orthodonticWorkspace(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, [
      "patients.view_clinical",
      "clinical.visit.view",
      "visits.view",
    ]);
    const id = this.uuid(appointmentId, "appointmentId");
    const ownerRead =
      context.roles.includes("OWNER") &&
      context.permissions.includes("patients.view_clinical");
    const doctorId = ownerRead
      ? null
      : await this.repository.doctorIdForUser(
          context.clinic.id,
          context.user.id,
        );
    if (!ownerRead && !doctorId)
      throw new AppError(
        "Doctor profile is required",
        403,
        "DOCTOR_PROFILE_REQUIRED",
      );
    const limit =
      input.limit === undefined ? 10 : this.integer(input.limit, "limit");
    const page =
      input.page === undefined ? 1 : this.integer(input.page, "page");
    if (limit < 1 || limit > 50 || page < 1) throw this.invalid("pagination");
    const canReadDiagnosticDocuments =
      context.permissions.includes("patients.view_clinical") &&
      context.permissions.includes("patient_documents.list") &&
      context.permissions.includes("patient_documents.download_clinical");
    const data = await this.repository.orthodonticWorkspace(
      context.clinic.id,
      id,
      limit,
      (page - 1) * limit,
      canReadDiagnosticDocuments,
    );
    if (
      !data ||
      !ORTHODONTIC_CONTEXT_PURPOSE_SET.has(data.appointment.purpose)
    )
      throw this.notFound("ORTHODONTIC_WORKSPACE_NOT_FOUND");
    this.assertBranch(context, data.appointment.branch_id);
    if (
      !ownerRead &&
      (data.appointment.doctor_id !== doctorId ||
        (data.orthodonticCase &&
          data.orthodonticCase.responsible_doctor_id !== doctorId))
    )
      throw new AppError(
        "Only the responsible Doctor can view this orthodontic file",
        403,
        "ORTHODONTIC_CASE_DOCTOR_MISMATCH",
      );
    const currentVisit = await this.repository.visitByAppointment(
      context.clinic.id,
      id,
    );
    return this.orthodonticProjection(
      {
        ...data,
        contextCanReadDiagnosticDocuments: canReadDiagnosticDocuments,
      },
      currentVisit ? this.visitProjection(context, currentVisit) : null,
      page,
      limit,
    );
  }
  async createOrthodonticCase(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["clinical.visit.edit", "visits.edit"]);
    this.rejectUnexpected(input, [
      "diagnosisSummary",
      "actualStartDate",
      "clinicalStage",
      "estimatedDurationMonths",
    ]);
    const id = this.uuid(appointmentId, "appointmentId");
    const diagnosisSummary = this.requiredText(input.diagnosisSummary, 5000);
    const actualStartDate = input.actualStartDate
      ? this.date(input.actualStartDate)
      : null;
    const clinicalStage = this.optionalText(input.clinicalStage, 160);
    const estimatedDurationMonths =
      input.estimatedDurationMonths == null ||
      input.estimatedDurationMonths === ""
        ? null
        : this.integer(
            input.estimatedDurationMonths,
            "estimatedDurationMonths",
          );
    if (
      estimatedDurationMonths !== null &&
      (estimatedDurationMonths < 1 || estimatedDurationMonths > 120)
    )
      throw this.invalid("estimatedDurationMonths");
    return this.repository.transaction(async (repo) => {
      const appointment = await repo.lockAuthorizedDoctorAppointmentMutation(
        context.clinic.id,
        id,
        context.user.id,
        [["clinical.visit.edit", "visits.edit"]],
      );
      if (
        !appointment ||
        !ORTHODONTIC_CONTEXT_PURPOSE_SET.has(appointment.purpose)
      )
        throw this.notFound("ORTHODONTIC_WORKSPACE_NOT_FOUND");
      const orthodonticCase = await repo.createOrthodonticCase({
        sourceAppointmentId: appointment.id,
        clinic_id: context.clinic.id,
        patient_id: appointment.patient_id,
        origin_branch_id: appointment.branch_id,
        responsible_doctor_id: appointment.doctor_id,
        diagnosis_summary: diagnosisSummary,
        actual_start_date: actualStartDate,
        clinical_stage: clinicalStage,
        estimated_duration_months: estimatedDurationMonths,
        clinical_progress_status: "PREPARATION",
        created_by: context.user.id,
      });
      if (orthodonticCase.origin_branch_id !== appointment.branch_id)
        throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
      if (orthodonticCase.responsible_doctor_id !== appointment.doctor_id)
        throw new AppError(
          "The orthodontic case belongs to another Doctor",
          403,
          "ORTHODONTIC_CASE_DOCTOR_MISMATCH",
        );
      const { source_visit_id, ...publicCase } = orthodonticCase;
      return publicCase;
    });
  }
  async requestOrthodonticDiagnostic(context:AuthContext,appointmentId:string,input:Record<string,unknown>){
    this.requireAny(context,["clinical.visit.edit","visits.edit"]);
    this.require(context,"patients.view_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","requestedStudy","clinicalReason"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const requestedStudy=this.requiredText(input.requestedStudy,160);
    const clinicalReason=this.requiredText(input.clinicalReason,5000);
    return this.repository.transaction(async(repo)=>{
      const {appointment,orthodonticCase}=await this.orthodonticMutationTarget(repo,context,appointmentId,expectedCaseVersion,[["clinical.visit.edit","visits.edit"]]);
      const created=await repo.createOrthodonticDiagnosticRequest({clinicId:context.clinic.id,caseId:orthodonticCase.id,expectedCaseVersion,doctorId:appointment.doctor_id,actorUserId:context.user.id,requestedStudy,clinicalReason,now:this.now()});
      if(!created)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return this.diagnosticProjection(created.request,created.caseVersion);
    });
  }
  async linkOrthodonticDiagnosticResult(context:AuthContext,appointmentId:string,requestId:string,input:Record<string,unknown>){
    this.require(context,"patient_documents.upload_clinical");
    this.require(context,"patient_documents.list");
    this.require(context,"patient_documents.download_clinical");
    this.require(context,"patients.view_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","attachmentId"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const request=this.uuid(requestId,"requestId");
    const attachmentId=this.uuid(input.attachmentId,"attachmentId");
    return this.repository.transaction(async(repo)=>{
      const {appointment,orthodonticCase}=await this.orthodonticDocumentLinkTarget(repo,context,appointmentId,expectedCaseVersion);
      const diagnostic=await repo.diagnosticRequestForCase(context.clinic.id,orthodonticCase.id,request,true);
      if(!diagnostic)throw this.notFound("ORTHODONTIC_DIAGNOSTIC_NOT_FOUND");
      if(diagnostic.status==="REVIEWED"){
        const stillAvailable=await repo.availableDiagnosticResultForRequest(context.clinic.id,orthodonticCase.id,request,appointment.patient_id,appointment.branch_id,true);
        if(stillAvailable)throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_STATE_CONFLICT");
      }else if(!["REQUESTED","RESULT_ATTACHED"].includes(diagnostic.status))throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_STATE_CONFLICT");
      const attachment=await repo.diagnosticAttachmentForCase(context.clinic.id,appointment.patient_id,orthodonticCase.id,appointment.branch_id,attachmentId,true);
      if(!attachment)throw this.notFound("ORTHODONTIC_DIAGNOSTIC_ATTACHMENT_NOT_FOUND");
      const linked=await repo.linkOrthodonticDiagnosticResult({clinicId:context.clinic.id,caseId:orthodonticCase.id,requestId:request,attachmentId,expectedCaseVersion,actorUserId:context.user.id,now:this.now()});
      if(!linked)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return {id:linked.result.id,requestId:request,attachmentId,caseVersion:linked.caseVersion};
    });
  }
  async recordOrthodonticPaperDiagnosticResult(context:AuthContext,appointmentId:string,requestId:string,input:Record<string,unknown>){
    this.requireAny(context,["clinical.visit.edit","visits.edit"]);
    this.require(context,"patients.view_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","title","documentDate","note"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const request=this.uuid(requestId,"requestId");
    const title=this.requiredText(input.title,180);
    const documentDate=input.documentDate==null||input.documentDate===""?null:this.date(input.documentDate);
    const note=this.optionalText(input.note,2000);
    return this.repository.transaction(async(repo)=>{
      const {orthodonticCase}=await this.orthodonticMutationTarget(repo,context,appointmentId,expectedCaseVersion,[["clinical.visit.edit","visits.edit"]]);
      const diagnostic=await repo.diagnosticRequestForCase(context.clinic.id,orthodonticCase.id,request,true);
      if(!diagnostic)throw this.notFound("ORTHODONTIC_DIAGNOSTIC_NOT_FOUND");
      if(!["REQUESTED","RESULT_ATTACHED"].includes(diagnostic.status))throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_STATE_CONFLICT");
      const created=await repo.createOrthodonticPaperDiagnosticResult({clinicId:context.clinic.id,caseId:orthodonticCase.id,requestId:request,expectedCaseVersion,title,documentDate,note,actorUserId:context.user.id,now:this.now()});
      if(!created)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return {id:created.result.id,requestId:request,evidenceKind:"PAPER" as const,title:created.result.title,documentDate:created.result.document_date?calendarDate(created.result.document_date):null,note:created.result.note??null,receivedAt:created.result.received_at,caseVersion:created.caseVersion};
    });
  }
  async reviewOrthodonticDiagnostic(context:AuthContext,appointmentId:string,requestId:string,input:Record<string,unknown>){
    this.requireAny(context,["clinical.visit.edit","visits.edit"]);
    this.require(context,"patients.view_clinical");
    this.require(context,"patient_documents.list");
    this.require(context,"patient_documents.download_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","findings"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const request=this.uuid(requestId,"requestId");
    const findings=this.requiredText(input.findings,10000);
    try{return await this.repository.transaction(async(repo)=>{
      const {appointment,orthodonticCase}=await this.orthodonticMutationTarget(repo,context,appointmentId,expectedCaseVersion,[["clinical.visit.edit","visits.edit"]]);
      const diagnostic=await repo.diagnosticRequestForCase(context.clinic.id,orthodonticCase.id,request,true);
      if(!diagnostic)throw this.notFound("ORTHODONTIC_DIAGNOSTIC_NOT_FOUND");
      if(diagnostic.status!=="RESULT_ATTACHED")throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED");
      const availableResult=await repo.availableDiagnosticResultForRequest(context.clinic.id,orthodonticCase.id,request,appointment.patient_id,appointment.branch_id,true);
      if(!availableResult)throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED");
      const reviewed=await repo.reviewOrthodonticDiagnostic({clinicId:context.clinic.id,caseId:orthodonticCase.id,requestId:request,expectedCaseVersion,doctorId:appointment.doctor_id,actorUserId:context.user.id,findings,now:this.now()});
      if(!reviewed)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return this.diagnosticProjection({...reviewed.request,has_available_result:true},reviewed.caseVersion);
    });}catch(error){if((error as {code?:string}).code==="ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED")throw this.conflict("ORTHODONTIC_DIAGNOSTIC_RESULT_REQUIRED");throw error;}
  }
  async proposeOrthodonticTreatment(context:AuthContext,appointmentId:string,input:Record<string,unknown>){
    this.requireAny(context,["clinical.visit.edit","visits.edit"]);
    this.require(context,"patients.view_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","proposedTreatment","expectedDurationMonths","followUpIntervalDays","followUpDurationMinutes"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const proposedTreatment=this.requiredText(input.proposedTreatment,10000);
    const expectedDurationMonths=this.integer(input.expectedDurationMonths,"expectedDurationMonths");
    const followUpIntervalDays=this.integer(input.followUpIntervalDays,"followUpIntervalDays");
    const followUpDurationMinutes=this.integer(input.followUpDurationMinutes,"followUpDurationMinutes");
    if(expectedDurationMonths<1||expectedDurationMonths>120)throw this.invalid("expectedDurationMonths");
    if(followUpIntervalDays<1||followUpIntervalDays>365)throw this.invalid("followUpIntervalDays");
    if(followUpDurationMinutes<5||followUpDurationMinutes>480)throw this.invalid("followUpDurationMinutes");
    return this.repository.transaction(async(repo)=>{
      const {appointment,orthodonticCase}=await this.orthodonticMutationTarget(repo,context,appointmentId,expectedCaseVersion,[["clinical.visit.edit","visits.edit"]]);
      await repo.lockDiagnosticEvidenceForCase(context.clinic.id,orthodonticCase.id,appointment.patient_id,appointment.branch_id);
      const summary=await repo.orthodonticDiagnosticSummary(context.clinic.id,orthodonticCase.id,appointment.patient_id,appointment.branch_id);
      if(!summary.total||summary.reviewed!==summary.total)throw this.conflict("ORTHODONTIC_DIAGNOSTICS_REVIEW_REQUIRED");
      const created=await repo.createOrthodonticProposal({clinicId:context.clinic.id,caseId:orthodonticCase.id,expectedCaseVersion,doctorId:appointment.doctor_id,actorUserId:context.user.id,proposedTreatment,expectedDurationMonths,followUpIntervalDays,followUpDurationMinutes,now:this.now()});
      if(!created)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return this.proposalProjection(created.proposal,created.caseVersion);
    });
  }
  async transitionOrthodonticCase(context:AuthContext,appointmentId:string,input:Record<string,unknown>){
    this.requireAny(context,["clinical.visit.edit","visits.edit"]);
    this.require(context,"patients.view_clinical");
    this.rejectUnexpected(input,["expectedCaseVersion","clinicalProgressStatus","reason"]);
    const expectedCaseVersion=this.integer(input.expectedCaseVersion,"expectedCaseVersion");
    const clinicalProgressStatus=this.oneOf(input.clinicalProgressStatus,["ACTIVE_TREATMENT","FOLLOW_UP_SCHEDULED","FOLLOW_UP_MISSED","COMPLETED","DISCONTINUED"] as const,"clinicalProgressStatus");
    const reason=this.requiredText(input.reason,1000);
    return this.repository.transaction(async(repo)=>{
      const {orthodonticCase}=await this.orthodonticMutationTarget(repo,context,appointmentId,expectedCaseVersion,[["clinical.visit.edit","visits.edit"],["patients.view_clinical"]]);
      const current=orthodonticCase.clinical_progress_status??"ACTIVE_TREATMENT";
      if (["COMPLETED", "DISCONTINUED"].includes(clinicalProgressStatus)) {
        const openVisit = await repo.openVisitRequiringOrthodonticCase(context.clinic.id, orthodonticCase);
        if (openVisit) {
          const blockingAppointmentId = await repo.authorizedBlockingVisitAppointment(
            context.clinic.id, openVisit.id, context.user.id, context.branches.map((branch) => branch.id),
          );
          throw new AppError(
            openVisit.legacyAmbiguous
              ? "ارتباط زيارة كشف مفتوحة بإنشاء حالة التقويم القديمة غير محسوم. راجع الزيارة وأنهِها إكلينيكيًا إذا اكتملت، ثم أعد المحاولة؛ لم يتم ربط السجلات أو إنهاؤها تلقائيًا."
              : "أنهِ الزيارة المفتوحة المرتبطة بحالة التقويم أولًا، ثم أعد محاولة إنهاء الحالة أو إيقافها.",
            409, openVisit.legacyAmbiguous ? "ORTHODONTIC_CASE_LEGACY_VISIT_UNRESOLVED" : "ORTHODONTIC_CASE_OPEN_VISIT",
            blockingAppointmentId ? { blockingAppointmentId } : undefined,
          );
        }
      }
      if(current==="PREPARATION"&&clinicalProgressStatus==="ACTIVE_TREATMENT"&&!(await repo.currentOrthodonticProposal(context.clinic.id,orthodonticCase.id,true)))throw this.conflict("ORTHODONTIC_PROPOSAL_REQUIRED");
      const allowed:Record<string,string[]>={
        PREPARATION:["ACTIVE_TREATMENT","DISCONTINUED"],
        ACTIVE_TREATMENT:["FOLLOW_UP_SCHEDULED","FOLLOW_UP_MISSED","COMPLETED","DISCONTINUED"],
        FOLLOW_UP_SCHEDULED:["ACTIVE_TREATMENT","FOLLOW_UP_MISSED","COMPLETED","DISCONTINUED"],
        FOLLOW_UP_MISSED:["FOLLOW_UP_SCHEDULED","ACTIVE_TREATMENT","DISCONTINUED"],
      };
      if(!allowed[current]?.includes(clinicalProgressStatus))throw this.conflict("ORTHODONTIC_CASE_PROGRESS_INVALID_TRANSITION");
      const lifecycleStatus=clinicalProgressStatus==="COMPLETED"?"COMPLETED":clinicalProgressStatus==="DISCONTINUED"?"CANCELLED":"ACTIVE";
      const updated=await repo.transitionOrthodonticCase({clinicId:context.clinic.id,caseId:orthodonticCase.id,expectedCaseVersion,clinicalProgressStatus,lifecycleStatus,actorUserId:context.user.id,reason,now:this.now()});
      if(!updated)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
      return {id:updated.id,status:updated.status,clinicalProgressStatus:updated.clinical_progress_status,version:Number(updated.version)};
    });
  }
  async addOrthodonticAddendum(
    context: AuthContext,
    noteId: string,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["clinical.visit.edit", "visits.edit"]);
    this.rejectUnexpected(input, ["clarification", "reason"]);
    const id = this.uuid(noteId, "noteId");
    const row = await this.repository.transaction(async (repo) => {
      const note = await repo.lockAuthorizedDoctorOrthodonticNoteMutation(
        context.clinic.id,
        id,
        context.user.id,
        [["clinical.visit.edit", "visits.edit"]],
      );
      if (!note) throw this.notFound("ORTHODONTIC_NOTE_NOT_FOUND");
      return repo.addOrthodonticAddendum(
        context.clinic.id,
        id,
        note.authorized_doctor_id,
        context.user.id,
        this.requiredText(input.clarification, 10000),
        this.requiredText(input.reason, 1000),
      );
    });
    if (!row) throw this.notFound("ORTHODONTIC_NOTE_NOT_FOUND");
    return row;
  }
  async addVisitAddendum(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.requireAny(context, ["clinical.visit.edit", "visits.edit"]);
    const id = this.uuid(visitId, "visitId");
    const row = await this.repository.transaction(async (repo) => {
      const visit = await repo.lockAuthorizedDoctorVisitMutation(
        context.clinic.id,
        id,
        context.user.id,
        [["clinical.visit.edit", "visits.edit"]],
      );
      if (!visit) throw this.notFound("VISIT_NOT_FOUND");
      return repo.addVisitAddendum(
        context.clinic.id,
        id,
        visit.doctor_id,
        context.user.id,
        this.requiredText(input.clarification, 10000),
        this.requiredText(input.reason, 1000),
      );
    });
    if (!row) throw this.conflict("COMPLETED_VISIT_OWNERSHIP_REQUIRED");
    return row;
  }
  async saveVisit(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.edit");
    if (input.treatmentPlan !== undefined)
      this.requireAny(context, [
        "treatment_plans.manage",
        "treatment_plan.manage",
      ]);
    const livePermissionGroups = [["visits.edit"]];
    if (input.treatmentPlan !== undefined)
      livePermissionGroups.push([
        "treatment_plans.manage",
        "treatment_plan.manage",
      ]);
    const expected = this.version(input.expectedVersion);
    try {
      return await this.repository.transaction(async (repo) => {
        const existing = await repo.lockAuthorizedDoctorVisitMutation(
          context.clinic.id,
          this.uuid(visitId, "visitId"),
          context.user.id,
          livePermissionGroups,
        );
        if (!existing) throw this.notFound("VISIT_NOT_FOUND");
        if (existing.status !== "DRAFT") throw this.conflict("VISIT_READ_ONLY");
        const draft = this.visitDraft(input);
        if (draft.needsFollowUp && draft.followUpBookingPurpose === "TREATMENT_SESSION") {
          this.duration(draft.suggestedDurationMinutes);
          if (!draft.followUpPlanItemId) throw this.invalid("followUpPlanItemId");
          const item = await repo.treatmentSessionItem(context.clinic.id, existing.patient_id, draft.followUpPlanItemId);
          if (!item || !["PROPOSED", "IN_PROGRESS"].includes(item.status) || !["PLANNED", "IN_PROGRESS"].includes(item.execution_status))
            throw this.conflict("TREATMENT_SESSION_ITEM_UNAVAILABLE");
          if (draft.followUpPlanVersion !== item.version) throw this.conflict("TREATMENT_PLAN_VERSION_CONFLICT");
          draft.preferredDoctorId = existing.doctor_id;
        }
        if (
          draft.needsFollowUp &&
          existing.purpose === "ORTHODONTIC_FOLLOW_UP" && draft.followUpBookingPurpose !== "TREATMENT_SESSION"
        ) {
          const orthodonticCase = await repo.activeOrthodonticCase(
            context.clinic.id,
            existing.patient_id,
          );
          if (!orthodonticCase)
            throw this.conflict("ORTHODONTIC_CASE_REQUIRED");
          draft.followUpSpecialization = "ORTHODONTICS";
          draft.followUpBookingPurpose = "ORTHODONTIC_FOLLOW_UP";
          draft.preferredDoctorId = orthodonticCase.responsible_doctor_id;
        }
        const updated = await repo.saveVisitDraft(
          context.clinic.id,
          visitId,
          expected,
          draft,
          context.user.id,
        );
        if (!updated) throw this.conflict("VISIT_VERSION_CONFLICT");
        return this.visitProjection(context, updated);
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      const constraint = (error as { constraint?: string }).constraint;
      if (code === "23505" && constraint === "treatment_plans_one_active_patient_idx")
        throw this.conflict("TREATMENT_PLAN_VERSION_CONFLICT");
      if (code === "SERVICE_TEETH_REQUIRED") throw this.invalid("toothNumbers");
      if (code === "SERVICE_SINGLE_TOOTH_REQUIRED") throw this.invalid("toothNumber");
      if (code === "HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED") throw this.conflict(code);
      if (code === "SERVICE_NOT_FOUND")
        throw this.notFound("SERVICE_NOT_FOUND");
      if (
        code === "RESTORATION_PRICING_REQUIRED" ||
        code === "RESTORATION_SCOPE_MISMATCH" ||
        code === "RESTORATION_SERVICE_MISMATCH" ||
        code === "RESTORATION_TOTAL_MISMATCH"
      )
        throw this.invalid(
          code === "RESTORATION_TOTAL_MISMATCH"
            ? "restoration.total"
            : "restoration",
        );
      if (code === "RESTORATION_PRICE_VERSION_INVALID")
        throw this.invalid("restoration.priceVersionId");
      if (code === "RESTORATION_PRICE_VERSION_STALE") throw this.conflict(code);
      if (code === "ORTHODONTIC_CASE_REQUIRED") throw this.conflict(code);
      if (code === "TREATMENT_PLAN_VERSION_CONFLICT") throw this.conflict(code);
      if (code === "TREATMENT_PLAN_DOCTOR_MISMATCH") throw this.conflict(code);
      if (code === "TREATMENT_PLAN_EXECUTION_STATUS_MANAGED") throw this.conflict(code);
      if (["TREATMENT_PLAN_ITEM_NOT_APPROVED", "TREATMENT_PLAN_ITEM_NOT_EXECUTABLE", "TREATMENT_PLAN_ITEM_READ_ONLY", "TREATMENT_BILLING_UNIT_REQUIRED", "TREATMENT_UPFRONT_PAYMENT_REQUIRED"].includes(code ?? "")) throw this.conflict(code!);
      if (code === "TREATMENT_PLAN_ITEM_NOT_FOUND") throw this.notFound(code);
      if (code === "TREATMENT_PLAN_SCOPE_MISMATCH") throw this.invalid("treatmentPlanItemId");
      if (code === "ORTHODONTIC_VISIT_REQUIRED")
        throw this.invalid("orthodonticNote");
      throw error;
    }
  }
  async reviewCaseContext(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.edit");
    this.rejectUnexpected(input, [
      "expectedVisitVersion",
      "expectedCaseVersion",
      "expectedPlanVersion",
    ]);
    const expectedVisitVersion = this.version(input.expectedVisitVersion);
    const expectedCaseVersion = this.positiveVersion(
      input.expectedCaseVersion,
      "expectedCaseVersion",
    );
    const expectedPlanVersion =
      input.expectedPlanVersion == null
        ? null
        : this.positiveVersion(
            input.expectedPlanVersion,
            "expectedPlanVersion",
          );
    return this.repository.transaction(async (repo) => {
      const existing = await repo.lockAuthorizedDoctorVisitMutation(
        context.clinic.id,
        this.uuid(visitId, "visitId"),
        context.user.id,
        [["visits.edit"]],
      );
      if (!existing) throw this.notFound("VISIT_NOT_FOUND");
      const appointment = await repo.lockAppointment(
        context.clinic.id,
        existing.appointment_id,
      );
      if (
        existing.status !== "DRAFT" ||
        appointment?.purpose !== "ORTHODONTIC_FOLLOW_UP"
      )
        throw this.conflict("VISIT_CASE_CONTEXT_NOT_REVIEWABLE");
      const orthodonticCase = await repo.lockActiveOrthodonticCase(
        context.clinic.id,
        existing.patient_id,
      );
      if (
        !orthodonticCase ||
        orthodonticCase.responsible_doctor_id !== existing.doctor_id
      )
        throw this.conflict("ORTHODONTIC_CASE_REQUIRED");
      const treatmentPlan = await repo.lockActiveTreatmentPlan(
        context.clinic.id,
        existing.patient_id,
      );
      if (
        Number(orthodonticCase.version) !== expectedCaseVersion ||
        (treatmentPlan ? Number(treatmentPlan.version) : null) !==
          expectedPlanVersion
      )
        throw this.conflict("CASE_CONTEXT_VERSION_CONFLICT");
      const updated = await repo.recordCaseContextReview(
        context.clinic.id,
        visitId,
        expectedVisitVersion,
        context.user.id,
        this.now(),
        orthodonticCase,
        treatmentPlan ?? null,
      );
      if (!updated) throw this.conflict("VISIT_VERSION_CONFLICT");
      return this.visitProjection(context, updated);
    });
  }
  async completeVisit(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.complete");
    const expectedVisit = this.version(input.expectedVisitVersion);
    const expectedAppointment = this.version(input.expectedAppointmentVersion);
    try {
      return await this.repository.transaction(async (repo) => {
        const existing = await repo.lockAuthorizedDoctorVisitMutation(
          context.clinic.id,
          this.uuid(visitId, "visitId"),
          context.user.id,
          [["visits.complete"]],
        );
        if (!existing) throw this.notFound("VISIT_NOT_FOUND");
        const appointment = await repo.lockAppointment(
          context.clinic.id,
          existing.appointment_id,
        );
        if (
          existing.status === "COMPLETED" &&
          appointment?.journey_state === "READY_FOR_CHECKOUT"
        )
          return this.visitProjection(
            context,
            await repo.visitById(context.clinic.id, visitId),
          );
        if (
          !appointment ||
          appointment.version !== expectedAppointment ||
          appointment.journey_state !== "WITH_DOCTOR"
        )
          throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        const current = await repo.visitById(context.clinic.id, visitId);
        if (!current) throw this.notFound("VISIT_NOT_FOUND");
        const performedServiceLines = current.serviceLines.filter(
          (line: any) => line.clinicalStatus !== "PLANNED",
        );
        const orthodonticMode = appointment.purpose === "ORTHODONTIC_FOLLOW_UP";
        if (orthodonticMode) {
          const orthodonticCase = await repo.lockActiveOrthodonticCase(
            context.clinic.id,
            existing.patient_id,
          );
          const treatmentPlan = await repo.lockActiveTreatmentPlan(
            context.clinic.id,
            existing.patient_id,
          );
          if (
            !orthodonticCase ||
            orthodonticCase.responsible_doctor_id !== existing.doctor_id
          )
            throw this.conflict("ORTHODONTIC_CASE_REQUIRED");
          if (
            current.reviewedCaseId !== orthodonticCase.id ||
            Number(current.reviewedCaseVersion) !==
              Number(orthodonticCase.version) ||
            current.reviewedPlanId !== (treatmentPlan?.id ?? null) ||
            current.reviewedPlanVersion !==
              (treatmentPlan ? Number(treatmentPlan.version) : null)
          )
            throw this.conflict("ORTHODONTIC_CASE_CONTEXT_REVIEW_REQUIRED");
          if (
            performedServiceLines.length &&
            current.outcome !== "PERFORMED_SERVICES"
          )
            throw this.conflict("VISIT_OUTCOME_REQUIRED");
        } else {
          if (!current.diagnosis?.trim())
            throw this.conflict("VISIT_DIAGNOSIS_REQUIRED");
          if (
            !current.outcome ||
            (current.outcome === "PERFORMED_SERVICES" &&
              performedServiceLines.length === 0) ||
            (current.outcome === "CONSULTATION_NO_PROCEDURE" &&
              performedServiceLines.length > 0)
          )
            throw this.conflict("VISIT_OUTCOME_REQUIRED");
        }
        if (
          current.needsFollowUp &&
          (!current.followUpReason ||
            !current.recommendedDate ||
            !current.preferredDoctorId ||
            !current.followUpSpecialization ||
            !current.followUpBookingPurpose)
        )
          throw this.conflict("VISIT_FOLLOW_UP_INCOMPLETE");
        const visit = await repo.completeVisit(
          context.clinic.id,
          visitId,
          expectedVisit,
          context.user.id,
          this.now(),
        );
        if (!visit) throw this.conflict("VISIT_VERSION_CONFLICT");
        if (["DENTAL_EXAM", "ORTHODONTIC_EXAM"].includes(appointment.purpose))
          await repo.completeInitialExamination(
            context.clinic.id,
            appointment.id,
            visitId,
            context.user.id,
            this.now(),
          );
        const updated = await repo.updateAppointment(
          context.clinic.id,
          appointment.id,
          expectedAppointment,
          { journey_state: "READY_FOR_CHECKOUT" },
          "VISIT_COMPLETED",
          context.user.id,
          { fromState: "WITH_DOCTOR", toState: "READY_FOR_CHECKOUT" },
        );
        if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        return this.visitProjection(context, visit);
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (
        code === "ORTHODONTIC_NOTE_REQUIRED" ||
        code === "ORTHODONTIC_SERVICE_BILLING_CLASSIFICATION_REQUIRED" ||
        code === "HISTORICAL_TREATMENT_SCOPE_REVIEW_REQUIRED" ||
        code === "TREATMENT_PLAN_ITEM_NOT_EXECUTABLE" ||
        code === "TREATMENT_BILLING_UNIT_REQUIRED" ||
        code === "TREATMENT_PLAN_VERSION_CONFLICT"
      )
        throw this.conflict(code);
      throw error;
    }
  }
  async interruptVisit(
    context: AuthContext,
    visitId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "visits.complete");
    const expectedVisit = this.version(input.expectedVisitVersion);
    const expectedAppointment = this.version(input.expectedAppointmentVersion);
    const reason = this.requiredText(input.reason, 1000);
    try {
      return await this.repository.transaction(async (repo) => {
        const existing = await repo.lockAuthorizedDoctorVisitMutation(
          context.clinic.id,
          this.uuid(visitId, "visitId"),
          context.user.id,
          [["visits.complete"]],
        );
        if (!existing) throw this.notFound("VISIT_NOT_FOUND");
        const appointment = await repo.lockAppointment(
          context.clinic.id,
          existing.appointment_id,
        );
        if (
          existing.status === "COMPLETED" &&
          existing.completion_type === "INTERRUPTED" &&
          appointment?.journey_state === "READY_FOR_CHECKOUT"
        )
          return this.visitProjection(
            context,
            await repo.visitById(context.clinic.id, visitId),
          );
        if (
          !appointment ||
          appointment.version !== expectedAppointment ||
          appointment.journey_state !== "WITH_DOCTOR"
        )
          throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        const visit = await repo.completeVisit(
          context.clinic.id,
          visitId,
          expectedVisit,
          context.user.id,
          this.now(),
          reason,
        );
        if (!visit) throw this.conflict("VISIT_VERSION_CONFLICT");
        const updated = await repo.updateAppointment(
          context.clinic.id,
          appointment.id,
          expectedAppointment,
          { journey_state: "READY_FOR_CHECKOUT" },
          "VISIT_INTERRUPTED",
          context.user.id,
          { fromState: "WITH_DOCTOR", toState: "READY_FOR_CHECKOUT", reason },
        );
        if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
        return this.visitProjection(context, visit);
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ORTHODONTIC_SERVICE_BILLING_CLASSIFICATION_REQUIRED")
        throw this.conflict(code);
      throw error;
    }
  }

  async receptionHandoffs(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.requireReceptionHandoffAccess(context);
    const status = input.status
      ? this.oneOf(input.status, ["PENDING", "ACKNOWLEDGED"] as const, "status")
      : "PENDING";
    const handoffs = await this.repository.receptionHandoffs(
      context.clinic.id,
      context.user.id,
      status,
    );
    return handoffs.map((handoff) => this.receptionHandoffProjection(handoff));
  }
  async acknowledgeReceptionHandoff(context: AuthContext, id: string) {
    this.requireReceptionHandoffAccess(context);
    const handoffId = this.uuid(id, "handoffId");
    return this.repository.transaction(async (repo) => {
      const authorized = await repo.lockAuthorizedReceptionHandoffMutation(
        context.clinic.id,
        handoffId,
        context.user.id,
      );
      if (!authorized) throw this.notFound("RECEPTION_HANDOFF_NOT_FOUND");
      const handoff = await repo.acknowledgeReceptionHandoff(
        context.clinic.id,
        handoffId,
        context.user.id,
        this.now(),
      );
      if (!handoff) throw this.notFound("RECEPTION_HANDOFF_NOT_FOUND");
      return this.receptionHandoffProjection(handoff);
    });
  }

  async patientJourney(context: AuthContext, patientId: string) {
    this.require(context, "patients.view");
    const id = this.uuid(patientId, "patientId");
    const branchIds = context.branches.map((branch) => branch.id);
    if (context.roles.includes("DOCTOR") && !context.roles.includes("OWNER")) {
      const allowed = await this.repository.doctorCanAccessPatient(
        context.clinic.id,
        context.user.id,
        id,
        branchIds,
      );
      if (!allowed) throw new AppError("Patient clinical record is not assigned to this Doctor", 403, "PATIENT_CLINICAL_ACCESS_FORBIDDEN");
    }
    const hasBranchRelationship = await this.repository.patientHasBranchRelationship(context.clinic.id, id, branchIds);
    const minimalCallCenterBooking = context.roles.includes("CALL_CENTER")
      && !context.roles.some((role) => role === "OWNER" || role === "RECEPTION" || role === "DOCTOR")
      && context.permissions.includes("appointments.create");
    if (!hasBranchRelationship && !minimalCallCenterBooking) {
      throw this.notFound("PATIENT_NOT_FOUND");
    }
    const data = await this.repository.patientJourney(
      context.clinic.id,
      id,
      branchIds,
    );
    if (!data) throw this.notFound("PATIENT_NOT_FOUND");
    const canViewVisits =
      context.permissions.includes("visits.view") ||
      context.permissions.includes("patients.view_clinical") ||
      context.permissions.includes("clinical.visit.view");
    const canViewAccount =
      context.permissions.includes("payments.view") ||
      context.permissions.includes("checkout.complete");
    const canViewPlans =
      context.permissions.includes("treatment_plans.view") ||
      context.permissions.includes("treatment_plan.manage") ||
      context.permissions.includes("treatment_billing.activate");
    const canViewFollowUps =
      context.permissions.includes("followups.view") ||
      context.permissions.includes("followups.manage");
    const visits = canViewVisits
      ? data.visits.map((visit) => this.visitProjection(context, visit))
      : [];
    const treatmentPlans = canViewPlans
      ? context.roles.includes("DOCTOR") && !context.roles.includes("OWNER")
        ? data.treatmentPlans.map((plan: any) => ({
            ...plan,
            items: plan.items.map((item: any) => {
              const {
                estimatedCost: _estimatedCost,
                billingUnit: _billingUnit,
                financialActivationType: _financialActivationType,
                orthodonticBillingRelationship: _orthodonticBillingRelationship,
                ...clinicalItem
              } = item;
              return clinicalItem;
            }),
          }))
        : data.treatmentPlans
      : [];
    const timeline = [
      ...data.appointmentEvents.map((event: any) => ({
        id: event.id,
        type: "APPOINTMENT_EVENT",
        occurredAt: event.created_at,
        appointmentId: event.appointment_id,
        eventType: event.event_type,
        fromState: event.from_state,
        toState: event.to_state,
        reason: event.reason,
        actorName: event.actor_name,
        doctorName: event.doctor_name,
      })),
      ...visits.map((visit: any) => ({
        id: visit.id,
        type: "VISIT",
        occurredAt: visit.endedAt ?? visit.startedAt,
        visit,
      })),
      ...(canViewAccount
        ? data.payments.map((payment: any) => ({
            id: payment.id,
            type: "PAYMENT",
            occurredAt: payment.occurred_at,
            visitId: payment.visit_id,
            amount: formatCents(cents(String(payment.amount))),
            method: payment.method,
            status: payment.status,
            actorName: payment.actor_name,
          }))
        : []),
      ...(canViewFollowUps
        ? data.followUps.map((task: any) => ({
            id: task.id,
            type: "FOLLOW_UP",
            occurredAt: task.completed_at ?? task.created_at,
            sourceVisitId: task.source_visit_id,
            sourceAppointmentId: task.source_appointment_id,
            linkedAppointmentId: task.linked_appointment_id,
            dueDate: calendarDate(task.due_date),
            reasonType: task.reason_type,
            reason: task.reason,
            administrativeNote: task.administrative_note,
            status: task.status,
          }))
        : []),
      ...(canViewFollowUps
        ? data.contactAttempts.map((attempt: any) => ({
            id: attempt.id,
            type: "CONTACT_ATTEMPT",
            occurredAt: attempt.occurred_at,
            followUpTaskId: attempt.follow_up_task_id,
            appointmentId: attempt.appointment_id,
            channel: attempt.channel,
            result: attempt.result,
            note: attempt.note,
            noShowReason: attempt.no_show_reason,
            rebookResult: attempt.rebook_result,
            employeeName: attempt.employee_name,
          }))
        : []),
      ...(canViewFollowUps
        ? data.appointmentDispositions.map((event: any) => ({
            id: event.id,
            type: "APPOINTMENT_DISPOSITION",
            occurredAt: event.created_at,
            appointmentId: event.appointment_id,
            disposition: this.dispositionFromStoredStatus(
              event.metadata?.status,
            ),
            actorName: event.actor_name,
          }))
        : []),
    ].sort(
      (a, b) =>
        new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
    );
    return {
      appointments: data.appointments.map((appointment: any) =>
        this.appointmentProjection(context, appointment),
      ),
      visits,
      treatmentPlans,
      account: canViewAccount ? data.account : null,
      timeline,
      bookingContext: data.bookingContext,
    };
  }

  async listFollowUps(context: AuthContext, input: Record<string, unknown>) {
    this.requireAny(context, ["followups.view", "followups.manage"]);
    const status = input.status
      ? this.oneOf(
          input.status,
          ["OPEN", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const,
          "status",
        )
      : undefined;
    const timezone = await this.timezone(context.clinic.id);
    const today = localDateAt(this.now(), timezone);
    const employeeId = await this.repository.employeeIdForUser(
      context.clinic.id,
      context.user.id,
    );
    const rows = await this.repository.listFollowUps(
      context.clinic.id,
      status,
      context.roles.includes("OWNER") ? undefined : (employeeId ?? "__NONE__"),
      context.branches.map((branch) => branch.id),
    );
    return rows.map((task: any) => {
      const due = calendarDate(task.due_date);
      const contactFromDate = addLocalDays(due, -3);
      const failedAttemptCount = Number(task.failed_contact_attempt_count ?? 0);
      const retryAt = task.next_retry_at ? new Date(task.next_retry_at) : null;
      const retryPending = retryAt && retryAt > this.now();
      const retryDue = retryAt && retryAt <= this.now();
      const queueBucket =
        failedAttemptCount >= 3
          ? "EXHAUSTED"
          : retryPending
            ? "UPCOMING"
            : retryDue || failedAttemptCount > 0
              ? "RETRY"
              : contactFromDate <= today
                ? "ACTIONABLE"
                : "UPCOMING";
      return {
        id: task.id,
        patientId: task.patient_id,
        patientName: task.patient_name,
        fileNumber: task.file_number,
        phone: task.phone,
        branchId: task.branch_id,
        branchName: task.branch_name,
        specialization: task.specialization,
        assignedEmployeeId: task.assigned_employee_id,
        assignedEmployeeName: task.assigned_employee_name,
        unassigned: !task.assigned_employee_id,
        sourceVisitId: task.source_visit_id,
        sourceAppointmentId: task.source_appointment_id,
        orthodonticCaseId: task.orthodontic_case_id,
        reasonType: task.reason_type,
        requestSource: task.request_source,
        bookingPurpose: task.booking_purpose,
        preferredTimeMinutes: task.preferred_time_minutes,
        preferredDoctorId: task.preferred_doctor_id,
        preferredDoctorName: task.preferred_doctor_name,
        linkedAppointmentId: task.linked_appointment_id,
        linkedAppointmentOutcome: task.linked_appointment_outcome,
        linkedAppointmentStartAt: task.linked_appointment_start_at,
        dueDate: due,
        contactFromDate,
        queueBucket,
        dueBucket:
          due < today ? "OVERDUE" : due === today ? "TODAY" : "UPCOMING",
        reason: task.reason,
        suggestedDurationMinutes: task.suggested_duration_minutes,
        treatmentPlanItemId: task.treatment_plan_item_id,
        treatmentPlanVersion: task.treatment_plan_version,
        administrativeNote: task.administrative_note,
        status: task.status,
        attemptCount: Number(task.contact_attempt_count ?? 0),
        failedAttemptCount,
        lastAttempt: task.last_contact_at
          ? {
              result: task.last_contact_result,
              appointmentDecision: task.last_rebook_result,
              actor: task.last_contact_actor,
              occurredAt: task.last_contact_at,
              note: task.last_contact_note,
              nextRetryAt: task.next_retry_at,
            }
          : null,
      };
    });
  }
  async recordContactAttempt(
    context: AuthContext,
    followUpId: string,
    input: Record<string, unknown>,
  ) {
    this.requireCallCenter(context);
    this.require(context, "contact_attempts.create");
    const id = this.uuid(followUpId, "followUpTaskId");
    const employeeId = await this.repository.employeeIdForUser(
      context.clinic.id,
      context.user.id,
    );
    if (!employeeId)
      throw new AppError("Active employee is required", 403, "AUTH_FORBIDDEN");
    const attemptId = this.uuid(input.attemptId, "attemptId");
    const channel = this.oneOf(
      input.channel,
      ["CALL", "WHATSAPP"] as const,
      "channel",
    );
    const result = this.oneOf(
      input.result,
      ["CONTACTED", "NO_ANSWER", "BUSY", "CALL_BACK_LATER"] as const,
      "result",
    );
    const note = this.optionalText(input.note, 2000);
    const nextRetryAt =
      result === "CALL_BACK_LATER"
        ? this.futureInstant(input.nextRetryAt)
        : null;
    const noShowReason = input.noShowReason
      ? this.oneOf(
          input.noShowReason,
          [
            "FORGOT",
            "EMERGENCY",
            "TIME_NOT_SUITABLE",
            "TRANSPORTATION",
            "COST",
            "NO_LONGER_NEEDED",
            "OTHER",
          ] as const,
          "noShowReason",
        )
      : null;
    const rebookResult = input.rebookResult
      ? this.oneOf(
          input.rebookResult,
          ["NOT_APPLICABLE", "BOOKED", "DECLINED", "PENDING"] as const,
          "rebookResult",
        )
      : null;
    if (noShowReason === "OTHER" && !note) throw this.invalid("note");
    return this.repository.transaction(async (repo) => {
      const existing = await repo.contactAttempt(context.clinic.id, attemptId);
      if (existing) {
        if (existing.follow_up_task_id !== id)
          throw this.conflict("CONTACT_ATTEMPT_ID_CONFLICT");
        return existing;
      }
      const task = await repo.lockFollowUp(context.clinic.id, id);
      if (!task) throw this.notFound("FOLLOW_UP_NOT_FOUND");
      await this.assertTaskAccess(context, task, false, employeeId);
      if (!["OPEN", "IN_PROGRESS"].includes(task.status))
        throw this.conflict("FOLLOW_UP_CLOSED");
      const timezone = await this.timezone(context.clinic.id);
      const today = localDateAt(this.now(), timezone);
      const dueDate = calendarDate(task.due_date);
      const latest = await repo.latestFollowUpContactAttempt(
        context.clinic.id,
        id,
      );
      if (
        addLocalDays(dueDate, -3) > today ||
        (latest?.next_retry_at && new Date(latest.next_retry_at) > this.now())
      )
        throw this.conflict("FOLLOW_UP_NOT_ACTIONABLE");
      const failed = await repo.failedContactAttempts(context.clinic.id, {
        followUpId: id,
      });
      if (failed >= 3) throw this.conflict("CONTACT_ATTEMPTS_EXHAUSTED");
      if (["NO_ANSWER", "BUSY"].includes(result) && failed === 2 && !note)
        throw this.invalid("finalNote");
      const attempt = await repo.createContactAttempt(
        {
          id: attemptId,
          clinic_id: context.clinic.id,
          patient_id: task.patient_id,
          employee_id: employeeId,
          follow_up_task_id: id,
          channel,
          result,
          note,
          next_retry_at: nextRetryAt,
          no_show_reason: noShowReason,
          rebook_result: rebookResult,
          occurred_at: this.now(),
        },
        context.user.id,
      );
      if (!attempt) throw this.conflict("CONTACT_ATTEMPT_ID_CONFLICT");
      return attempt;
    });
  }
  async createReceptionFollowUpRequest(
    context: AuthContext,
    patientId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "followups.request");
    const patient = this.uuid(patientId, "patientId");
    const branchId = this.branch(context, input.branchId);
    const specialization = this.oneOf(
      input.specialization,
      FOLLOW_UP_SPECIALIZATIONS,
      "specialization",
    ) as FollowUpSpecialization;
    const dueDate = this.date(input.targetDate);
    const bookingPurpose = this.oneOf(
      input.bookingPurpose,
      APPOINTMENT_PURPOSES,
      "bookingPurpose",
    ) as AppointmentPurpose;
    const preferredDoctorId = input.preferredDoctorId
      ? this.uuid(input.preferredDoctorId, "preferredDoctorId")
      : null;
    const preferredTimeMinutes =
      input.preferredTimeMinutes == null
        ? null
        : this.minute(input.preferredTimeMinutes);
    const note = this.optionalText(input.note, 1000);
    const reason = this.requiredText(input.reason, 1000);
    return this.repository.transaction(async (repo) => {
      if (!(await repo.patientExists(context.clinic.id, patient)))
        throw this.notFound("PATIENT_NOT_FOUND");
      let orthodonticCase = null;
      if (specialization === "ORTHODONTICS") {
        orthodonticCase = await repo.activeOrthodonticCase(
          context.clinic.id,
          patient,
        );
        if (!orthodonticCase) throw this.conflict("ORTHODONTIC_CASE_REQUIRED");
        if (
          preferredDoctorId &&
          preferredDoctorId !== orthodonticCase.responsible_doctor_id
        )
          throw this.conflict("ORTHODONTIC_DOCTOR_CONTINUITY_REQUIRED");
      }
      const assigned = await repo.eligiblePrimaryAssignee(
        context.clinic.id,
        branchId,
        specialization,
      );
      return repo.createReceptionFollowUp({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        patient_id: patient,
        source_visit_id: null,
        source_appointment_id: null,
        preferred_doctor_id:
          orthodonticCase?.responsible_doctor_id ?? preferredDoctorId,
        orthodontic_case_id: orthodonticCase?.id ?? null,
        assigned_employee_id: assigned?.employee_id ?? null,
        due_date: dueDate,
        reason,
        administrative_note: note,
        reason_type: "RECEPTION_REQUEST",
        specialization,
        booking_purpose:
          specialization === "ORTHODONTICS"
            ? "ORTHODONTIC_FOLLOW_UP"
            : bookingPurpose,
        preferred_time_minutes: preferredTimeMinutes,
        request_source: "RECEPTION_REQUEST",
        requested_by: context.user.id,
        status: "OPEN",
        created_by: context.user.id,
      });
    });
  }
  async reassignFollowUp(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "followups.assign");
    const taskId = this.uuid(id, "followUpTaskId");
    const employeeId =
      input.employeeId === null
        ? null
        : this.uuid(input.employeeId, "employeeId");
    return this.repository.transaction(async (repo) => {
      const task = await repo.lockAuthorizedFollowUpAssignment(
        context.clinic.id,
        taskId,
        context.user.id,
        "followups.assign",
      );
      if (!task) throw this.notFound("FOLLOW_UP_NOT_FOUND");
      if (!["OPEN", "IN_PROGRESS"].includes(task.status))
        throw this.conflict("FOLLOW_UP_CLOSED");
      if (
        employeeId &&
        !(await repo.isEligibleAssignee(
          context.clinic.id,
          task.branch_id,
          task.specialization,
          employeeId,
        ))
      )
        throw this.conflict("FOLLOW_UP_ASSIGNEE_INELIGIBLE");
      if ((task.assigned_employee_id ?? null) === employeeId) return task;
      return repo.reassignFollowUp(
        context.clinic.id,
        taskId,
        employeeId,
        context.user.id,
      );
    });
  }
  async recordPatientContactAttempt(
    context: AuthContext,
    patientId: string,
    input: Record<string, unknown>,
  ) {
    this.requireAppointmentCommunicator(context);
    this.require(context, "contact_attempts.create");
    const id = this.uuid(patientId, "patientId");
    const appointmentBoundAgent =
      context.roles.includes("CONFIRMATION_AGENT") &&
      !context.roles.includes("CALL_CENTER");
    if (appointmentBoundAgent && !input.appointmentId)
      throw this.invalid("appointmentId");
    const employeeId = await this.repository.employeeIdForUser(
      context.clinic.id,
      context.user.id,
    );
    if (!employeeId)
      throw new AppError("Active employee is required", 403, "AUTH_FORBIDDEN");
    const attemptId = this.uuid(input.attemptId, "attemptId");
    const appointmentId = input.appointmentId
      ? this.uuid(input.appointmentId, "appointmentId")
      : null;
    const channel = this.oneOf(
      input.channel,
      ["CALL", "WHATSAPP"] as const,
      "channel",
    );
    const result = this.oneOf(
      input.result,
      ["CONTACTED", "NO_ANSWER", "BUSY", "CALL_BACK_LATER"] as const,
      "result",
    );
    const note = this.optionalText(input.note, 2000);
    const nextRetryAt =
      result === "CALL_BACK_LATER"
        ? this.futureInstant(input.nextRetryAt)
        : null;
    const disposition = this.oneOf(
      input.appointmentDisposition ?? "NO_CHANGE",
      [
        "NO_CHANGE",
        "CONFIRMED",
        "RESCHEDULE_REQUESTED",
        "CANCEL_REQUESTED",
      ] as const,
      "appointmentDisposition",
    );
    if (disposition !== "NO_CHANGE" && !appointmentId)
      throw this.invalid("appointmentDisposition");
    const attempt = await this.repository.transaction(async (repo) => {
      const existing = await repo.contactAttempt(context.clinic.id, attemptId);
      if (existing) {
        if (
          existing.patient_id !== id ||
          existing.appointment_id !== appointmentId
        )
          throw this.conflict("CONTACT_ATTEMPT_ID_CONFLICT");
        return existing;
      }
      if (!(await repo.patientExists(context.clinic.id, id)))
        throw this.notFound("PATIENT_NOT_FOUND");
      if (appointmentId) {
        const appointment = await repo.lockAppointment(
          context.clinic.id,
          appointmentId,
        );
        if (!appointment || appointment.patient_id !== id)
          throw this.notFound("APPOINTMENT_NOT_FOUND");
        this.assertBranch(context, appointment.branch_id);
        const failed = await repo.failedContactAttempts(context.clinic.id, {
          appointmentId,
        });
        if (failed >= 3) throw this.conflict("CONTACT_ATTEMPTS_EXHAUSTED");
        if (["NO_ANSWER", "BUSY"].includes(result) && failed === 2 && !note)
          throw this.invalid("finalNote");
      }
      const saved = await repo.createContactAttempt(
        {
          id: attemptId,
          clinic_id: context.clinic.id,
          patient_id: id,
          employee_id: employeeId,
          follow_up_task_id: null,
          appointment_id: appointmentId,
          channel,
          result,
          note,
          next_retry_at: nextRetryAt,
          no_show_reason: null,
          rebook_result: null,
          occurred_at: this.now(),
        },
        context.user.id,
      );
      if (!saved) throw this.conflict("CONTACT_ATTEMPT_ID_CONFLICT");
      if (appointmentId && disposition !== "NO_CHANGE") {
        const status =
          disposition === "CONFIRMED" ? "CONFIRMED_BY_PATIENT" : disposition;
        await repo.setCommunication({
          clinic_id: context.clinic.id,
          appointment_id: appointmentId,
          status,
          note,
          updated_by: context.user.id,
          updated_at: this.now(),
        });
      }
      return saved;
    });
    return attempt;
  }
  async expenseCategories(context: AuthContext) {
    this.requireAny(context, [
      "expense_categories.view",
      "expense_categories.manage",
    ]);
    return this.repository.expenseCategories(context.clinic.id);
  }

  async ownerDashboard(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "reports.view");
    const timezone = await this.timezone(context.clinic.id);
    const date = input.date
      ? this.date(input.date)
      : localDateAt(this.now(), timezone);
    const range = this.dayRange(date, timezone);
    const branchIds = context.branches.map((branch) => branch.id);
    const [appointments, doctors, followUpAlerts, operationalAlerts, latestTransactions] =
      await Promise.all([
        this.repository.ownerAppointmentSummary(
          context.clinic.id,
          branchIds,
          range.start,
          range.end,
          this.now(),
        ),
        this.repository.ownerDoctorMetrics(
          context.clinic.id,
          branchIds,
          range.start,
          range.end,
        ),
        this.repository.ownerFollowUpAlerts(context.clinic.id, date),
        this.repository.ownerOperationalAlerts(context.clinic.id, branchIds),
        this.repository.latestFinancialTransactions(context.clinic.id, branchIds, 5),
      ]);
    const doctorRows = await Promise.all(
      doctors.map(async (doctor) => {
        let availabilityStatus: "SCHEDULED" | "UNAVAILABLE" | "NOT_SCHEDULED" | "SETUP_REQUIRED";
        let workingIntervals: Awaited<ReturnType<ScheduleService["getWorkingIntervalsForBooking"]>>;
        try {
          [availabilityStatus, workingIntervals] = await Promise.all([
            this.schedules.getAvailabilityStatusForOperations(
              context.clinic.id,
              doctor.id,
              doctor.branchId,
              date,
            ),
            this.schedules.getWorkingIntervalsForBooking(
              context.clinic.id,
              doctor.id,
              doctor.branchId,
              date,
            ),
          ]);
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== "CLINIC_BOOKING_WINDOW_REQUIRED") throw error;
          availabilityStatus = "SETUP_REQUIRED";
          workingIntervals = [];
        }
        return {
          ...doctor,
          scheduledToday: availabilityStatus === "SCHEDULED",
          availabilityStatus,
          scheduleIntervals: workingIntervals.map((interval) => ({
            start: interval.start,
            end: interval.end,
          })),
        };
      }),
    );
    type DashboardDoctor = Omit<(typeof doctorRows)[number], "branchId">;
    const doctorMap = new Map<string, DashboardDoctor>();
    for (const doctor of doctorRows) {
      const current = doctorMap.get(doctor.id);
      if (!current) {
        const { branchId: _branchId, ...dashboardDoctor } = doctor;
        doctorMap.set(doctor.id, dashboardDoctor);
      } else {
        current.scheduledToday ||= doctor.scheduledToday;
        if (
          doctor.availabilityStatus === "SCHEDULED" ||
          (doctor.availabilityStatus === "UNAVAILABLE" &&
            ["NOT_SCHEDULED", "SETUP_REQUIRED"].includes(current.availabilityStatus)) ||
          (doctor.availabilityStatus === "NOT_SCHEDULED" && current.availabilityStatus === "SETUP_REQUIRED")
        ) {
          current.availabilityStatus = doctor.availabilityStatus;
        }
        current.scheduleIntervals = [
          ...current.scheduleIntervals,
          ...doctor.scheduleIntervals,
        ].filter(
          (interval, index, all) =>
            all.findIndex(
              (candidate) =>
                candidate.start.getTime() === interval.start.getTime() &&
                candidate.end.getTime() === interval.end.getTime(),
            ) === index,
        );
      }
    }
    const availabilityRank = {
      SCHEDULED: 0,
      UNAVAILABLE: 1,
      NOT_SCHEDULED: 2,
      SETUP_REQUIRED: 3,
    } as const;
    const scheduledDoctors = [...doctorMap.values()].sort(
      (a, b) =>
        Number(b.withPatient) - Number(a.withPatient) ||
        b.waitingCount - a.waitingCount ||
        availabilityRank[a.availabilityStatus] -
          availabilityRank[b.availabilityStatus] ||
        b.appointmentsCount - a.appointmentsCount ||
        a.name.localeCompare(b.name, "ar"),
    );
    const financeByBranch = await Promise.all(
      branchIds.map((branchId) =>
        this.repository.dailySummary(
          context.clinic.id,
          branchId,
          range.start,
          range.end,
          date,
        ),
      ),
    );
    const sum = (values: string[]) =>
      formatCents(values.reduce((total, value) => total + cents(value), 0n));
    const states = Object.fromEntries(
      [
        "NOT_STARTED",
        "ARRIVED",
        "WAITING",
        "WITH_DOCTOR",
        "AWAITING_PAYMENT",
        "READY_TO_RETURN_TO_DOCTOR",
        "READY_FOR_CHECKOUT",
        "COMPLETED",
        "CANCELLED",
        "NO_SHOW",
      ].map((state) => [
        state,
        Number(
          appointments.states.find((row: any) => row.status === state)?.count ??
            0,
        ),
      ]),
    );
    const hasCashDay =
      financeByBranch.length > 0 &&
      financeByBranch.every((row) => row.cashDay !== null);
    const allClosed =
      hasCashDay &&
      financeByBranch.every((row) => row.cashDay?.status === "CLOSED");
    const charges = sum(financeByBranch.map((row) => row.charges));
    const payments = sum(financeByBranch.map((row) => row.payments));
    const prepayments = sum(financeByBranch.map((row) => row.prepayments));
    const moneyReceived = sum(financeByBranch.map((row) => row.moneyReceived));
    const expenses = sum(financeByBranch.map((row) => row.expenses));
    const cashExpenses = sum(financeByBranch.map((row) => row.cashExpenses));
    const variance = allClosed
      ? sum(financeByBranch.map((row) => row.cashDay?.variance ?? "0.00"))
      : null;
    return {
      date,
      appointments: {
        total: Object.values(states).reduce(
          (total, value) => total + Number(value),
          0,
        ),
        ...states,
      },
      doctors: scheduledDoctors,
      latestTransactions,
      finance: {
        charges,
        payments,
        prepayments,
        moneyReceived,
        paymentMethods: {
          CASH: sum(financeByBranch.map((row) => row.paymentMethods.CASH)),
          CARD: sum(financeByBranch.map((row) => row.paymentMethods.CARD)),
          INSTAPAY: sum(
            financeByBranch.map((row) => row.paymentMethods.INSTAPAY),
          ),
          BANK_TRANSFER: sum(
            financeByBranch.map((row) => row.paymentMethods.BANK_TRANSFER),
          ),
          ELECTRONIC_WALLET: sum(
            financeByBranch.map((row) => row.paymentMethods.ELECTRONIC_WALLET),
          ),
        },
        expenses,
        cashExpenses,
        nonCashExpenses: formatCents(cents(expenses) - cents(cashExpenses)),
        openingCash: hasCashDay
          ? sum(financeByBranch.map((row) => row.openingCash))
          : null,
        cashMovementIn: sum(financeByBranch.map((row) => row.cashMovementIn)),
        cashMovementOut: sum(financeByBranch.map((row) => row.cashMovementOut)),
        expectedPhysicalCash: hasCashDay
          ? sum(financeByBranch.map((row) => row.expectedPhysicalCash))
          : null,
        actualCountedCash: allClosed
          ? sum(
              financeByBranch.map(
                (row) => row.cashDay?.actualCountedCash ?? "0.00",
              ),
            )
          : null,
        variance,
      },
      alerts: {
        waitingTooLong: appointments.waitingTooLong,
        readyForCheckout: states.READY_FOR_CHECKOUT ?? 0,
        noShowRecovery: followUpAlerts.noShowRecovery,
        overdueFollowUps: followUpAlerts.overdue,
        lowStock: operationalAlerts.lowStock,
        pendingFinance: operationalAlerts.pendingFinance,
        doctorAvailabilityConflicts: scheduledDoctors
          .filter(
            (doctor) =>
              doctor.appointmentsCount > 0 &&
              doctor.availabilityStatus !== "SCHEDULED",
          )
          .reduce((total, doctor) => total + doctor.appointmentsCount, 0),
        cashCloseIssues:
          !hasCashDay || (variance !== null && cents(variance) !== 0n) ? 1 : 0,
      },
    };
  }

  async reviewInvitationJobs(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.require(context, "audit.view");
    const patientId =
      input.patientId === undefined
        ? undefined
        : this.uuid(input.patientId, "patientId");
    return this.repository.reviewInvitationJobs(
      context.clinic.id,
      context.branches.map((branch) => branch.id),
      patientId,
    );
  }

  async ownDoctorSchedule(
    context: AuthContext,
    input: Record<string, unknown>,
  ) {
    this.require(context, "doctor_schedules.view_own");
    const doctorId = await this.repository.doctorIdForUser(
      context.clinic.id,
      context.user.id,
    );
    if (!doctorId)
      throw new AppError(
        "Doctor profile is required",
        403,
        "DOCTOR_PROFILE_REQUIRED",
      );
    return this.schedules.getSchedule(
      context,
      doctorId,
      input.date ? this.date(input.date) : undefined,
    );
  }

  async checkout(
    context: AuthContext,
    appointmentId: string,
    input: Record<string, unknown>,
  ) {
    this.require(context, "checkout.complete");
    const expected = this.version(input.expectedAppointmentVersion);
    const key = this.idempotency(input.idempotencyKey);
    if (input.payment !== undefined) throw this.invalid("payment");
    return this.repository.transaction(async (repo) => {
      const appointment = await repo.lockAppointment(
        context.clinic.id,
        this.uuid(appointmentId, "appointmentId"),
      );
      if (!appointment) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, appointment.branch_id);
      if (
        appointment.journey_state === "COMPLETED" &&
        appointment.checkout_idempotency_key === key
      )
        return repo.appointment(context.clinic.id, appointmentId);
      if (
        appointment.version !== expected ||
        appointment.outcome ||
        appointment.journey_state !== "READY_FOR_CHECKOUT"
      )
        throw this.conflict("CHECKOUT_INVALID_STATE");
      const visit = await repo.visitByAppointment(
        context.clinic.id,
        appointmentId,
      );
      if (!visit || visit.status !== "COMPLETED")
        throw this.conflict("CHECKOUT_INVALID_STATE");
      const unresolvedServices = await repo.unresolvedCompletedServiceLines(
        context.clinic.id,
        visit.id,
      );
      if (unresolvedServices.length)
        throw new AppError(
          "Completed clinical services require financial review before settled checkout",
          409,
          "CHECKOUT_UNRESOLVED_BILLING",
          {
            serviceLineIds: unresolvedServices.map((line) => line.id),
            requiresOwnerPricing: unresolvedServices.some(
              (line) => line.pricing_mode !== "APPROVED_DEFAULT",
            ),
          },
        );
      const checkoutAt = this.now();
      const updated = await repo.updateAppointment(
        context.clinic.id,
        appointmentId,
        expected,
        { journey_state: "COMPLETED", checkout_idempotency_key: key },
        "CHECKOUT_COMPLETED",
        context.user.id,
        { fromState: "READY_FOR_CHECKOUT", toState: "COMPLETED" },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      await repo.audit(
        context.clinic.id,
        context.user.id,
        "CHECKOUT_COMPLETED",
        "APPOINTMENT",
        appointmentId,
        { visitId: visit.id },
      );
      await repo.scheduleReviewInvitation({
        clinic_id: context.clinic.id,
        branch_id: appointment.branch_id,
        patient_id: appointment.patient_id,
        appointment_id: appointment.id,
        visit_id: visit.id,
        purpose: "POST_CHECKOUT_REVIEW",
        status:
          visit.completionType === "INTERRUPTED"
            ? "POLICY_REVIEW_REQUIRED"
            : "PENDING_PROVIDER_CONFIGURATION",
        scheduled_for: new Date(checkoutAt.getTime() + 30 * 60 * 1000),
        checkout_at: checkoutAt,
        source_event: "CHECKOUT_COMPLETED",
        created_by: context.user.id,
      });
      return updated;
    });
  }

  async prepareRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const operationType = this.oneOf(input.operationType, ["EXPENSE", "CASH_MOVEMENT"] as const, "operationType");
    this.require(context, operationType === "EXPENSE" ? "expenses.create" : "cash_movements.create");
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const normalized = operationType === "EXPENSE"
      ? await this.expenseCommand(context, this.repository, command)
      : this.cashMovementCommand(context, command);
    if (input.resourceType !== "BRANCH" || (input.resourceId !== undefined && input.resourceId !== normalized.branchId)) throw this.invalid("resourceId");
    return {
      resourceType: "BRANCH" as const,
      resourceId: normalized.branchId,
      branchId: normalized.branchId,
      operationType,
      idempotencyKey: normalized.key,
      canonicalVersion: 1,
      commandFingerprint: normalized.fingerprint,
      context: {},
      summary: {
        amount: normalized.amount,
        ...("method" in normalized ? { method: normalized.method } : { direction: normalized.direction }),
      },
    };
  }

  async executeRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const operationType = this.oneOf(input.operationType, ["EXPENSE", "CASH_MOVEMENT"] as const, "operationType");
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    return operationType === "EXPENSE"
      ? this.postExpense(context, input.command as Record<string, unknown>)
      : this.postCashMovement(context, input.command as Record<string, unknown>);
  }

  async verifyRecoveryCommand(context: AuthContext, input: Record<string, unknown>) {
    const operationType = this.oneOf(input.operationType, ["EXPENSE", "CASH_MOVEMENT"] as const, "operationType");
    this.require(context, operationType === "EXPENSE" ? "expenses.create" : "cash_movements.create");
    if (!input.command || typeof input.command !== "object" || Array.isArray(input.command)) throw this.invalid("command");
    const command = input.command as Record<string, unknown>;
    const normalized = operationType === "EXPENSE"
      ? await this.expenseCommand(context, this.repository, command)
      : this.cashMovementCommand(context, command);
    const [storedCommand, result] = await Promise.all([
      this.repository.idempotencyCommand(context.clinic.id, operationType, normalized.key),
      operationType === "EXPENSE"
        ? this.repository.expenseByKey(context.clinic.id, normalized.key)
        : this.repository.cashMovementByKey(context.clinic.id, normalized.key),
    ]);
    if (!storedCommand && !result) return { status: "UNKNOWN" as const, operationType };
    if (!storedCommand || !result || Number(storedCommand.canonical_version) !== 1 || storedCommand.request_fingerprint !== normalized.fingerprint || result.branch_id !== normalized.branchId)
      throw this.conflict("IDEMPOTENCY_KEY_REUSE");
    return {
      status: "RECORDED" as const,
      operationType,
      result: { id: result.id, referenceNumber: result.reference_number, amount: this.money(result.amount) },
    };
  }

  async postExpense(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "expenses.create");
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const { branchId, categoryId, amount, method, key, paidTo, description, note, fingerprint } = await this.expenseCommand(context, repo, input);
      const [existing, existingCommand] = await Promise.all([
        repo.expenseByKey(context.clinic.id, key),
        repo.idempotencyCommand(context.clinic.id, "EXPENSE", key),
      ]);
      if (existing || existingCommand) {
        if (
          !existing ||
          !existingCommand ||
          Number(existingCommand.canonical_version) !== 1 ||
          existingCommand.request_fingerprint !== fingerprint
        )
          throw this.conflict("IDEMPOTENCY_KEY_REUSE");
        return existing;
      }
      const claim = await repo.claimIdempotencyCommand(
        context.clinic.id,
        "EXPENSE",
        key,
        fingerprint,
      );
      if (
        Number(claim.row?.canonical_version) !== 1 ||
        claim.row?.request_fingerprint !== fingerprint
      )
        throw this.conflict("IDEMPOTENCY_KEY_REUSE");
      if (!claim.created) {
        const replay = await repo.expenseByKey(context.clinic.id, key);
        if (!replay) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
        return replay;
      }
      await this.assertFinanceWritable(
        repo,
        context.clinic.id,
        branchId,
        method,
        method === "CASH" ? -cents(amount) : 0n,
        operationAt,
      );
      const referenceNumber = await repo.nextFinanceReference(
        context.clinic.id,
        "EXP",
      );
      return repo.createExpense({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        category_id: categoryId,
        amount,
        method,
        paid_to: paidTo,
        description,
        note,
        reference_number: referenceNumber,
        idempotency_key: key,
        created_by: context.user.id,
        occurred_at: operationAt,
      });
    });
  }
  async postCashMovement(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "cash_movements.create");
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const { branchId, amount, direction, reason, key, fingerprint } = this.cashMovementCommand(context, input);
      const [existing, existingCommand] = await Promise.all([
        repo.cashMovementByKey(context.clinic.id, key),
        repo.idempotencyCommand(context.clinic.id, "CASH_MOVEMENT", key),
      ]);
      if (existing || existingCommand) {
        if (
          !existing ||
          !existingCommand ||
          Number(existingCommand.canonical_version) !== 1 ||
          existingCommand.request_fingerprint !== fingerprint ||
          existing.branch_id !== branchId ||
          this.money(existing.amount) !== amount ||
          existing.direction !== direction ||
          existing.reason !== reason
        )
          throw this.conflict("IDEMPOTENCY_KEY_REUSE");
        return existing;
      }
      const claim = await repo.claimIdempotencyCommand(
        context.clinic.id,
        "CASH_MOVEMENT",
        key,
        fingerprint,
      );
      if (
        Number(claim.row?.canonical_version) !== 1 ||
        claim.row?.request_fingerprint !== fingerprint
      )
        throw this.conflict("IDEMPOTENCY_KEY_REUSE");
      if (!claim.created) {
        const replay = await repo.cashMovementByKey(context.clinic.id, key);
        if (
          !replay ||
          replay.branch_id !== branchId ||
          this.money(replay.amount) !== amount ||
          replay.direction !== direction ||
          replay.reason !== reason
        ) throw this.conflict("IDEMPOTENCY_KEY_REUSE");
        return replay;
      }
      await this.assertFinanceDayOpen(
        repo,
        context.clinic.id,
        branchId,
        direction === "IN" ? cents(amount) : -cents(amount),
        operationAt,
      );
      const referenceNumber = await repo.nextFinanceReference(
        context.clinic.id,
        "CSH",
      );
      return repo.createCashMovement({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        amount,
        direction,
        reason,
        reference_number: referenceNumber,
        idempotency_key: key,
        created_by: context.user.id,
        occurred_at: operationAt,
      });
    });
  }
  async reverseExpense(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "expenses.reverse");
    return this.reverseFinance(
      context,
      id,
      input,
      "expenses",
      "expense_reversals",
      "expense_id",
      "EXPENSE_REVERSED",
    );
  }
  async reverseCashMovement(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
  ) {
    this.requireOwner(context, "cash_movements.reverse");
    return this.reverseFinance(
      context,
      id,
      input,
      "cash_movements",
      "cash_movement_reversals",
      "cash_movement_id",
      "CASH_MOVEMENT_REVERSED",
    );
  }
  async financeList(
    context: AuthContext,
    type: "payments" | "expenses" | "cash_movements",
    input: Record<string, unknown>,
  ) {
    this.require(
      context,
      type === "payments"
        ? "payments.view"
        : type === "expenses"
          ? "expenses.view"
          : "cash_movements.view",
    );
    const timezone = await this.timezone(context.clinic.id);
    const date = this.authorizedFinanceDate(context, input.date, timezone);
    const range = this.dayRange(date, timezone);
    const branchIds = input.branchId
      ? [this.branch(context, input.branchId)]
      : context.branches.map((branch) => branch.id);
    const search = input.search
      ? (this.optionalText(input.search, 180) ?? undefined)
      : undefined;
    return this.repository.financeList(
      context.clinic.id,
      type,
      range.start,
      range.end,
      branchIds,
      search,
    );
  }
  async dailySummary(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "cash_day.view");
    const branchId = this.branch(context, input.branchId);
    const timezone = await this.timezone(context.clinic.id);
    const date = this.authorizedFinanceDate(context, input.date, timezone);
    const range = this.dayRange(date, timezone);
    return this.repository.dailySummary(
      context.clinic.id,
      branchId,
      range.start,
      range.end,
      date,
    );
  }
  async openCashDay(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "cash_day.open");
    const branchId = this.branch(context, input.branchId);
    const timezone = await this.timezone(context.clinic.id);
    const date = this.authorizedFinanceDate(context, input.date, timezone);
    const opening = this.moneyAllowZero(input.openingCash);
    return this.repository.transaction(async (repo) => {
      const current = await repo.lockCashDay(context.clinic.id, branchId, date);
      if (current) throw this.conflict("CASH_DAY_ALREADY_EXISTS");
      return repo.openCashDay({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        business_date: date,
        opening_cash: opening,
        status: "OPEN",
        version: 1,
        opened_by: context.user.id,
        opened_at: this.now(),
      });
    });
  }
  async closeCashDay(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "cash_day.close");
    const branchId = this.branch(context, input.branchId);
    const timezone = await this.timezone(context.clinic.id);
    const date = this.authorizedFinanceDate(context, input.date, timezone);
    const actual = this.moneyAllowZero(input.actualCountedCash);
    const note = this.optionalText(input.note, 1000);
    const range = this.dayRange(date, timezone);
    return this.repository.transaction(async (repo) => {
      const current = await repo.lockCashDay(context.clinic.id, branchId, date);
      if (!current || current.status !== "OPEN")
        throw this.conflict("CASH_DAY_NOT_OPEN");
      const summary = await repo.dailySummary(
        context.clinic.id,
        branchId,
        range.start,
        range.end,
        date,
      );
      const expected = summary.expectedPhysicalCash;
      const variance = formatCents(cents(actual) - cents(expected));
      if (variance !== "0.00") throw this.conflict("CASH_DAY_VARIANCE");
      return repo.updateCashDay(
        context.clinic.id,
        current.id,
        {
          expected_closing_cash: expected,
          actual_counted_cash: actual,
          variance,
          status: "CLOSED",
          version: Number(current.version) + 1,
          closed_by: context.user.id,
          closed_at: this.now(),
          note,
        },
        context.user.id,
        "CASH_DAY_CLOSED",
        { branchId, businessDate: date, variance },
      );
    });
  }
  async reopenCashDay(context: AuthContext, input: Record<string, unknown>) {
    this.requireOwner(context, "cash_day.reopen");
    const branchId = this.branch(context, input.branchId);
    const timezone = await this.timezone(context.clinic.id);
    const date = input.date
      ? this.date(input.date)
      : localDateAt(this.now(), timezone);
    const reason = this.requiredText(input.reason, 1000);
    return this.repository.transaction(async (repo) => {
      const current = await repo.lockCashDay(context.clinic.id, branchId, date);
      if (!current || current.status !== "CLOSED")
        throw this.conflict("CASH_DAY_NOT_CLOSED");
      return repo.updateCashDay(
        context.clinic.id,
        current.id,
        {
          status: "OPEN",
          version: Number(current.version) + 1,
          closed_by: null,
          closed_at: null,
          actual_counted_cash: null,
          variance: null,
          reopened_by: context.user.id,
          reopened_at: this.now(),
          reopen_reason: reason,
        },
        context.user.id,
        "CASH_DAY_REOPENED",
        { branchId, businessDate: date, reason },
      );
    });
  }

  private async outcome(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
    outcome: "CANCELLED" | "NO_SHOW",
  ) {
    this.uuid(id, "appointmentId");
    const expected = this.version(input.expectedVersion);
    const reason =
      outcome === "CANCELLED"
        ? this.requiredText(input.reason, 500)
        : this.optionalText(input.reason, 500);
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, id);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (row.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (row.outcome || row.journey_state !== "NOT_STARTED")
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      if (
        outcome === "CANCELLED" &&
        context.roles.includes("CONFIRMATION_AGENT") &&
        !context.roles.includes("OWNER")
      ) {
        const communication = await repo.communication(context.clinic.id, id);
        if (communication?.status !== "CANCEL_REQUESTED")
          throw this.conflict("APPOINTMENT_PATIENT_CANCELLATION_NOT_RECORDED");
      }
      if (
        outcome === "NO_SHOW" &&
        this.now().getTime() <
          new Date(row.planned_start_at).getTime() + 30 * 60_000
      )
        throw this.conflict("APPOINTMENT_NO_SHOW_TOO_EARLY");
      const columns =
        outcome === "CANCELLED"
          ? {
              outcome,
              cancelled_by: context.user.id,
              cancelled_at: this.now(),
              cancellation_reason: reason,
            }
          : { outcome, no_show_by: context.user.id, no_show_at: this.now() };
      const updated = await repo.updateAppointment(
        context.clinic.id,
        id,
        expected,
        columns,
        outcome,
        context.user.id,
        { fromState: row.journey_state, toState: row.journey_state, reason },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      const linkedTask = await repo.followUpByLinkedAppointment(
        context.clinic.id,
        id,
      );
      if (linkedTask)
        await repo.reopenFollowUp(
          context.clinic.id,
          linkedTask.id,
          context.user.id,
          outcome,
        );
      if (outcome === "NO_SHOW" && !linkedTask) {
        const timezone = await this.timezone(context.clinic.id);
        const specialization =
          row.purpose === "ORTHODONTIC_FOLLOW_UP"
            ? "ORTHODONTICS"
            : "PROSTHODONTICS_OTHER";
        const orthodonticCase =
          specialization === "ORTHODONTICS"
            ? await repo.activeOrthodonticCase(
                context.clinic.id,
                row.patient_id,
              )
            : null;
        const preferredDoctorId =
          orthodonticCase?.responsible_doctor_id ?? row.doctor_id;
        const assigned = await repo.eligiblePrimaryAssignee(
          context.clinic.id,
          row.branch_id,
          specialization,
        );
        await repo.createNoShowFollowUp({
          clinic_id: context.clinic.id,
          branch_id: row.branch_id,
          patient_id: row.patient_id,
          source_visit_id: null,
          source_appointment_id: id,
          preferred_doctor_id: preferredDoctorId,
          orthodontic_case_id: orthodonticCase?.id ?? null,
          assigned_employee_id: assigned?.employee_id ?? null,
          due_date: localDateAt(this.now(), timezone),
          reason: "متابعة عدم الحضور",
          reason_type: "NO_SHOW",
          specialization,
          booking_purpose: row.purpose,
          preferred_time_minutes: await repo.appointmentLocalTimeMinutes(
            context.clinic.id,
            id,
          ),
          request_source: "NO_SHOW",
          suggested_duration_minutes: row.planned_duration_minutes,
          status: "OPEN",
          created_by: context.user.id,
        });
      }
      return this.appointmentProjection(context, updated);
    });
  }
  private async transition(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
    from: string,
    to: string,
    event: string,
  ) {
    this.uuid(id, "appointmentId");
    const expected = this.version(input.expectedVersion);
    return this.repository.transaction(async (repo) => {
      const row = await repo.lockAppointment(context.clinic.id, id);
      if (!row) throw this.notFound("APPOINTMENT_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      if (row.version !== expected)
        throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      if (row.outcome || row.journey_state !== from)
        throw this.conflict("APPOINTMENT_INVALID_TRANSITION");
      const updated = await repo.updateAppointment(
        context.clinic.id,
        id,
        expected,
        { journey_state: to },
        event,
        context.user.id,
        { fromState: from, toState: to },
      );
      if (!updated) throw this.conflict("APPOINTMENT_VERSION_CONFLICT");
      return updated;
    });
  }
  private async reverseFinance(
    context: AuthContext,
    id: string,
    input: Record<string, unknown>,
    table: "payments" | "expenses" | "cash_movements",
    reversalTable:
      | "payment_reversals"
      | "expense_reversals"
      | "cash_movement_reversals",
    foreignKey: string,
    action: string,
  ) {
    this.uuid(id, "id");
    const reason = this.requiredText(input.reason, 1000);
    const operationAt = this.now();
    return this.repository.transaction(async (repo) => {
      const row = await repo.financeRecord(context.clinic.id, table, id);
      if (!row) throw this.notFound("FINANCE_RECORD_NOT_FOUND");
      this.assertBranch(context, row.branch_id);
      const cashAdjustment = table === "cash_movements"
        ? (row.direction === "IN" ? -cents(row.amount) : cents(row.amount))
        : row.method === "CASH"
          ? (table === "payments" ? -cents(row.amount) : cents(row.amount))
          : 0n;
      await this.assertFinanceDayOpen(repo, context.clinic.id, row.branch_id, cashAdjustment, operationAt);
      const reversed = await repo.reverseFinance({
        clinicId: context.clinic.id,
        actor: context.user.id,
        table,
        reversalTable,
        foreignKey,
        id,
        reason,
        action,
        reversedAt: operationAt,
      });
      if (!reversed) throw this.conflict("FINANCE_ALREADY_REVERSED");
      return reversed;
    });
  }
  private async assertFinanceDayOpen(
    repo: KnexJourneyRepository,
    clinicId: string,
    branchId: string,
    cashAdjustment = 0n,
    instant = this.now(),
  ) {
    const timezone = await this.timezone(clinicId);
    const date = localDateAt(instant, timezone);
    const day = await repo.lockCashDay(clinicId, branchId, date);
    if (!day || day.status !== "OPEN") throw this.conflict("CASH_DAY_NOT_OPEN");
    await this.assertLockedCashDrawerAdjustment(repo, clinicId, branchId, date, timezone, cashAdjustment);
  }
  private async assertFinanceWritable(
    repo: KnexJourneyRepository,
    clinicId: string,
    branchId: string,
    method: PaymentMethod,
    cashAdjustment = 0n,
    instant = this.now(),
  ) {
    const timezone = await this.timezone(clinicId);
    const date = localDateAt(instant, timezone);
    const day = await repo.lockCashDay(clinicId, branchId, date);
    if (day?.status === "CLOSED") throw this.conflict("CASH_DAY_CLOSED");
    if (method === "CASH" && day?.status !== "OPEN")
      throw this.conflict("CASH_DAY_NOT_OPEN");
    if (method === "CASH")
      await this.assertLockedCashDrawerAdjustment(repo, clinicId, branchId, date, timezone, cashAdjustment);
  }
  private async assertLockedCashDrawerAdjustment(
    repo: KnexJourneyRepository,
    clinicId: string,
    branchId: string,
    businessDate: string,
    timezone: string,
    adjustment: bigint,
  ) {
    const range = this.dayRange(businessDate, timezone);
    const current = await repo.cashDrawerExpectedCents({ clinicId, branchId, businessDate, ...range });
    const resulting = applyCashDrawerAdjustment(current, adjustment);
    if (resulting < 0n) throw this.conflict("CASH_DRAWER_INSUFFICIENT_FUNDS");
    if (resulting > MONEY_NUMERIC_12_2_MAX_CENTS) throw this.conflict("CASH_DRAWER_BALANCE_OUT_OF_RANGE");
  }
  private async bookingDuration(
    context: AuthContext,
    purpose: AppointmentPurpose,
    input: Record<string, unknown>,
    doctorId: string | null | undefined,
    branchId: string,
    patientId?: string,
    repo = this.repository,
  ) {
    if (purpose !== "TREATMENT_SESSION") return APPOINTMENT_PURPOSE_DURATION_MINUTES[purpose];
    if (input.appointmentId) {
      this.require(context, "appointments.reschedule");
      const appointment = await repo.lockAppointment(context.clinic.id, this.uuid(input.appointmentId, "appointmentId"));
      if (!appointment || appointment.branch_id !== branchId || appointment.doctor_id !== doctorId || appointment.purpose !== purpose)
        throw this.notFound("APPOINTMENT_NOT_FOUND");
      return this.duration(appointment.planned_duration_minutes);
    }
    const taskId = this.uuid(input.followUpTaskId, "followUpTaskId");
    const task = await repo.followUpById(context.clinic.id, taskId);
    if (!task) throw this.notFound("FOLLOW_UP_NOT_FOUND");
    await this.assertTaskAccess(context, task, true);
    if (task.branch_id !== branchId || !doctorId || task.preferred_doctor_id !== doctorId ||
        (patientId && task.patient_id !== patientId) || task.booking_purpose !== purpose ||
        task.request_source !== "DOCTOR_RECOMMENDATION" || !task.treatment_plan_item_id)
      throw this.conflict("TREATMENT_REQUEST_CONTEXT_MISMATCH");
    const item = await repo.treatmentSessionItem(context.clinic.id, task.patient_id, task.treatment_plan_item_id);
    if (!item || !["PROPOSED", "IN_PROGRESS"].includes(item.status) || !["PLANNED", "IN_PROGRESS"].includes(item.execution_status))
      throw this.conflict("TREATMENT_SESSION_ITEM_UNAVAILABLE");
    if (item.version !== task.treatment_plan_version) throw this.conflict("TREATMENT_REQUEST_CHANGED");
    if (input.slotExceptionId) {
      const exception = await repo.slotException(context.clinic.id, this.uuid(input.slotExceptionId, "slotExceptionId"), repo !== this.repository);
      if (!exception || exception.follow_up_task_id !== taskId || exception.status !== "APPROVED" || exception.plan_version !== item.version ||
          new Date(exception.starts_at) <= this.now()) throw this.conflict("SLOT_EXCEPTION_STALE");
      if (input.startsLocal && new Date(exception.starts_at).getTime() !== this.toUtc(this.localDateTime(input.startsLocal), await this.timezone(context.clinic.id)).getTime())
        throw this.conflict("SLOT_EXCEPTION_INTERVAL_MISMATCH");
      return this.duration(exception.approved_duration);
    }
    return this.duration(task.suggested_duration_minutes);
  }
  private dispositionFromStoredStatus(value: unknown) {
    return value === "CONFIRMED_BY_PATIENT" ? "CONFIRMED" : value;
  }
  private async assertBookable(
    context: AuthContext,
    patientId: string,
    doctorId: string,
    branchId: string,
    localDate: string,
    start: Date,
    end: Date,
    excludeId?: string,
  ) {
    if (!(await this.repository.patientExists(context.clinic.id, patientId)))
      throw this.notFound("PATIENT_NOT_FOUND");
    const doctor = await this.repository.doctorContext(
      context.clinic.id,
      doctorId,
    );
    if (!doctor) throw this.notFound("DOCTOR_NOT_FOUND");
    if (doctor.status !== "ACTIVE" || doctor.employment_status !== "ACTIVE")
      throw this.conflict("DOCTOR_INACTIVE");
    if (
      !(await this.repository.doctorHasBranch(
        context.clinic.id,
        doctorId,
        branchId,
      ))
    )
      throw new AppError(
        "Doctor is not assigned to branch",
        400,
        "DOCTOR_BRANCH_NOT_ASSIGNED",
      );
    const intervals = await this.schedules.getWorkingIntervalsForBooking(
      context.clinic.id,
      doctorId,
      branchId,
      localDate,
    );
    if (
      !intervals.some(
        (interval) => interval.start <= start && interval.end >= end,
      )
    )
      throw new AppError(
        "Requested time is unavailable",
        409,
        "APPOINTMENT_TIME_UNAVAILABLE",
      );
    const blocking = await this.repository.blockingAppointments(
      context.clinic.id,
      doctorId,
      start,
      end,
      excludeId,
    );
    if (blocking.length)
      throw new AppError(
        "Doctor already has an appointment",
        409,
        "APPOINTMENT_TIME_CONFLICT",
      );
  }
  private async assertAssignedDoctor(context: AuthContext, doctorId: string) {
    const doctor = await this.repository.doctorContext(
      context.clinic.id,
      doctorId,
    );
    if (!doctor || doctor.user_id !== context.user.id)
      throw new AppError(
        "Only the assigned Doctor can perform this action",
        403,
        "APPOINTMENT_ASSIGNED_TO_ANOTHER_DOCTOR",
      );
  }
  private visitProjection(context: AuthContext, visit: any) {
    if (!visit) return null;
    if (context.roles.includes("DOCTOR") && !context.roles.includes("OWNER")) {
      const {
        initialExamination: _initialExamination,
        paymentNotes: _paymentNotes,
        serviceLines = [],
        treatmentPlan,
        ...clinicalVisit
      } = visit;
      return {
        ...clinicalVisit,
        serviceLines: serviceLines.map((line: any) => {
          const {
            referencePrice: _referencePrice,
            actualCharge: _actualCharge,
            priceSource: _priceSource,
            zeroChargeReason: _zeroChargeReason,
            estimatedPriceSuggestion: _estimatedPriceSuggestion,
            restoration,
            ...clinicalLine
          } = line;
          return {
            ...clinicalLine,
            ...(restoration ? {
              restoration: {
                mode: restoration.mode,
                materialCode: restoration.materialCode,
                prostheticUnitCount: restoration.prostheticUnitCount,
              },
            } : {}),
          };
        }),
        treatmentPlan: treatmentPlan ? {
          ...treatmentPlan,
          items: treatmentPlan.items.map((item: any) => {
            const {
              estimatedCost: _estimatedCost,
              billingUnit: _billingUnit,
              financialActivationType: _financialActivationType,
              orthodonticBillingRelationship: _orthodonticBillingRelationship,
              ...clinicalItem
            } = item;
            return clinicalItem;
          }),
        } : null,
      };
    }
    const clinical =
      context.permissions.includes("patients.view_clinical") ||
      context.permissions.includes("clinical.visit.edit");
    return clinical
      ? visit
      : {
          id: visit.id,
          appointmentId: visit.appointmentId,
          patientId: visit.patientId,
          doctorId: visit.doctorId,
          doctorName: visit.doctorName,
          purpose: visit.purpose,
          branchId: visit.branchId,
          status: visit.status,
          version: visit.version,
          startedAt: visit.startedAt,
          endedAt: visit.endedAt,
          serviceLines: visit.serviceLines,
          needsFollowUp: visit.needsFollowUp,
          recommendedDate: visit.recommendedDate,
          suggestedDurationMinutes: visit.suggestedDurationMinutes,
          preferredDoctorId: visit.preferredDoctorId,
          followUpSpecialization: visit.followUpSpecialization,
          followUpBookingPurpose: visit.followUpBookingPurpose,
          followUpPreferredTimeMinutes: visit.followUpPreferredTimeMinutes,
          administrativeHandoffNote: visit.administrativeHandoffNote,
          administrativeDiagnosisSummary: visit.administrativeDiagnosisSummary,
          paymentNotes: visit.paymentNotes,
        };
  }
  private orthodonticProjection(
    data: any,
    currentVisit: any,
    page: number,
    limit: number,
  ) {
    const canReadDiagnosticDocuments=data.contextCanReadDiagnosticDocuments===true;
    const diagnostics=(data.diagnostics??[]).map((request:any)=>this.diagnosticProjection(request,Number(data.orthodonticCase?.version??0),canReadDiagnosticDocuments));
    const activeDiagnostics=diagnostics.filter((item:any)=>item.status!=="CANCELLED");
    const diagnosticsValid=activeDiagnostics.length>0&&activeDiagnostics.every((item:any)=>item.status==="REVIEWED"&&item.reviewValid);
    const workflowStage=!activeDiagnostics.length?"ASSESSMENT":activeDiagnostics.some((item:any)=>item.status==="REQUESTED")?"WAITING_FOR_DIAGNOSTICS":!diagnosticsValid?"DIAGNOSTICS_READY":data.currentProposal?"TREATMENT_PROPOSED":"ASSESSMENT_COMPLETE";
    return {
      appointment: {
        id: data.appointment.id,
        patientId: data.appointment.patient_id,
        patientName: data.appointment.patient_name,
        fileNumber: data.appointment.file_number,
        doctorId: data.appointment.doctor_id,
        doctorName: data.appointment.doctor_name,
        branchId: data.appointment.branch_id,
        plannedStartAt: data.appointment.planned_start_at,
        journeyState: data.appointment.journey_state,
        outcome: data.appointment.outcome,
        purpose: data.appointment.purpose,
        version: Number(data.appointment.version),
      },
      orthodonticCase: data.orthodonticCase
        ? {
            id: data.orthodonticCase.id,
            patientId: data.orthodonticCase.patient_id,
            responsibleDoctorId: data.orthodonticCase.responsible_doctor_id,
            responsibleDoctorName: data.orthodonticCase.responsible_doctor_name,
            treatmentPlanId: data.orthodonticCase.treatment_plan_id,
            diagnosisSummary: data.orthodonticCase.diagnosis_summary,
            actualStartDate: data.orthodonticCase.actual_start_date
              ? calendarDate(data.orthodonticCase.actual_start_date)
              : null,
            clinicalStage: data.orthodonticCase.clinical_stage,
            clinicalProgressStatus: data.orthodonticCase.clinical_progress_status,
            estimatedDurationMonths:
              data.orthodonticCase.estimated_duration_months,
            status: data.orthodonticCase.status,
            version: Number(data.orthodonticCase.version),
            createdAt: data.orthodonticCase.created_at,
          }
        : null,
      currentVisit,
      workflowStage,
      diagnostics,
      diagnosticAttachments:canReadDiagnosticDocuments?(data.diagnosticAttachments??[]).map((row:any)=>({id:row.id,title:row.title,category:row.category,documentDate:row.document_date?calendarDate(row.document_date):null,availableAt:row.available_at})):[],
      currentProposal:data.currentProposal?this.proposalProjection(data.currentProposal,Number(data.orthodonticCase.version)):null,
      notes: data.notes.map((note: any) => ({
        id: note.id,
        visitId: note.visit_id,
        authorDoctorName: note.author_doctor_name,
        mainNote: note.main_note,
        upperArchNote: note.upper_arch_note,
        lowerArchNote: note.lower_arch_note,
        patientInstructions: note.patient_instructions,
        nextStepNote: note.next_step_note,
        outcome: note.outcome,
        finalizedAt: note.finalized_at,
        addenda: note.addenda.map((item: any) => ({
          id: item.id,
          clarification: item.clarification,
          reason: item.reason,
          authorDoctorName: item.author_doctor_name,
          createdAt: item.created_at,
        })),
      })),
      pagination: {
        page,
        limit,
        total: data.total,
        hasMore: page * limit < data.total,
      },
    };
  }
  private async orthodonticMutationTarget(repo:KnexJourneyRepository,context:AuthContext,appointmentValue:string,expectedCaseVersion:number,permissionGroups:string[][]){
    const appointmentId=this.uuid(appointmentValue,"appointmentId");
    const appointment=await repo.lockAuthorizedDoctorAppointmentMutation(context.clinic.id,appointmentId,context.user.id,permissionGroups);
    if(!appointment||!ORTHODONTIC_CONTEXT_PURPOSE_SET.has(appointment.purpose))throw this.notFound("ORTHODONTIC_WORKSPACE_NOT_FOUND");
    const orthodonticCase=await repo.lockActiveOrthodonticCase(context.clinic.id,appointment.patient_id);
    if(!orthodonticCase||orthodonticCase.responsible_doctor_id!==appointment.doctor_id||orthodonticCase.origin_branch_id!==appointment.branch_id)throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
    if(Number(orthodonticCase.version)!==expectedCaseVersion)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
    return {appointment,orthodonticCase};
  }
  private async orthodonticDocumentLinkTarget(repo:KnexJourneyRepository,context:AuthContext,appointmentValue:string,expectedCaseVersion:number){
    const appointmentId=this.uuid(appointmentValue,"appointmentId");
    const appointment=await repo.lockAuthorizedDoctorAppointmentMutation(
      context.clinic.id,
      appointmentId,
      context.user.id,
      [
        ["patients.view_clinical"],
        ["patient_documents.list"],
        ["patient_documents.upload_clinical"],
        ["patient_documents.download_clinical"],
      ],
    );
    if(!appointment||!ORTHODONTIC_CONTEXT_PURPOSE_SET.has(appointment.purpose))throw this.notFound("ORTHODONTIC_WORKSPACE_NOT_FOUND");
    const orthodonticCase=await repo.lockActiveOrthodonticCase(context.clinic.id,appointment.patient_id);
    if(!orthodonticCase||orthodonticCase.responsible_doctor_id!==appointment.doctor_id||orthodonticCase.origin_branch_id!==appointment.branch_id)throw this.notFound("ORTHODONTIC_CASE_NOT_FOUND");
    if(Number(orthodonticCase.version)!==expectedCaseVersion)throw this.conflict("ORTHODONTIC_CASE_VERSION_CONFLICT");
    return {appointment,orthodonticCase};
  }
  private diagnosticProjection(row:any,caseVersion:number,includeResults=true){return {id:row.id,caseId:row.case_id,requestedStudy:row.requested_study,clinicalReason:row.clinical_reason,status:row.status,reviewValid:row.status==="REVIEWED"&&row.has_available_result===true,reviewedFindings:row.reviewed_findings??null,reviewedAt:row.reviewed_at??null,createdAt:row.created_at,caseVersion,results:[...(includeResults?(row.results??[]).map((result:any)=>({id:result.id,evidenceKind:"DIGITAL",attachmentId:result.attachment_id,title:result.title,category:result.category,documentDate:result.document_date?calendarDate(result.document_date):null,note:null,linkedAt:result.linked_at})):[]),...(row.paperResults??[]).map((result:any)=>({id:result.id,evidenceKind:"PAPER",attachmentId:null,title:result.title,category:null,documentDate:result.document_date?calendarDate(result.document_date):null,note:result.note??null,linkedAt:result.received_at}))]};}
  private proposalProjection(row:any,caseVersion:number){return {id:row.id,caseId:row.case_id,version:Number(row.version),status:row.status,proposedTreatment:row.proposed_treatment,expectedDurationMonths:Number(row.expected_duration_months),followUpIntervalDays:Number(row.follow_up_interval_days),followUpDurationMinutes:Number(row.follow_up_duration_minutes),createdAt:row.created_at,caseVersion};}
  private visitDraft(input: Record<string, unknown>): VisitDraftInput {
    if (input.paymentNotes !== undefined) throw this.invalid("paymentNotes");
    const lines = Array.isArray(input.serviceLines)
      ? input.serviceLines.map((raw) => {
          if (!raw || typeof raw !== "object")
            throw this.invalid("serviceLines");
          const line = raw as Record<string, unknown>;
          this.rejectUnexpected(line, [
            "clientLineId",
            "serviceId",
            "treatmentPlanItemId",
            "executionOutcome",
            "clinicalStatus",
            "quantity",
            "toothNumbers",
            "surfaces",
            "note",
          ]);
          const toothNumbers = Array.isArray(line.toothNumbers)
            ? [
                ...new Set(
                  line.toothNumbers.map((value) =>
                    this.integer(value, "toothNumbers"),
                  ),
                ),
              ].sort((a, b) => a - b)
            : [];
          if (toothNumbers.some((value) => value < 1 || value > 32))
            throw this.invalid("toothNumbers");
          const surfaces = Array.isArray(line.surfaces)
            ? [
                ...new Set(
                  line.surfaces.map((surface) =>
                    this.oneOf(
                      surface,
                      [
                        "MESIAL",
                        "DISTAL",
                        "OCCLUSAL",
                        "BUCCAL",
                        "LINGUAL",
                      ] as const,
                      "surfaces",
                    ),
                  ),
                ),
              ]
            : [];
          const treatmentPlanItemId =
            line.treatmentPlanItemId == null || line.treatmentPlanItemId === ""
              ? null
              : this.uuid(line.treatmentPlanItemId, "treatmentPlanItemId");
          const executionOutcome = treatmentPlanItemId
            ? this.oneOf(
                line.executionOutcome,
                ["PARTIAL", "COMPLETE"] as const,
                "executionOutcome",
              )
            : null;
          const derivedClinicalStatus = executionOutcome === "PARTIAL"
            ? "IN_PROGRESS"
            : executionOutcome === "COMPLETE"
              ? "COMPLETED"
              : "COMPLETED";
          const clinicalStatus = this.oneOf(
            line.clinicalStatus ?? derivedClinicalStatus,
            ["PLANNED", "IN_PROGRESS", "COMPLETED"] as const,
            "clinicalStatus",
          );
          if (
            executionOutcome &&
            clinicalStatus !== (executionOutcome === "PARTIAL" ? "IN_PROGRESS" : "COMPLETED")
          ) throw this.invalid("clinicalStatus");
          const quantity = line.quantity == null
            ? 1
            : this.integer(line.quantity, "quantity");
          if (quantity < 1 || quantity > 100) throw this.invalid("quantity");
          return {
            clientLineId: line.clientLineId
              ? this.uuid(line.clientLineId, "clientLineId")
              : line.treatmentPlanItemId
                ? (() => { throw this.invalid("clientLineId"); })()
                : randomUUID(),
            serviceId: this.uuid(line.serviceId, "serviceId"),
            treatmentPlanItemId,
            executionOutcome,
            clinicalStatus,
            quantity,
            toothNumbers,
            surfaces,
            note: this.optionalText(line.note, 2000),
          };
        })
      : [];
    const needsFollowUp = Boolean(input.needsFollowUp);
    const recommendedDate = input.recommendedDate
      ? this.date(input.recommendedDate)
      : null;
    if (needsFollowUp && !recommendedDate)
      throw this.invalid("recommendedDate");
    const rawPlan = input.treatmentPlan;
    let treatmentPlan: VisitDraftInput["treatmentPlan"] = null;
    if (rawPlan !== undefined && rawPlan !== null) {
      if (typeof rawPlan !== "object" || Array.isArray(rawPlan))
        throw this.invalid("treatmentPlan");
      const plan = rawPlan as Record<string, unknown>;
      if (!Array.isArray(plan.items)) throw this.invalid("treatmentPlan.items");
      treatmentPlan = {
        expectedVersion:
          plan.expectedVersion === null
            ? null
            : this.version(plan.expectedVersion),
        notes: this.optionalText(plan.notes, 5000),
        items: plan.items.map((raw, index) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw this.invalid("treatmentPlan.items");
          const item = raw as Record<string, unknown>;
          if (item.estimatedCost !== undefined)
            throw this.invalid("treatmentPlan.items.estimatedCost");
          const itemId = item.id ? this.uuid(item.id, "treatmentPlanItemId") : null;
          if (!itemId && item.approvalStatus !== undefined && item.approvalStatus !== "PENDING")
            throw this.invalid("treatmentPlan.items.approvalStatus");
          const toothNumber =
            item.toothNumber == null || item.toothNumber === ""
              ? null
              : this.integer(item.toothNumber, "toothNumber");
          if (toothNumber !== null && (toothNumber < 1 || toothNumber > 32))
            throw this.invalid("toothNumber");
          const surfaces = Array.isArray(item.surfaces)
            ? item.surfaces.map((surface) =>
                this.oneOf(
                  surface,
                  [
                    "MESIAL",
                    "DISTAL",
                    "OCCLUSAL",
                    "BUCCAL",
                    "LINGUAL",
                  ] as const,
                  "surfaces",
                ),
              )
            : [];
          return {
            id: itemId,
            serviceId: item.serviceId
              ? this.uuid(item.serviceId, "serviceId")
              : null,
            description: this.requiredText(item.description, 500),
            sequence: index + 1,
            notes: this.optionalText(item.notes, 2000),
            toothNumber,
            surfaces,
            priority: this.oneOf(
              item.priority ?? "NORMAL",
              ["LOW", "NORMAL", "HIGH", "URGENT"] as const,
              "priority",
            ),
            estimatedCost: null,
            approvalStatus: this.oneOf(
              item.approvalStatus ?? "PENDING",
              ["PENDING", "APPROVED", "DECLINED"] as const,
              "approvalStatus",
            ),
            executionStatus: this.oneOf(
              item.executionStatus ?? "PLANNED",
              ["PLANNED", "IN_PROGRESS", "COMPLETED", "SKIPPED"] as const,
              "executionStatus",
            ),
          };
        }),
      };
    }
    let orthodonticNote: VisitDraftInput["orthodonticNote"];
    if (input.orthodonticNote !== undefined) {
      if (
        !input.orthodonticNote ||
        typeof input.orthodonticNote !== "object" ||
        Array.isArray(input.orthodonticNote)
      )
        throw this.invalid("orthodonticNote");
      const note = input.orthodonticNote as Record<string, unknown>;
      orthodonticNote = {
        mainNote: this.optionalText(note.mainNote, 20000),
        upperArchNote: this.optionalText(note.upperArchNote, 10000),
        lowerArchNote: this.optionalText(note.lowerArchNote, 10000),
        patientInstructions: this.optionalText(note.patientInstructions, 10000),
        nextStepNote: this.optionalText(note.nextStepNote, 10000),
      };
    }
    return {
      followUpPlanItemId: needsFollowUp && input.followUpBookingPurpose === "TREATMENT_SESSION" ? this.uuid(input.followUpPlanItemId, "followUpPlanItemId") : null,
      followUpPlanVersion: needsFollowUp && input.followUpBookingPurpose === "TREATMENT_SESSION" ? this.version(input.followUpPlanVersion) : null,
      reason: this.optionalText(input.reason, 2000),
      diagnosis: this.optionalText(input.diagnosis, 5000),
      doctorNotes: this.optionalText(input.doctorNotes, 10000),
      administrativeHandoffNote: this.optionalText(
        input.administrativeHandoffNote,
        2000,
      ),
      administrativeDiagnosisSummary: this.optionalText(
        input.administrativeDiagnosisSummary,
        1000,
      ),
      paymentNotes: null,
      needsFollowUp,
      followUpReason: needsFollowUp
        ? this.requiredText(input.followUpReason, 1000)
        : null,
      recommendedDate,
      suggestedDurationMinutes:
        input.suggestedDurationMinutes == null
          ? null
          : this.duration(input.suggestedDurationMinutes),
      preferredDoctorId: input.preferredDoctorId
        ? this.uuid(input.preferredDoctorId, "preferredDoctorId")
        : null,
      followUpSpecialization: needsFollowUp
        ? this.oneOf(
            input.followUpSpecialization,
            FOLLOW_UP_SPECIALIZATIONS,
            "followUpSpecialization",
          )
        : null,
      followUpBookingPurpose: needsFollowUp
        ? this.oneOf(
            input.followUpBookingPurpose,
            APPOINTMENT_PURPOSES,
            "followUpBookingPurpose",
          )
        : null,
      followUpPreferredTimeMinutes:
        input.followUpPreferredTimeMinutes == null
          ? null
          : this.minute(input.followUpPreferredTimeMinutes),
      outcome:
        input.outcome == null || input.outcome === ""
          ? null
          : this.oneOf(
              input.outcome,
              ["PERFORMED_SERVICES", "CONSULTATION_NO_PROCEDURE"] as const,
              "outcome",
            ),
      serviceLines: lines,
      treatmentPlan,
      ...(orthodonticNote ? { orthodonticNote } : {}),
    };
  }
  private subtract(
    base: Array<{ start: Date; end: Date }>,
    blocked: Array<{ start: Date; end: Date }>,
  ) {
    let result = base;
    for (const block of blocked)
      result = result.flatMap((item) => {
        if (block.start >= item.end || block.end <= item.start) return [item];
        const values = [];
        if (item.start < block.start)
          values.push({ start: item.start, end: block.start });
        if (block.end < item.end)
          values.push({ start: block.end, end: item.end });
        return values;
      });
    return result;
  }
  private async timezone(clinicId: string) {
    const value = await this.repository.clinicTimezone(clinicId);
    if (!value) throw this.invalid("timezone");
    return value;
  }
  private dayRange(date: string, timezone: string) {
    return {
      start: this.toUtc(`${date}T00:00`, timezone),
      end: this.toUtc(`${addLocalDays(date, 1)}T00:00`, timezone),
    };
  }
  private dateDistance(from: string, to: string) {
    return Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000,
    );
  }
  private toUtc(value: string, timezone: string) {
    try {
      return zonedLocalDateTimeToUtc(value, timezone);
    } catch {
      throw this.invalid("startsLocal");
    }
  }
  private date(value: unknown) {
    try {
      if (typeof value !== "string") throw new Error();
      return assertLocalDate(value);
    } catch {
      throw this.invalid("date");
    }
  }
  private localDateTime(value: unknown) {
    if (typeof value !== "string" || !LOCAL_DATE_TIME.test(value))
      throw this.invalid("startsLocal");
    return value;
  }
  private duration(value: unknown) {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > 720
    )
      throw this.invalid("durationMinutes");
    return value;
  }
  private minute(value: unknown) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 1439)
      throw this.invalid("preferredTimeMinutes");
    return number;
  }
  private queryDuration(value: unknown) {
    return this.duration(this.integer(value, "durationMinutes"));
  }
  private integer(value: unknown, field: string) {
    const number = Number(value);
    if (!Number.isInteger(number)) throw this.invalid(field);
    return number;
  }
  private version(value: unknown) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
      throw this.invalid("expectedVersion");
    return value;
  }
  private positiveVersion(value: unknown, field: string) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
      throw this.invalid(field);
    return value;
  }
  private async expenseCommand(context: AuthContext, repository: KnexJourneyRepository, input: Record<string, unknown>) {
    const branchId = this.branch(context, input.branchId);
    const categoryId = this.uuid(input.categoryId, "categoryId");
    const category = await repository.expenseCategory(context.clinic.id, categoryId);
    if (!category) throw this.notFound("EXPENSE_CATEGORY_NOT_FOUND");
    const amount = this.money(input.amount);
    const method = this.method(input.method);
    const key = this.idempotency(input.idempotencyKey);
    const paidTo = this.optionalText(input.paidTo, 160);
    const description = category.name === "أخرى"
      ? this.requiredText(input.description, 240)
      : this.optionalText(input.description, 240);
    const note = this.optionalText(input.note, 1000);
    const fingerprint = financialCommandFingerprint("EXPENSE", {
      clinicId: context.clinic.id,
      branchId,
      categoryId,
      currency: "EGP",
      amount,
      method,
      paidTo,
      description,
      note,
    });
    return { branchId, categoryId, amount, method, key, paidTo, description, note, fingerprint };
  }

  private cashMovementCommand(context: AuthContext, input: Record<string, unknown>) {
    const branchId = this.branch(context, input.branchId);
    const amount = this.money(input.amount);
    const direction = this.oneOf(input.direction, ["IN", "OUT"] as const, "direction");
    const reason = this.requiredText(input.reason, 1000);
    const key = this.idempotency(input.idempotencyKey);
    const fingerprint = financialCommandFingerprint("CASH_MOVEMENT", {
      clinicId: context.clinic.id,
      branchId,
      currency: "EGP",
      amount,
      direction,
      reason,
    });
    return { branchId, amount, direction, reason, key, fingerprint };
  }

  private idempotency(value: unknown) {
    if (
      typeof value !== "string" ||
      value.trim().length < 8 ||
      value.trim().length > 120
    )
      throw this.invalid("idempotencyKey");
    return value.trim();
  }
  private appointmentRequestFingerprint(input: {
    clinicId: string;
    branchId: string;
    patientId: string;
    doctorId: string;
    start: Date;
    duration: number;
    source: AppointmentSource;
    purpose: AppointmentPurpose;
    serviceId: string | null;
    followUpTaskId: string | null;
    waitlistRequestId: string | null;
    patientAgreed: boolean;
    slotExceptionId: string | null;
  }) {
    return createHash("sha256")
      .update(JSON.stringify([
        APPOINTMENT_REQUEST_CANONICAL_VERSION,
        input.clinicId,
        input.branchId,
        input.patientId,
        input.doctorId,
        input.start.toISOString(),
        input.duration,
        input.source,
        input.purpose,
        input.serviceId,
        input.followUpTaskId,
        input.waitlistRequestId,
        input.patientAgreed,
        input.slotExceptionId,
      ]), "utf8")
      .digest("hex");
  }
  private method(value: unknown) {
    return this.oneOf(value, PAYMENT_METHODS, "method") as PaymentMethod;
  }
  private money(value: unknown) {
    if (typeof value !== "string" || !MONEY.test(value) || cents(value) <= 0n)
      throw this.invalid("amount");
    return formatCents(cents(value));
  }
  private moneyAllowZero(value: unknown) {
    if (typeof value !== "string" || !MONEY.test(value))
      throw this.invalid("actualCharge");
    return formatCents(cents(value));
  }
  private oneOf<T extends string>(
    value: unknown,
    options: readonly T[],
    field: string,
  ): T {
    if (typeof value !== "string" || !options.includes(value as T))
      throw this.invalid(field);
    return value as T;
  }
  private requiredText(value: unknown, max: number) {
    const text = this.optionalText(value, max);
    if (!text) throw this.invalid("text");
    return text;
  }
  private optionalText(value: unknown, max: number) {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.trim().length > max)
      throw this.invalid("text");
    return value.trim() || null;
  }
  private futureInstant(value: unknown) {
    if (typeof value !== "string") throw this.invalid("nextRetryAt");
    const instant = new Date(value);
    if (Number.isNaN(instant.getTime()) || instant <= this.now())
      throw this.invalid("nextRetryAt");
    return instant;
  }
  private uuid(value: unknown, field: string) {
    if (typeof value !== "string" || !UUID.test(value))
      throw this.invalid(field);
    return value;
  }
  private optionalUuid(value: unknown) {
    return value === undefined || value === null || value === ""
      ? undefined
      : this.uuid(value, "id");
  }
  private branch(context: AuthContext, value: unknown) {
    const id = this.uuid(value, "branchId");
    this.assertBranch(context, id);
    return id;
  }
  private assertBranch(context: AuthContext, id: string) {
    if (!context.branches.some((branch) => branch.id === id))
      throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");
  }
  private async assertTaskAccess(
    context: AuthContext,
    task: any,
    booking: boolean,
    knownEmployeeId?: string,
  ) {
    this.assertBranch(context, task.branch_id);
    if (
      context.roles.includes("OWNER") ||
      (booking && context.roles.includes("RECEPTION"))
    )
      return;
    const employeeId =
      knownEmployeeId ??
      (await this.repository.employeeIdForUser(
        context.clinic.id,
        context.user.id,
      ));
    if (!employeeId || task.assigned_employee_id !== employeeId)
      throw new AppError(
        "Follow-up is assigned to another employee",
        403,
        "FOLLOW_UP_ASSIGNEE_FORBIDDEN",
      );
  }
  private require(context: AuthContext, permission: string) {
    if (!context.permissions.includes(permission))
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
  }
  private async assertLiveAppointmentMutationAuthorization(
    repository: KnexJourneyRepository,
    context: AuthContext,
    branchId: string,
    permissionCode: string,
  ) {
    const authorized = await repository.lockAppointmentMutationAuthorization(
      context.clinic.id,
      context.user.id,
      branchId,
      permissionCode,
    );
    if (!authorized)
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
  }
  private requireOwner(context: AuthContext, permission: string) {
    if (
      !context.roles.includes("OWNER") ||
      !context.permissions.includes(permission)
    )
      throw new AppError("Owner permission is required", 403, "AUTH_FORBIDDEN");
  }
  private requireReceptionHandoffAccess(context: AuthContext) {
    if (
      !context.roles.some((role) => role === "RECEPTION" || role === "OWNER") ||
      !context.permissions.includes("checkout.complete")
    )
      throw new AppError(
        "Reception handoff access is required",
        403,
        "AUTH_FORBIDDEN",
      );
  }
  private requireCallCenter(context: AuthContext) {
    if (!context.roles.includes("CALL_CENTER"))
      throw new AppError(
        "Call Center access is required",
        403,
        "AUTH_FORBIDDEN",
      );
  }
  private requireAppointmentCommunicator(context: AuthContext) {
    if (
      !context.roles.some((role) =>
        ["CALL_CENTER", "CONFIRMATION_AGENT"].includes(role),
      )
    )
      throw new AppError(
        "Appointment communication access is required",
        403,
        "AUTH_FORBIDDEN",
      );
  }
  private requireAny(context: AuthContext, permissions: string[]) {
    if (
      !permissions.some((permission) =>
        context.permissions.includes(permission),
      )
    )
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
  }
  private receptionHandoffProjection(handoff: any) {
    return {
      id: handoff.id,
      branch_id: handoff.branch_id,
      visit_id: handoff.visit_id,
      appointment_id: handoff.appointment_id,
      patient_id: handoff.patient_id,
      doctor_id: handoff.doctor_id,
      patient_name: handoff.patient_name,
      file_number: handoff.file_number,
      doctor_name: handoff.doctor_name,
      follow_up_needed: handoff.follow_up_needed,
      follow_up_date: handoff.follow_up_date,
      preferred_doctor_id: handoff.preferred_doctor_id,
      call_center_follow_up_needed: handoff.call_center_follow_up_needed,
      status: handoff.status,
      created_at: handoff.created_at,
    };
  }
  private receptionOnly(context: AuthContext) {
    return (
      context.roles.includes("RECEPTION") && !context.roles.includes("OWNER")
    );
  }
  private authorizedFinanceDate(
    context: AuthContext,
    value: unknown,
    timezone: string,
  ) {
    const today = localDateAt(this.now(), timezone);
    const date = value === undefined ? today : this.date(value);
    if (this.receptionOnly(context) && date !== today)
      throw new AppError(
        "Reception daily finance is limited to today's clinic business date",
        403,
        "RECEPTION_FINANCE_TODAY_ONLY",
        { businessDate: today },
      );
    return date;
  }
  private appointmentProjection(context: AuthContext, appointment: any) {
    if (
      appointment &&
      context.roles.includes("DOCTOR") &&
      !context.roles.includes("OWNER")
    ) {
      const {
        phone: _phone,
        communicationStatus: _communicationStatus,
        communicationNote: _communicationNote,
        noShowFollowUpStatus: _noShowFollowUpStatus,
        lastContactResult: _lastContactResult,
        lastContactAt: _lastContactAt,
        lastContactActor: _lastContactActor,
        lastContactNote: _lastContactNote,
        nextRetryAt: _nextRetryAt,
        contactAttemptCount: _contactAttemptCount,
        failedContactAttemptCount: _failedContactAttemptCount,
        noShowReason: _noShowReason,
        rebookResult: _rebookResult,
        quotedAmount: _quotedAmount,
        quotedAt: _quotedAt,
        quoteSource: _quoteSource,
        initialExamination: _initialExamination,
        ...doctorSafe
      } = appointment;
      return doctorSafe;
    }
    if (
      !appointment ||
      !context.roles.some((role) =>
        ["CALL_CENTER", "CONFIRMATION_AGENT"].includes(role),
      ) ||
      context.roles.includes("OWNER")
    )
      return appointment;
    const {
      quotedAmount: _quotedAmount,
      quotedAt: _quotedAt,
      quoteSource: _quoteSource,
      initialExamination: _initialExamination,
      ...safe
    } = appointment;
    return safe;
  }
  private cashierHandoffProjection(context: AuthContext, appointment: any, visit: any) {
    if (!appointment) throw this.notFound("APPOINTMENT_NOT_FOUND");
    const {
      id,
      clinicId,
      branchId,
      branchName,
      patientId,
      patientName,
      fileNumber,
      doctorId,
      doctorName,
      doctorSpecialty,
      plannedStartAt,
      plannedEndAt,
      durationMinutes,
      source,
      purpose,
      journeyState,
      outcome,
      version,
      patientClassification,
      visitStartedAt,
      visitEndedAt,
    } = appointment;
    return {
      appointment: {
        id,
        clinicId,
        branchId,
        branchName,
        patientId,
        patientName,
        fileNumber,
        doctorId,
        doctorName,
        doctorSpecialty,
        plannedStartAt,
        plannedEndAt,
        durationMinutes,
        source,
        purpose,
        journeyState,
        outcome,
        version,
        patientClassification,
        visitStartedAt,
        visitEndedAt,
      },
      visit: this.visitProjection(context, visit),
    };
  }
  private rejectUnexpected(input: Record<string, unknown>, allowed: string[]) {
    const fields = Object.keys(input).filter(
      (field) => !allowed.includes(field),
    );
    if (fields.length)
      throw new AppError(
        "Unsupported appointment fields",
        400,
        "JOURNEY_INVALID_INPUT",
        { fields },
      );
  }
  private invalid(field: string) {
    return new AppError(`Invalid ${field}`, 400, "JOURNEY_INVALID_INPUT", {
      field,
    });
  }
  private conflict(code: string) {
    if (code === "ORTHODONTIC_CASE_REQUIRED") {
      return new AppError("حالة التقويم المرتبطة غير نشطة أو غير متاحة لهذه الزيارة. راجع سجل الحالة مع الإدارة قبل استكمال الزيارة؛ لم يتم تغيير السجل تلقائيًا.", 409, code);
    }
    return new AppError("Operation conflicts with current state", 409, code);
  }
  private notFound(code: string) {
    return new AppError("Record was not found", 404, code);
  }
  private translateConstraint(error: unknown): never {
    if (
      typeof error === "object" &&
      error &&
      "constraint" in error &&
      String((error as { constraint?: string }).constraint) ===
        "appointments_doctor_time_exclusion"
    )
      throw new AppError(
        "Doctor already has an appointment",
        409,
        "APPOINTMENT_TIME_CONFLICT",
      );
    throw error;
  }
}
