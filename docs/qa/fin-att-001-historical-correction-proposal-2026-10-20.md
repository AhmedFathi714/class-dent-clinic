# FIN-ATT-001 — Historical compatibility and correction proposal

الحالة: **PROPOSAL ONLY — NOT EXECUTED**

## Read-only Human UAT impact assessment

الفحص تم على `class_dent_v1_human_uat` بدون أي كتابة أو migration:

`202610200001_attendance_charge_recognition.js` غير مسجلة كمطبقة في Human UAT وقت الفحص.

| Agreement | Contract total | Posted payments | Remaining agreement value | Attendance obligations without Due Event | Current collectible attendance debt |
|---|---:|---:|---:|---:|---:|
| `ORT-000002` | 11,700.00 | 900.00 | 10,800.00 | 12 | 0.00 |
| `ORT-000003` | 11,700.00 | 900.00 | 10,800.00 | 11 | 900.00 |
| `ORT-000005` | 11,700.00 | 900.00 | 10,800.00 | 12 | 0.00 |
| `ORT-000006` | 11,700.00 | 1,800.00 | 9,900.00 | 11 | 0.00 |

كل الـfuture Attendance Charges غير المرتبطة بـDue Event في الحالات دي لا يوجد عليها `payment_allocations` أو `patient_credit_application_allocations` أو `financial_adjustments` وقت الفحص.

## Prospective compatibility already implemented

- الـcanonical read models تستبعد أي Attendance Charge ليس له `Attendance Due Event` من collectible debt، بدون حذف أو تعديل الـCharge القديم.
- عند qualifying attendance، الـtransaction تنشئ الـDue Event ثم تعيد استخدام الـlegacy Charge بنفس هويته إذا كان `ACTIVE`، مطابق القيمة، ولا توجد عليه تسوية أو تحصيل.
- لو الـlegacy Charge عليه أي financial effect، العملية تفشل بـ`ORTHODONTIC_LEGACY_CHARGE_REQUIRES_REVIEW` بدل إعادة تفسير التاريخ بصمت.
- الـaudit يسجل `reusedExistingCharge`، والـunique constraints تمنع إنشاء Charge أو Due Event مكرر.

## Optional append-only correction proposal

لا يُنفذ إلا بموافقة Owner منفصلة وبعد Backup واختبار restore:

1. إضافة جدول immutable باسم مقترح `charge_recognition_events` يحتوي `clinic_id`, `charge_id`, `event_type`, `reason_code`, `source_due_event_id`, `actor_id`, `occurred_at` وmetadata محدودة بلا PII.
2. Backfill append-only من نوع `DEFERRED_PENDING_ATTENDANCE` فقط للـCharges التي ثبت أنها بلا Due Event وبلا allocation أو adjustment.
3. عند qualifying attendance، إنشاء `Attendance Due Event` وإضافة `RECOGNIZED_ON_ATTENDANCE` لنفس `charge_id` داخل transaction واحدة.
4. منع `UPDATE` و`DELETE` على سجل recognition، مع Audit Event لكل batch وكل Charge.
5. تشغيل reconciliation قبل/بعد يثبت ثبات: contract totals، receipts، allocations، refunds، adjustments، Charge IDs، وعدد القيود المتبقية.

الترشيح الحالي: عدم تنفيذ backfill مالي. الـprospective compatibility كافية للحفاظ على الهوية وتصحيح collectible read model، وأي ledger إضافي يكون فقط لو الـOwner يحتاج classification history صريح داخل DB.

## Required approval before any Human UAT write

- تحديد هل نحتاج `charge_recognition_events` أصلًا أم نكتفي بـDue Event + Audit الحاليين.
- اعتماد exact affected-row manifest وقت التنفيذ، وليس أرقام التقرير القديمة.
- موافقة صريحة على تشغيل migration/correction داخل Human UAT بعد Backup وrestore verification.
