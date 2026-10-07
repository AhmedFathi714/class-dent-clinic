# Backend

Backend service for the Class Dent Clinic Management System.

The backend will expose the REST API used by the internal clinic application and any future integrations.

## Planned Stack

- Node.js
- Express
- TypeScript
- PostgreSQL

Database access tooling will be selected before database implementation begins.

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

A possible structure:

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

Business logic should not be placed directly inside route handlers.

Routes should mainly:

1. Receive the request.
2. Validate the input.
3. Call the relevant application service.
4. Return the response.

Business logic should remain inside the relevant domain module.

## Current Status

Backend implementation has not started yet.

The current phase is project planning and architecture.
