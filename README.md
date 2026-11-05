# Class Dent Clinic Management System

A full-stack dental clinic management system designed to manage the clinic's daily operations from one centralized platform.

The repository contains the connected internal clinic ERP. The first operational release exposes the approved Reception, Call Center, Patient, Doctor, Finance and Owner workflows; deferred modules remain in source but are intentionally absent from V1 navigation.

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
- Supplier Finance (Inventory delivery remains deferred)
- Owner Dashboard & Reports
- Call Center & Follow-ups
- Clinic Website & Articles

## User Roles

Approved system roles:

- Owner (two equal, independent accounts; no Admin role)
- Reception
- Doctor
- Call Center
- Confirmation Agent
- Finance Viewer

Do not introduce additional roles without an approved permission contract.

## Development Strategy

The project will be developed incrementally instead of building the entire system before testing.

Current development order:

Foundation / Auth / RBAC / Branch → Patient Core → Doctors → Services Catalog → Doctor Schedule / Availability → Appointment Engine → Booking UI → Reception Operations → Clinical Visit / Doctor Handoff → Finance → Follow-up / Call Center → Inventory → Reporting.

The public website, Inventory and daily-supplies UI, HR and Payroll are outside the first operational release navigation. Their historical code and migrations are preserved. Supplier Finance remains part of Core V1.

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

The current candidate includes Auth/RBAC, Patient 360, CRM/Call Center, Booking/Schedule, Reception, digital Doctor workflows, Treatment/Orthodontics, Patient Accounts, Finance/Cashier, Daily Cash, Refunds, Supplier Finance and Reports. Reception transcription of Doctor-written services or prices is explicitly outside Core V1. Production infrastructure and document-upload security prerequisites are not yet configured.

Start with [engineering guidelines](docs/engineering-guidelines.md), [architecture ADR](docs/adr/001-modular-monolith.md), [naming conventions](docs/database/naming-conventions.md), the relevant [product contracts](docs/product/), and the [first operational release runbook](docs/release/first-operational-release.md). Historical frontend briefs are not the current source of Business Rules.
