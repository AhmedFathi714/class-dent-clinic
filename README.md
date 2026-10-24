# Class Dent Clinic Management System

A full-stack dental clinic management system designed to manage the clinic's daily operations from one centralized platform.

The system will cover financial operations, patients, doctors, appointments, reception workflows, clinical visits, inventory, suppliers, call center operations, reporting, and the clinic's public website.

## Project Goal

The goal of this project is to replace scattered clinic workflows such as paper records, WhatsApp conversations, and spreadsheets with one centralized system.

The system should allow:

- Each employee to have their own account.
- Each role to access only the information required for their job.
- Patient history to be stored in one place.
- Financial transactions to be tracked clearly.
- Clinic operations to be monitored by the owner.
- Additional branches to be supported in the future.

## Main Modules

- Finance & Daily Cash Management
- Patients & Medical Records
- Doctors & Schedules
- Appointments & Reception
- Clinical Visits & Treatment Plans
- Inventory & Suppliers
- Owner Dashboard & Reports
- Call Center & Follow-ups
- Clinic Website & Articles

## User Roles

Initial system roles:

- Owner / Admin
- Reception
- Doctor
- Call Center Agent
- Inventory User

Additional roles may be introduced later based on clinic requirements.

## Development Strategy

The project will be developed incrementally instead of building the entire system before testing.

Current development order:

Foundation / Auth / RBAC / Branch → Patient Core → Doctors → Services Catalog → Doctor Schedule / Availability → Appointment Engine → Booking UI → Reception Operations → Clinical Visit / Doctor Handoff → Finance → Follow-up / Call Center → Inventory → Reporting.

The public website remains a separate future scope. Finance is not implemented yet and requires its own safety review before coding.

## Tech Stack

### Frontend

- React
- TypeScript
- Vite

### Backend

- Node.js
- Express
- TypeScript

### Database

- PostgreSQL

### Architecture

- Modular Monolith
- REST API

## Repository Structure

```text
class-dent-project/
├── frontend/
├── backend/
├── docs/
│   ├── requirements/
│   ├── diagrams/
│   ├── adr/
│   ├── database/
│   └── product/
├── AGENTS.md
├── .env.example
├── .gitignore
└── README.md
```

## Current Status

Auth and Patient Core have backend/frontend implementations. Reception Today and Appointments still contain clearly marked mock operational data; Accounts awaits Finance. Doctor, Appointment, Services, Clinical, and Finance backends are not implemented.

Start with [engineering guidelines](docs/engineering-guidelines.md), [architecture ADR](docs/adr/001-modular-monolith.md), [naming conventions](docs/database/naming-conventions.md), and the relevant [product contracts](docs/product/). Historical frontend briefs are not the current source of Business Rules.
