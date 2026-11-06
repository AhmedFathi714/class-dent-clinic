import { Router, type NextFunction, type Response } from 'express'
import { AppError } from '../../shared/errors/appError'
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from '../../shared/middleware/auth.middleware'
import { FinancialRecoveryService } from './financial-recovery.service'

export function createFinancialRecoveryRouter(auth: RequestAuthenticator, service: FinancialRecoveryService) {
  const router = Router()
  router.use(requireAuth(auth))
  const context = (req: AuthenticatedRequest) => { if (!req.auth) throw new AppError('Authentication is required', 401, 'AUTH_UNAUTHENTICATED'); return req.auth }
  const handle = (work: (req: AuthenticatedRequest) => Promise<unknown>, status = 200) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(status).json({ success: true, data: await work(req) }) } catch (error) { next(error) }
  }
  router.get('/', handle((req) => service.list(context(req))))
  router.get('/:id', handle((req) => service.get(context(req), String(req.params.id))))
  router.post('/', handle((req) => service.create(context(req), req.body as Record<string, unknown>), 201))
  router.post('/:id/verify', handle((req) => service.verify(context(req), String(req.params.id))))
  router.post('/:id/execute', handle((req) => service.execute(context(req), String(req.params.id))))
  return router
}
