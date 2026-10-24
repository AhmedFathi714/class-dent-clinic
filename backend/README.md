# Backend

Backend service for the Class Dent Clinic Management System.

The backend will expose the REST API used by the internal clinic application and any future integrations.

## Stack

- Node.js
- Express
- TypeScript
- PostgreSQL
- Knex with SQL-first migrations

The V1 modular Backend includes Auth, Patient, Doctor/Schedule, Journey/Clinical, Finance, Documents, Inventory, Suppliers, Compensation, Notifications and Reports modules.

## Explicit local environment selection

Never switch databases by copying values between environment files. Select the intended local profile explicitly:

```bash
npm run dev       # loads .env and labels the runtime development
npm run dev:uat   # loads .env.uat.local and requires class_dent_v1_human_uat
```

Startup compares the tracked `database/migrations/*.js` set with `knex_migrations` and fails before listening when migrations are pending or repository history is missing. It never applies migrations automatically. Review, back up and migrate the selected database as a separate operator action.

## Architecture

The backend will use a Modular Monolith architecture.

The application will run as one backend service while keeping business domains separated into independent modules.

Planned modules include:

```text
auth
users
clinics
branches
patients
finance
doctors
appointments
visits
treatments
inventory
suppliers
call-center
reports
notifications
```

The module structure follows this pattern where needed:

```text
src/
├── modules/
│   ├── auth/
│   ├── users/
│   ├── clinics/
│   ├── patients/
│   ├── finance/
│   ├── doctors/
│   ├── appointments/
│   ├── visits/
│   ├── inventory/
│   └── reports/
│
├── shared/
│   ├── middleware/
│   ├── errors/
│   ├── database/
│   ├── permissions/
│   └── utils/
│
├── jobs/
├── app.ts
└── server.ts
```

## Backend Responsibilities

The backend will be responsible for:

- Authentication
- Authorization
- Role-based permissions
- Business rules
- Database access
- Patient management
- Financial transactions
- Appointment management
- Doctor schedules
- Clinical records
- Inventory management
- Supplier accounts
- Reporting
- Audit logs
- Background jobs
- Notifications

## Development Rule

Business logic should not be placed directly inside route handlers. Controller handles HTTP concerns, Service / Use Case owns business rules and Transaction boundaries, and Repository owns data access. Backend permissions are authoritative.

Routes should mainly:

1. Receive the request.
2. Validate the input.
3. Call the relevant application service.
4. Return the response.

Business logic should remain inside the relevant domain module.

See [engineering guidelines](../docs/engineering-guidelines.md), [ADR-001](../docs/adr/001-modular-monolith.md), and [product contracts](../docs/product/) before adding a module.

## Isolated PostgreSQL Journey Test

The critical journey suite must never run against the Development database. Run it through the disposable database harness only:

```bash
ALLOW_TEST_DB_RESET=true npm run test:journey:isolated
```

The harness creates a unique database whose name ends in `_test`, runs tracked migrations, loads synthetic seed data, executes the journey integration suite, and drops that database. The suite refuses to start unless `NODE_ENV=test`, `ALLOW_TEST_DB_RESET=true`, `RUN_DB_INTEGRATION=true`, and `DB_NAME` exactly matches the explicit `TEST_DATABASE_NAME` ending in `_test`.

## Production build and start

```bash
npm ci
npm run build
NODE_ENV=production CLASS_DENT_ENVIRONMENT=production npm start
```

The compiled entry point is `dist/src/server.js`. Keep the tracked `database/migrations/` directory in the release artifact and run reviewed migrations as an explicit deployment step, never as an automatic destructive startup action. `/api/health` is the liveness endpoint and `/api/health/ready` verifies PostgreSQL readiness.

See [V1 deployment decision sheet](../docs/release/v1-deployment-decision.md) for backup, private storage, proxy, gateway and activation requirements.
