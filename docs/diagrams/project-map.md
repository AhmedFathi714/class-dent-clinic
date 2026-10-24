# Project Map

This document describes the main system modules and their dependencies. Approved domain rules live in `docs/product/`; arrows below express dependencies, not automatic state transitions or implementation status.

## Main System Map

```mermaid
flowchart TD

    FOUNDATION[System Foundation]

    PATIENTS[Patients]
    DOCTORS[Doctors & Schedules]
    FINANCE[Finance]
    APPOINTMENTS[Appointments]
    RECEPTION[Reception]
    VISITS[Doctor Visits]
    TREATMENT[Treatment Plans]
    CALLCENTER[Call Center]
    INVENTORY[Inventory]
    SUPPLIERS[Suppliers]
    REPORTS[Owner & Reports]
    WEBSITE[Clinic Website]

    FOUNDATION --> PATIENTS
    FOUNDATION --> DOCTORS
    FOUNDATION --> FINANCE

    PATIENTS --> APPOINTMENTS
    DOCTORS --> APPOINTMENTS

    APPOINTMENTS --> RECEPTION
    APPOINTMENTS --> VISITS
    VISITS --> TREATMENT
    VISITS --> FINANCE
    RECEPTION --> FINANCE

    PATIENTS --> CALLCENTER
    DOCTORS --> CALLCENTER
    APPOINTMENTS --> CALLCENTER

    SUPPLIERS --> INVENTORY
    SUPPLIERS --> FINANCE

    PATIENTS --> REPORTS
    DOCTORS --> REPORTS
    FINANCE --> REPORTS
    INVENTORY --> REPORTS
    CALLCENTER --> REPORTS
```

## Patient Journey

```mermaid
flowchart LR

    CUSTOMER[Customer]
    BOOKING[Appointment]
    RECEPTION[Reception]
    CHECKIN[Check-in]
    DOCTOR[Doctor Visit]
    DIAGNOSIS[Diagnosis]
    TREATMENT[Treatment Plan]
    PAYMENT[Payment]
    FOLLOWUP[Follow-up]

    CUSTOMER --> BOOKING
    BOOKING --> RECEPTION
    RECEPTION --> CHECKIN
    CHECKIN --> DOCTOR
    DOCTOR --> DIAGNOSIS
    DIAGNOSIS --> TREATMENT
    DOCTOR --> RECEPTION
    RECEPTION --> FOLLOWUP
    FOLLOWUP -->|Patient agrees to a time| BOOKING

    %% Payment is Finance-owned and never drives the Clinic Journey.
    RECEPTION -. contextual payment when required .-> PAYMENT
```

## Finance Flow

```mermaid
flowchart TD

    PAYMENT[Patient Payment]
    EXPENSE[Clinic Expense]
    CASH_IN[Cash Movement IN]
    CASH_OUT[Cash Movement OUT]
    CASHBOX[Physical Cashbox]
    LEDGER[Finance-owned records]

    PAYMENT --> LEDGER
    EXPENSE --> LEDGER
    CASH_IN --> LEDGER
    CASH_OUT --> LEDGER

    PAYMENT -. cash method only .-> CASHBOX
    EXPENSE -. cash method only .-> CASHBOX
    CASH_IN --> CASHBOX
    CASH_OUT --> CASHBOX

    %% Payment is not automatically Revenue; Cash Movement is not automatically Revenue or Expense.
```

## Supplier and Inventory Flow

```mermaid
flowchart LR

    LOWSTOCK[Low Stock]
    DRAFT[Purchase Draft]
    SUPPLIER[Supplier]
    PURCHASE[Actual Purchase]
    INVENTORY[Inventory]
    ACCOUNT[Supplier Account]
    PAYMENT[Supplier Payment]

    LOWSTOCK --> DRAFT
    DRAFT --> SUPPLIER
    SUPPLIER --> PURCHASE

    PURCHASE --> INVENTORY
    PURCHASE --> ACCOUNT

    ACCOUNT --> PAYMENT
```

## Development Order

```mermaid
flowchart TD

    A[Foundation / Auth / RBAC / Branch]
    B[Patient Core]
    C[Doctors]
    D[Services Catalog]
    E[Doctor Schedule / Availability]
    F[Appointment Engine]
    G[Booking UI]
    H[Reception Operations]
    I[Clinical Visit / Doctor Handoff]
    J[Finance]
    K[Follow-up / Call Center]
    L[Inventory]
    M[Reporting]

    A --> B --> C --> D --> E --> F --> G --> H --> I --> J --> K --> L --> M
```
