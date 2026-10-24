# ADR-001: Use a Modular Monolith Architecture

## Status

Accepted

## Date

2026-10-07

## Context

Class Dent Clinic Management System contains several business domains:

- Finance
- Patients
- Doctors
- Appointments
- Reception
- Clinical Visits
- Inventory
- Suppliers
- Call Center
- Reports

The product may support multiple clinics in the future.

However, the first version is being developed by a single developer and will initially serve one clinic.

The architecture should keep the code organized while avoiding unnecessary infrastructure complexity.

## Options Considered

### Option 1: Traditional Monolith

One Express application organized globally by technical responsibility.

Example:

```text
controllers/
services/
routes/
repositories/
```

Advantages:

- Simple to start.
- Easy to deploy.
- Low infrastructure cost.

Disadvantages:

As the application grows, code from unrelated business areas can become tightly coupled and harder to maintain.

---

### Option 2: Modular Monolith

The system runs as one backend application and uses one primary database.

However, the source code is separated by business domain.

Example:

```text
modules/
├── finance/
├── patients/
├── doctors/
├── appointments/
├── inventory/
└── reports/
```

Each module owns the business logic related to its domain.

---

### Option 3: Microservices

Each major domain becomes an independent service.

Example:

```text
Patient Service
Finance Service
Appointment Service
Inventory Service
```

Advantages:

- Independent deployments.
- Independent scaling.
- Strong service boundaries.

Disadvantages:

Microservices introduce additional complexity:

- Multiple deployments
- Service-to-service communication
- Distributed authentication
- Distributed transactions
- More difficult debugging
- More infrastructure
- Higher operational cost

The first version does not require these capabilities.

## Decision

We will use a Modular Monolith architecture.

The backend runs as one Node.js / Express / TypeScript REST application with PostgreSQL and Knex using SQL-first migrations. The frontend uses React / TypeScript / Vite. The design is multi-clinic ready, with branch-aware operations.

The application will be organized into independent business modules.

Within each module, Controller handles HTTP concerns; Service / Use Case owns business rules and Transaction boundaries; Repository owns database access. External technology belongs behind an adapter when that separation provides present value. Backend permissions are authoritative. Do not introduce microservices, Kafka, CQRS, Event Sourcing, Redis, or distributed locks without a measured need.

Example:

```text
src/
├── modules/
│   ├── auth/
│   ├── users/
│   ├── patients/
│   ├── finance/
│   ├── doctors/
│   ├── appointments/
│   ├── visits/
│   ├── inventory/
│   └── reports/
│
├── shared/
├── jobs/
├── app.ts
└── server.ts
```

## Why This Decision

A Modular Monolith provides a good balance between:

- Simplicity
- Maintainability
- Development speed
- Clear business boundaries
- Low infrastructure complexity

It fits the current situation because:

- The project has one developer.
- The product is still in its first version.
- The initial number of users will be limited.
- Business requirements may change while the clinic starts using the system.

## Consequences

### Positive

- Simple deployment.
- Easier local development.
- Database transactions remain straightforward.
- Lower infrastructure cost.
- Easier debugging than microservices.
- Business domains remain separated.
- Modules may be extracted into services later if necessary.

### Negative

- All modules are deployed together.
- Modules cannot be scaled independently.
- Module boundaries must be actively maintained.
- Poorly structured modules can still create coupling.

## Trade-off

We accept lower deployment independence in exchange for significantly lower operational and development complexity.

## When to Revisit This Decision

The decision should be reconsidered if:

- The engineering team becomes significantly larger.
- Some modules require independent scaling.
- Modules require different infrastructure.
- Deployment frequency becomes difficult to manage.
- The application becomes an operational bottleneck.
