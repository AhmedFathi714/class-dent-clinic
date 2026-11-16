import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorMiddleware } from '../../shared/middleware/error.middleware';
import { createRetiredCrmRouter } from './crm-retirement.routes';

describe('V1 standalone Leads retirement', () => {
  it.each([
    ['get', '/leads'],
    ['post', '/leads'],
    ['get', '/recognition'],
    ['post', '/leads/00000000-0000-4000-8000-000000000001/book'],
  ] as const)('%s %s cannot reach historical Lead operations', async (method, path) => {
    const app = express();
    app.use(express.json());
    app.use('/api/crm', createRetiredCrmRouter());
    app.use(errorMiddleware);

    const response = await request(app)[method](`/api/crm${path}`).send({ fullName: 'Synthetic only' });
    expect(response.status).toBe(410);
    expect(response.body.error.code).toBe('CRM_LEADS_RETIRED');
  });
});
