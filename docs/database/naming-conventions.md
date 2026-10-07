# Database and Code Naming Conventions

The purpose of this document is to keep naming consistent across the project.

Consistency is more important than personal preference.

## PostgreSQL Naming

PostgreSQL tables and columns will use:

```text
snake_case
```

Examples:

```text
patients
patient_payments
expense_categories
doctor_schedules
treatment_plans
stock_movements
```

## Table Names

Use plural nouns.

Good:

```text
patients
users
appointments
payments
suppliers
```

Avoid:

```text
patient
tbl_patients
patientTable
```

## Column Names

Use `snake_case`.

Examples:

```text
file_number
phone_number
clinic_id
branch_id
created_at
updated_at
```

## Primary Keys

Use:

```text
id
```

Examples:

```text
patients.id
appointments.id
payments.id
```

Internal database IDs should not contain business meaning.

Patient file numbers should be stored separately.

Example:

```text
id
file_number
```

## Foreign Keys

Use:

```text
<entity>_id
```

Examples:

```text
patient_id
doctor_id
clinic_id
branch_id
user_id
```

## Timestamps

Common timestamps:

```text
created_at
updated_at
```

Additional timestamps may include:

```text
cancelled_at
completed_at
voided_at
archived_at
```

## Boolean Fields

Boolean names should clearly describe a true or false condition.

Examples:

```text
is_active
is_verified
is_archived
```

Avoid unclear names such as:

```text
active_flag
status_bool
```

## Status Fields

Use domain-specific status names where necessary.

Examples:

```text
appointment_status
treatment_status
payment_status
```

Avoid overly generic names when a record contains multiple status concepts.

## TypeScript Naming

Variables and functions use:

```text
camelCase
```

Examples:

```ts
patientId;
paymentMethod;
createAppointment();
calculateBalance();
```

Types, interfaces, classes, and React components use:

```text
PascalCase
```

Examples:

```ts
Patient;
Appointment;
PaymentMethod;
CreatePatientInput;
PatientProfile;
```

## Backend File Names

Use descriptive lowercase names:

```text
patient.controller.ts
patient.service.ts
patient.routes.ts
patient.repository.ts
patient.schema.ts
```

## Frontend Component Files

React component files may use PascalCase:

```text
PatientCard.tsx
PaymentForm.tsx
FinanceDashboard.tsx
```

## API Routes

Use plural resource names.

Examples:

```text
/api/patients
/api/appointments
/api/payments
/api/doctors
```

Nested routes may be used when the relationship is meaningful.

Example:

```text
/api/patients/:patientId/payments
```

## Money

Money must never be stored using floating-point database types.

Avoid:

```text
FLOAT
REAL
```

Use an exact monetary representation such as PostgreSQL:

```text
NUMERIC
```

Financial calculations must avoid floating-point precision errors.

## Deletion

Important business records should generally not be permanently deleted.

Examples:

- Payments
- Invoices
- Appointments
- Stock movements

Prefer states such as:

```text
voided
cancelled
inactive
archived
```

The original record should remain available for auditing.

## General Rule

Names should describe the business meaning of the data clearly.

A developer should be able to understand a field or function name without having to inspect the entire application.
