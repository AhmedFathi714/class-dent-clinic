# System Audit — عقد المنتج

## القاعدة

كل تغيير Business مهم يُحفظ داخل نفس transaction الخاصة بالتغيير، إما في `audit_logs` أو في protected domain history المناسبة. لا يوجد Frontend follow-up audit request، ولا يجوز تعديل أو حذف التاريخ من أي ordinary application command. التصحيح يتم بحدث جديد.

الأحداث الجديدة تحفظ `actor_user_id` وsnapshot في `actor_role_codes` وقت الحدث. لو الفاعل system تساوي القيمة `SYSTEM`. التاريخ السابق لإضافة الـsnapshot يظل `NULL` ويعرض كـ`غير متاح تاريخيًا`؛ لا يوجد backfill تخميني.

`metadata` تحفظ identifiers، versions، changed-field names، reason وidempotency/correlation references عند وجودها. لا تنسخ كلمات مرور أو tokens أو document bytes أو private clinical text إلى technical audit.

## Coverage matrix

| Domain | Covered commands | Verification |
| --- | --- | --- |
| Patient | create/update/status، medical safety، health intake، file issuance | Patient + Journey PostgreSQL integration |
| Appointment | create/reschedule/cancel/check-in/outcome correction/checkout | Journey PostgreSQL integration |
| Call Center | contact attempt، follow-up create/assign/reassign/complete/reopen | Journey PostgreSQL integration |
| Clinical | Visit start/save/finalize، case review، Visit/orthodontic addenda، Treatment Plan، Dental Chart | Journey + Patient integration |
| Service Catalog | create/update/status وpricing configuration | Service unit/integration suite |
| Finance | payment/prepayment/application/refund/reversal/adjustment/external-reference correction | Finance PostgreSQL + full-stack gate |
| Finance approval | request/approve/reject/execute مع requester/reviewer/result version | Finance PostgreSQL integration |
| Cash day | open/close/reopen والحركات والعكس | Journey/Finance PostgreSQL integration |
| Orthodontic agreement | draft/version/review/accept/activate/due-date amendment | Finance full-stack gate |
| Compensation | salary effective version، manual adjustment، وexplicit `SALARY_PAYMENT` ledger execution | Compensation + Settings PostgreSQL integration |
| Inventory | item، stock movement، stock count، goods receipt | Inventory/Supplier PostgreSQL integration |
| Supplier | supplier/invoice/payment links | Supplier PostgreSQL integration |
| Documents | upload/supersede/download/quarantine/print preparation | Document PostgreSQL + full-stack restart gate |
| Schedule | schedule version/exception create-update-cancel | Schedule PostgreSQL integration |
| Settings | Clinic، expense category، role permission، specialization assignment، booking window | Settings PostgreSQL integration |
| Account/security | invitation، session termination، disable/reactivate، roles، branches، password events | Auth PostgreSQL integration |
| Review invitation | scheduling source/status after checkout، deduplicated by Visit | Journey PostgreSQL integration |

## Visibility and privacy

- `OWNER` sees authorized domain histories inside the relevant Patient/Finance/Document/Settings surfaces. This does not grant impersonation or write ownership bypass.
- Reception sees administrative and financial history allowed by its Backend permissions only.
- Doctor sees clinical history for patients/Visits it is allowed to access.
- Call Center never receives price, balance, private clinical text, or financial old/new values through audit projections.
- `audit.view` is Backend-enforced and currently exposes the scoped review-invitation operational view; raw `audit_logs` are not exposed as a generic data dump.

## Current boundaries

- لا يوجد approved formal Payroll Run أو attendance-based payroll engine أو immutable monthly payroll snapshot. الموجود حاليًا هو salary versioning، monthly computed read model، manual adjustments، وexplicit `SALARY_PAYMENT` ledger execution؛ وكل write منها مغطى بأحداث Compensation audit الحالية.
- Review invitation delivery provider is not configured. Scheduling is audited; no sent/delivered event exists until a real provider confirms it.
- Historical events created before `actor_role_codes` cannot reliably recover the actor role at that past time and remain `غير متاح تاريخيًا`.
