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

1. Project Foundation
2. Finance V1
3. Patients
4. Doctors & Schedules
5. Appointments & Reception
6. Clinical Visits & Treatment Plans
7. Finance V2
8. Inventory & Suppliers
9. Owner Dashboard & Reports
10. Call Center & Follow-ups
11. Clinic Website

## First Milestone — Finance V1

The first usable release will focus on the clinic's most urgent requirement: daily financial tracking.

Reception will be able to:

- Record patient payments.
- Record clinic expenses.
- Select payment methods.
- View today's transactions.
- View today's collected amount by payment method.

The Owner will be able to:

- Navigate between dates.
- View previous transactions.
- Review all financial activity.
- Void or correct incorrect transactions.
- Access management-level financial information.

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
│   └── database/
├── .env.example
├── .gitignore
└── README.md
```

## Current Status

Planning and architecture phase.

The project requirements, architecture, workflows, and technical decisions are being documented before implementation begins.
