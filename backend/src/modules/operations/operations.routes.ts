import { Router } from 'express'
import type { RequestAuthenticator } from '../../shared/middleware/auth.middleware'
import { requireAuth } from '../../shared/middleware/auth.middleware'
import type { OperationsService } from './application/operations.service'
import { OperationsController } from './operations.controller'

export function createOperationsRouter(auth:RequestAuthenticator,service:OperationsService){const router=Router(),controller=new OperationsController(service);router.use(requireAuth(auth));router.get('/work-center',controller.list);router.post('/work-center/:sourceType/:sourceId/snooze',controller.snooze);return router}
