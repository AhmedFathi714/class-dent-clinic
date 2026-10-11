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
- `npm run test:e2e` — run the authentication browser tests.

## Current scope

The frontend currently contains:

- FOUND-01: real login/session state, password lifecycle, protected routes, permission-aware navigation, user administration, and 403 handling.
- FE-002: the receptionist daily-accounting dashboard using realistic mock data.
- REC-001/002/003: operational Reception workspaces with appointment tracking, patient search, status actions, payments, daily closing, and realistic mock business data.

Authentication, roles, branches, and permissions come from the backend session. Reception business records remain mocked until their backend slices are implemented.

See [`../docs/frontend/fe-001-app-shell.md`](../docs/frontend/fe-001-app-shell.md) for the feature brief, data contract, business rules, and acceptance criteria.

See [`../docs/frontend/fe-002-reception-dashboard.md`](../docs/frontend/fe-002-reception-dashboard.md) for the dashboard feature brief and data contract.

See [`../docs/frontend/rec-001-reception-today-workspace.md`](../docs/frontend/rec-001-reception-today-workspace.md) for the daily reception workspace feature brief and data contract.
