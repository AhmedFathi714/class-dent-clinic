# Project Map

This document describes the main system modules and their dependencies.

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
    RECEPTION --> VISITS
    VISITS --> TREATMENT
    TREATMENT --> FINANCE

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
    TREATMENT --> PAYMENT
    TREATMENT --> FOLLOWUP
    FOLLOWUP --> BOOKING
```

## Finance Flow

```mermaid
flowchart TD

    TRANSACTION[Financial Transaction]

    IN[Money In]
    OUT[Money Out]

    PATIENT_PAYMENT[Patient Payment]
    OWNER_DEPOSIT[Owner Deposit]
    OTHER_IN[Other Money In]

    EXPENSE[Clinic Expense]
    SUPPLIER_PAYMENT[Supplier Payment]
    REFUND[Patient Refund]
    WITHDRAWAL[Cash Withdrawal]

    TRANSACTION --> IN
    TRANSACTION --> OUT

    IN --> PATIENT_PAYMENT
    IN --> OWNER_DEPOSIT
    IN --> OTHER_IN

    OUT --> EXPENSE
    OUT --> SUPPLIER_PAYMENT
    OUT --> REFUND
    OUT --> WITHDRAWAL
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

    A[Project Foundation]
    B[Finance V1]
    C[Patients]
    D[Doctors & Schedules]
    E[Appointments & Reception]
    F[Clinical Visits]
    G[Finance V2]
    H[Inventory & Suppliers]
    I[Owner & Reports]
    J[Call Center]
    K[Website]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F
    F --> G
    G --> H
    H --> I
    I --> J
    J --> K
```
