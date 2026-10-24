# Class Dent Frontend

Arabic-first, RTL receptionist interface for the Class Dent Clinic Management System.

## Run locally

```bash
npm install
npm run dev
```

The development server starts on `http://localhost:5173`.

## Available scripts

- `npm run dev` — start the Vite development server.
- `npm run build` — type-check and create a production build.
- `npm run preview` — preview the production build locally.
- `npm run lint` — run ESLint.
- `npm test -- --run` — run frontend unit tests once.
- `npm run test:e2e` — run the available browser tests.

## Current scope

The frontend currently contains:

- FOUND-01: real login/session state, password lifecycle, protected routes, permission-aware navigation, user administration, and 403 handling.
- Patient Core: API-backed search, creation, profile, and administrative history.
- Reception Today and Appointments: structural workspaces with clearly marked mock operational data; booking and journey actions are not connected yet.
- Accounts: placeholder pending Finance API; no mock financial transactions presented as real.

Authentication, roles, branches, and permissions come from the backend session. The current Reception navigation is استقبال اليوم، الحجوزات، المرضى، الحسابات.

Current decisions: [Reception](../docs/product/reception.md), [Appointments](../docs/product/appointments.md), [Patients](../docs/product/patients.md). The FE/REC briefs under `docs/frontend/` are historical and marked Superseded.
