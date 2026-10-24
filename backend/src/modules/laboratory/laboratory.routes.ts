import { Router } from 'express';
import { AppError } from '../../shared/errors/appError';

export function createLaboratoryRouter() {
  const router = Router();
  // Retire all methods and nested legacy URLs without touching historical storage.
  router.use((_request, _response, next) => next(new AppError('Internal laboratory is not available in V1', 410, 'LABORATORY_RETIRED')));
  return router;
}
