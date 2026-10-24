import { Router } from 'express'
import type { RequestAuthenticator } from '../../../shared/middleware/auth.middleware'
import { requireAuth } from '../../../shared/middleware/auth.middleware'
import { AgreementController } from './agreement.controller'
import type { AgreementService } from './agreement.service'

export function createAgreementRouter(auth: RequestAuthenticator, service: AgreementService) {
  const router = Router(), controller = new AgreementController(service)
  router.use(requireAuth(auth))
  router.post('/preview', controller.preview)
  router.get('/patients/:patientId', controller.patientAgreements)
  router.post('/', controller.createDraft)
  router.patch('/:id', controller.updateDraft)
  router.post('/:id/submit-review', controller.submitReview)
  router.post('/:id/acceptance', controller.recordAcceptance)
  router.post('/:id/activate', controller.activate)
  router.post('/obligations/:id/due-date-amendments', controller.requestDueDateAmendment)
  router.post('/due-date-amendments/:id/approve', controller.approveDueDateAmendment)
  router.post('/due-date-amendments/:id/reject', controller.rejectDueDateAmendment)
  return router
}
