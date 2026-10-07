# Project Scope

## Overview

Class Dent Clinic Management System is an internal clinic operations platform designed to manage the main workflows of a dental clinic.

The clinic currently operates from one branch, but the architecture should allow additional branches to be added later.

## Main Users

- Owner / Admin
- Reception
- Doctor
- Call Center Agent
- Inventory User

---

# 1. Finance & Daily Cash Management

Finance is the first development priority.

## Finance V1

Reception will be able to record patient payments and clinic expenses.

### Patient Payment

A patient payment may include:

- Patient
- Patient file number
- Service
- Amount
- Payment method
- Notes
- Date and time
- Employee who recorded the transaction

Supported payment methods may include:

- Cash
- Visa / MasterCard
- InstaPay
- Wallet
- Bank Transfer

### Expenses

Reception may record expenses such as:

- Petty cash
- Rent
- Dental laboratories
- Medical supplies
- Maintenance
- Utilities
- Other clinic expenses

Each expense should include:

- Expense category
- Amount
- Payment method
- Notes
- Date and time
- Employee who recorded it

### Reception Access

Reception should be able to:

- Add patient payments.
- Add expenses.
- View today's transaction history.
- View today's totals by payment method.
- View the amount collected in Cash, Visa, InstaPay, Wallet, and other supported methods.

Reception should only work with the current day's finance operations.

Reception should not have access to management-level financial information such as profit reports.

### Owner Access

The Owner should be able to:

- View the current day.
- Navigate between previous dates.
- Review all financial transactions.
- View management-level financial information.
- Correct or void incorrect transactions.

Important financial records should not be permanently deleted without an audit trail.

---

# 2. Patients & Medical Records

Each patient should have a unique clinic file number.

The patient profile may contain:

- Basic information
- Phone number
- Appointment history
- Visit history
- Diagnoses
- Treatment plans
- Doctor notes
- Attachments
- X-rays
- Images
- Invoices
- Payments
- Activity timeline

The system should distinguish between:

- Appointment
- Visit
- Diagnosis
- Treatment Plan

A patient receiving an orthodontic consultation should not automatically be counted as a patient who started orthodontic treatment.

---

# 3. Doctors & Schedules

The system should support:

- Doctor profiles
- Specialties
- Services
- Weekly schedules
- Doctor availability
- Appointment slots

Doctors should have access to the patients and clinical information relevant to their work.

---

# 4. Appointments & Reception

The Reception workflow should support:

- Today's appointments
- Patient check-in
- Waiting patients
- Patients currently with doctors
- Finished visits
- No-shows
- Walk-in patients
- Rescheduling

Typical appointment flow:

```text
Booked
→ Confirmed
→ Arrived
→ Waiting
→ With Doctor
→ Finished
```

---

# 5. Clinical Visits & Treatment Plans

Doctor workflow should support:

- Today's patients
- Patient medical history
- Visit notes
- Diagnosis
- Treatment
- Attachments
- Treatment plans

A treatment plan may use statuses such as:

```text
Proposed
→ Accepted
→ Started
→ In Progress
→ Completed
```

Doctors should also be able to request patient follow-ups.

A follow-up request may contain:

- Due date
- Reason
- Doctor
- Recommended visit type
- Instructions for the Call Center

---

# 6. Finance V2

Finance V2 will connect financial records with treatment plans and patient visits.

Possible features include:

- Patient invoices
- Treatment prices
- Partial payments
- Remaining balances
- Patient financial history
- Treatment payment history

A future optional feature may support prepaid patient balances or advance payments.

This feature should only be implemented after the clinic confirms the exact business rules.

---

# 7. Inventory & Suppliers

Inventory should support:

- Items
- Current quantities
- Minimum stock levels
- Low-stock notifications
- Stock movement history
- Stocktaking
- Damaged items
- Expired items

Inventory quantities should not be changed without recording a stock movement.

Possible stock movements include:

```text
Purchase
Usage
Damage
Expiry
Stocktake Adjustment
```

## Purchase Planning

The system should distinguish between:

- Need to Buy Now
- Running Low

Users can create a Purchase Draft containing items they are considering purchasing.

Creating a draft must not modify inventory quantities.

After an actual purchase, the user can record:

- Supplier
- Items
- Quantities
- Unit prices
- Purchase date
- Invoice total
- Amount paid
- Remaining amount
- Due date

---

# 8. Suppliers

Each supplier may have:

- Name
- Phone
- WhatsApp
- Contact person
- Products normally purchased
- Purchase history
- Payment history
- Remaining balance

Supplier accounts should provide a simple ledger containing:

```text
Purchases
Payments
Discounts
Remaining Balance
```

---

# 9. Call Center & Follow-up

The Call Center application should be optimized for mobile use.

Main capabilities include:

- Search customers
- Add customers
- View customer history
- Call customers
- Open WhatsApp
- Create appointments
- Reschedule appointments
- Cancel appointments
- View doctor availability
- Manage follow-ups

Follow-up requests may come from:

- Call Center
- Doctor
- Reception
- System

The system should record important actions such as:

- Who created the customer
- Who created the appointment
- Who changed the appointment
- Who completed a follow-up
- Call attempts
- WhatsApp actions

Advanced telephony integration is not included in the initial release.

---

# 10. Owner / Admin

The Owner should have access to the complete system.

Administrative capabilities may include:

- Users
- Roles
- Permissions
- Doctors
- Services
- Payment methods
- Expense categories
- Treatment types
- Inventory items
- Suppliers
- Clinic settings

Reports may include:

- Patients
- Appointments
- Attendance
- No-shows
- Cancellations
- Doctor performance
- Call Center performance
- Treatment conversion
- Revenue
- Expenses
- Outstanding balances
- Supplier balances
- Inventory

---

# 11. Clinic Website

The public website may contain:

- Home
- About
- Services
- Doctors
- Articles
- Article Details
- Contact

Online booking is not included in the current website scope.

The clinic should be able to manage articles without modifying source code.

---

# Out of Scope for the Initial Release

The following are not part of the initial release unless explicitly added later:

- Native Android application
- Native iOS application
- Online website booking
- Full accounting ERP
- Full general ledger accounting
- Automatic inventory consumption based on clinical procedures
- Advanced Call Center telephony
- Call recording
- Advanced AI functionality
- Advanced DICOM imaging system
- Automatic purchasing
