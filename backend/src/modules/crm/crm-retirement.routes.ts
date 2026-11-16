import { Router } from 'express';
import { AppError } from '../../shared/errors/appError';

export function createRetiredCrmRouter() {
  const router = Router();
  // Keep historical CRM data and code intact while making the standalone V1
  // Leads surface unavailable from every HTTP method and nested legacy URL.
  router.use((_request, _response, next) => next(new AppError(
    'Standalone lead management is not available in V1',
    410,
    'CRM_LEADS_RETIRED',
  )));
  return router;
}
