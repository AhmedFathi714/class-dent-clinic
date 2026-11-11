import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import type { JourneyService } from "./application/journey.service";

export class JourneyController {
  constructor(private readonly service: JourneyService) {}
  listAppointments = this.handle((req) => this.service.listAppointments(this.context(req), req.query as Record<string, unknown>));
  availability = this.handle((req) => this.service.availability(this.context(req), req.query as Record<string, unknown>));
  listSlotExceptions = this.handle((req) => this.service.listSlotExceptions(this.context(req)));
  requestSlotException = this.handle((req) => this.service.requestSlotException(this.context(req), this.body(req)), 201);
  decideSlotException = this.handle((req) => this.service.decideSlotException(this.context(req), String(req.params.id), this.body(req)));
  nearestAvailability = this.handle((req) => this.service.nearestAvailability(this.context(req), req.query as Record<string, unknown>));
  createAppointment = this.handle((req) => this.service.createAppointment(this.context(req), this.body(req)), 201);
  setCommunication = this.handle((req) => this.service.setCommunication(this.context(req), String(req.params.id), this.body(req)));
  reschedule = this.handle((req) => this.service.reschedule(this.context(req), String(req.params.id), this.body(req)));
  cancel = this.handle((req) => this.service.cancel(this.context(req), String(req.params.id), this.body(req)));
  noShow = this.handle((req) => this.service.noShow(this.context(req), String(req.params.id), this.body(req)));
  correctOutcome = this.handle((req) => this.service.correctOutcome(this.context(req), String(req.params.id), this.body(req)));
  checkIn = this.handle((req) => this.service.checkIn(this.context(req), String(req.params.id), this.body(req)));
  waiting = this.handle((req) => this.service.markWaiting(this.context(req), String(req.params.id), this.body(req)));
  leftBeforeSeen = this.handle((req) => this.service.markLeftBeforeSeen(this.context(req), String(req.params.id), this.body(req)));
  startVisit = this.handle((req) => this.service.startVisit(this.context(req), String(req.params.id), this.body(req)), 201);
  getVisit = this.handle((req) => this.service.getVisit(this.context(req), String(req.params.id)));
  saveVisit = this.handle((req) => this.service.saveVisit(this.context(req), String(req.params.id), this.body(req)));
  reviewCaseContext = this.handle((req) => this.service.reviewCaseContext(this.context(req), String(req.params.id), this.body(req)));
  sendVisitToCashier = this.handle((req) => this.service.sendVisitToCashier(this.context(req), String(req.params.id), this.body(req)));
  confirmCashierPayment = this.handle((req) => this.service.confirmCashierPayment(this.context(req), String(req.params.id), this.body(req)));
  completeVisit = this.handle((req) => this.service.completeVisit(this.context(req), String(req.params.id), this.body(req)));
  interruptVisit = this.handle((req) => this.service.interruptVisit(this.context(req), String(req.params.id), this.body(req)));
  orthodonticFiles = this.handle((req) => this.service.orthodonticFiles(this.context(req), req.query as Record<string, unknown>));
  orthodonticWorkspace = this.handle((req) => this.service.orthodonticWorkspace(this.context(req), String(req.params.id), req.query as Record<string, unknown>));
  createOrthodonticCase = this.handle((req) => this.service.createOrthodonticCase(this.context(req), String(req.params.id), this.body(req)), 201);
  requestOrthodonticDiagnostic = this.handle((req) => this.service.requestOrthodonticDiagnostic(this.context(req), String(req.params.id), this.body(req)), 201);
  linkOrthodonticDiagnosticResult = this.handle((req) => this.service.linkOrthodonticDiagnosticResult(this.context(req), String(req.params.id), String(req.params.requestId), this.body(req)), 201);
  recordOrthodonticPaperDiagnosticResult = this.handle((req) => this.service.recordOrthodonticPaperDiagnosticResult(this.context(req), String(req.params.id), String(req.params.requestId), this.body(req)), 201);
  reviewOrthodonticDiagnostic = this.handle((req) => this.service.reviewOrthodonticDiagnostic(this.context(req), String(req.params.id), String(req.params.requestId), this.body(req)));
  proposeOrthodonticTreatment = this.handle((req) => this.service.proposeOrthodonticTreatment(this.context(req), String(req.params.id), this.body(req)), 201);
  transitionOrthodonticCase = this.handle((req) => this.service.transitionOrthodonticCase(this.context(req), String(req.params.id), this.body(req)));
  addOrthodonticAddendum = this.handle((req) => this.service.addOrthodonticAddendum(this.context(req), String(req.params.id), this.body(req)), 201);
  addVisitAddendum = this.handle((req) => this.service.addVisitAddendum(this.context(req), String(req.params.id), this.body(req)), 201);
  receptionHandoffs = this.handle((req) => this.service.receptionHandoffs(this.context(req), req.query as Record<string, unknown>));
  acknowledgeReceptionHandoff = this.handle((req) => this.service.acknowledgeReceptionHandoff(this.context(req), String(req.params.id)));
  patientJourney = this.handle((req) => this.service.patientJourney(this.context(req), String(req.params.id)));
  createReceptionFollowUpRequest = this.handle((req) => this.service.createReceptionFollowUpRequest(this.context(req), String(req.params.id), this.body(req)), 201);
  listFollowUps = this.handle((req) => this.service.listFollowUps(this.context(req), req.query as Record<string, unknown>));
  recordContactAttempt = this.handle((req) => this.service.recordContactAttempt(this.context(req), String(req.params.id), this.body(req)), 201);
  reassignFollowUp = this.handle((req) => this.service.reassignFollowUp(this.context(req), String(req.params.id), this.body(req)));
  recordPatientContactAttempt = this.handle((req) => this.service.recordPatientContactAttempt(this.context(req), String(req.params.id), this.body(req)), 201);
  expenseCategories = this.handle((req) => this.service.expenseCategories(this.context(req)));
  checkout = this.handle((req) => this.service.checkout(this.context(req), String(req.params.id), this.body(req)));
  postExpense = this.handle((req) => this.service.postExpense(this.context(req), this.body(req)), 201);
  postCashMovement = this.handle((req) => this.service.postCashMovement(this.context(req), this.body(req)), 201);
  reverseExpense = this.handle((req) => this.service.reverseExpense(this.context(req), String(req.params.id), this.body(req)));
  reverseCashMovement = this.handle((req) => this.service.reverseCashMovement(this.context(req), String(req.params.id), this.body(req)));
  listPayments = this.handle((req) => this.service.financeList(this.context(req), "payments", req.query as Record<string, unknown>));
  listExpenses = this.handle((req) => this.service.financeList(this.context(req), "expenses", req.query as Record<string, unknown>));
  listCashMovements = this.handle((req) => this.service.financeList(this.context(req), "cash_movements", req.query as Record<string, unknown>));
  dailySummary = this.handle((req) => this.service.dailySummary(this.context(req), req.query as Record<string, unknown>));
  closeCashDay = this.handle((req) => this.service.closeCashDay(this.context(req), this.body(req)), 201);
  openCashDay = this.handle((req) => this.service.openCashDay(this.context(req), this.body(req)), 201);
  reopenCashDay = this.handle((req) => this.service.reopenCashDay(this.context(req), this.body(req)));
  ownerDashboard = this.handle((req) => this.service.ownerDashboard(this.context(req), req.query as Record<string, unknown>));
  reviewInvitationJobs = this.handle((req) => this.service.reviewInvitationJobs(this.context(req), req.query as Record<string, unknown>));
  ownDoctorSchedule = this.handle((req) => this.service.ownDoctorSchedule(this.context(req), req.query as Record<string, unknown>));

  private handle(work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }); } catch (error) { next(error); } }; }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED"); return req.auth; }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new AppError("Invalid request body", 400, "JOURNEY_INVALID_INPUT"); return req.body as Record<string, unknown>; }
}
