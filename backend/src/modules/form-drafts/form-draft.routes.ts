import { Router, type NextFunction, type Response } from 'express'
import { AppError } from '../../shared/errors/appError'
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from '../../shared/middleware/auth.middleware'
import { FormDraftService } from './form-draft.service'

export function createFormDraftRouter(auth: RequestAuthenticator, service = new FormDraftService()) {
  const router = Router()
  router.use(requireAuth(auth))
  const handle = (work: (req: AuthenticatedRequest) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.json({ success: true, data: await work(req) }) } catch (error) { next(error) }
  }
  const context = (req: AuthenticatedRequest) => { if (!req.auth) throw new AppError('Authentication is required', 401, 'AUTH_UNAUTHENTICATED'); return req.auth }
  router.get('/:kind/:scopeKey', handle((req) => service.get(context(req), String(req.params.kind), String(req.params.scopeKey))))
  router.put('/:kind/:scopeKey', handle((req) => service.save(context(req), String(req.params.kind), String(req.params.scopeKey), req.body as Record<string, unknown>)))
  router.delete('/:kind/:scopeKey', handle((req) => service.remove(context(req), String(req.params.kind), String(req.params.scopeKey))))
  return router
}
