import type { NextFunction, Request, Response } from 'express'
import { AppError } from '../../shared/errors/appError'
import type { AuthenticatedRequest } from '../../shared/middleware/auth.middleware'
import type { PatientLinkService } from './application/patient-link.service'

export class PatientLinkController {
  constructor(private readonly service: PatientLinkService) {}
  create = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(201).json({ success: true, data: await this.service.create(this.context(req), req.body) }) } catch (error) { next(error) } }
  list = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.list(this.context(req), String(req.params.patientId)) }) } catch (error) { next(error) } }
  revoke = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.revoke(this.context(req), String(req.params.id)) }) } catch (error) { next(error) } }
  preview = async (req: Request, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.preview(String(req.params.token)) }) } catch (error) { next(error) } }
  act = async (req: Request, res: Response, next: NextFunction) => { try { res.json({ success: true, data: await this.service.act(String(req.params.token), req.body) }) } catch (error) { next(error) } }
  private context(request: AuthenticatedRequest) { if (!request.auth) throw new AppError('Authentication is required', 401, 'AUTH_UNAUTHENTICATED'); return request.auth }
}
