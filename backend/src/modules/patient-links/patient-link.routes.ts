import { Router, type Request } from 'express'
import type { RateLimiter } from '../auth/contracts/rate-limiter'
import { authRateLimit } from '../auth/middleware/auth-rate-limit.middleware'
import { requireAuth, type RequestAuthenticator } from '../../shared/middleware/auth.middleware'
import type { PatientLinkService } from './application/patient-link.service'
import { PatientLinkController } from './patient-link.controller'

const minutes = (value: number) => value * 60_000

export function createPatientLinkRouter(auth: RequestAuthenticator, rateLimiter: RateLimiter, service: PatientLinkService) {
  const router = Router()
  const controller = new PatientLinkController(service)
  const publicLimit = authRateLimit(rateLimiter, { action: 'PATIENT_ACTION_LINK', limit: 30, windowMs: minutes(15), key: (request: Request) => request.ip ?? 'unknown' })
  router.get('/public/:token', publicLimit, controller.preview)
  router.post('/public/:token/action', publicLimit, controller.act)
  router.use(requireAuth(auth))
  router.post('/', controller.create)
  router.get('/patients/:patientId', controller.list)
  router.post('/:id/revoke', controller.revoke)
  return router
}
