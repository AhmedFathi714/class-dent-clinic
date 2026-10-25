import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorMiddleware } from '../../shared/middleware/error.middleware';
import { createLaboratoryRouter } from './laboratory.routes';

describe('V1 laboratory retirement', () => {
  const app = express();
  app.use('/api/laboratory', createLaboratoryRouter());
  app.use(errorMiddleware);
  for (const role of ['OWNER', 'DOCTOR', 'RECEPTION', 'CALL_CENTER', 'CONFIRMATION_AGENT']) {
    for (const method of ['get', 'post', 'patch', 'delete'] as const) {
      it(`${role}: ${method} cannot reach historical laboratory operations`, async () => {
        for (const path of ['', '/synthetic-id', '/synthetic-id/transition']) {
          const response = await request(app)[method](`/api/laboratory${path}`).set('Authorization', `Bearer synthetic-${role}`);
          expect(response.status).toBe(410);
          expect(response.body.error.code).toBe('LABORATORY_RETIRED');
        }
      });
    }
  }
});
