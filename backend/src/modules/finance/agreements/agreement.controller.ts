import type { NextFunction, Response } from 'express'
import { AppError } from '../../../shared/errors/appError'
import type { AuthenticatedRequest } from '../../../shared/middleware/auth.middleware'
import type { AgreementService } from './agreement.service'

export class AgreementController {
  constructor(private readonly service: AgreementService) {}
  preview = this.handle((req) => this.service.preview(this.context(req), this.body(req)))
  patientAgreements = this.handle((req) => this.service.patientAgreements(this.context(req), String(req.params.patientId)))
  createDraft = this.handle((req) => this.service.createDraft(this.context(req), this.body(req)), 201)
  updateDraft = this.handle((req) => this.service.updateDraft(this.context(req), String(req.params.id), this.body(req)))
  submitReview = this.handle((req) => this.service.submitReview(this.context(req), String(req.params.id), this.body(req)))
  recordAcceptance = this.handle((req) => this.service.recordAcceptance(this.context(req), String(req.params.id), this.body(req)))
  activate = this.handle((req) => this.service.activate(this.context(req), String(req.params.id), this.body(req)))
  requestDueDateAmendment = this.handle((req) => this.service.requestDueDateAmendment(this.context(req), String(req.params.id), this.body(req)), 201)
  approveDueDateAmendment = this.handle((req) => this.service.reviewDueDateAmendment(this.context(req), String(req.params.id), this.body(req), true))
  rejectDueDateAmendment = this.handle((req) => this.service.reviewDueDateAmendment(this.context(req), String(req.params.id), this.body(req), false))
  private handle(work: (req: AuthenticatedRequest) => Promise<unknown> | unknown, status = 200) { return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(status).json({ success: true, data: await work(req) }) } catch (error) { next(error) } } }
  private context(req: AuthenticatedRequest) { if (!req.auth) throw new AppError('Authentication is required', 401, 'AUTH_UNAUTHENTICATED'); return req.auth }
  private body(req: AuthenticatedRequest) { if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new AppError('Invalid request body', 400, 'ORTHODONTIC_AGREEMENT_INVALID_INPUT'); return req.body as Record<string, unknown> }
}
