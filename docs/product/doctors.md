# Doctors — الجدول والحضور

## Workspace وAccess

- `Doctors` workspace مستقل عن `Team`: يعرض Doctor profiles والتخصص والجدول ومواعيد ومرضى اليوم، ولا يعرض موظفين مفلترين من شاشة الفريق.
- Owner يدير Schedule versions والاستثناءات. Reception وCall Center يقرآن schedule/availability فقط. Doctor يرى جدوله ومرضاه المعيّنين له فقط.
- Doctor landing يستخدم `Appointment Purpose` في العرض والفلاتر؛ Clinical Service لا تُستخدم كسبب للحجز.
- Development Doctor/Call Center accounts تمر عبر User + Employee + DoctorProfile عند الحاجة + RBAC، وأي credential يأتي من environment فقط ولا يُحفظ في Git.

## جدول العمل الحالي المعتمد

نافذة الحجز الخارجية للعيادة: 12:00 → 22:00 بتوقيت `Africa/Cairo`.

| اليوم | Doctor | الجدول المتكرر الحالي |
| --- | --- | --- |
| Saturday | Dr Salma Ali | 12:00 → 22:00 |
| Sunday | Dr Belal Sayed | 12:00 → 22:00 |
| Monday | لا يوجد جدول متكرر معتمد حاليًا | — |
| Tuesday | Dr Belal Sayed | 12:00 → 22:00 |
| Wednesday | Dr Salma Ali | 12:00 → 22:00 |
| Thursday | لا يوجد جدول متكرر معتمد حاليًا | — |
| Friday | لا يوجد جدول متكرر حاليًا | — |

هذا جدول تشغيل حالي محفوظ كـconfigurable data؛ **لا يُكتب hard-coded في Frontend logic**. Weekly schedule والاستثناءات/الإجازات بتاريخ محدد مفهومان مختلفان.

د. صافي الشوربجي غادر العيادة، لذلك حسابه وDoctor profile الخاص به مؤرشفان وغير متاحين للحجز، مع الحفاظ على أي تاريخ سابق. د. أحمد سالم هوية تجريبية مؤرشفة وليست ضمن القائمة التشغيلية.

## Schedule Foundation Contract

- `clinic_booking_window_versions` و`doctor_schedule_versions` immutable snapshots فعّالة بأحدث non-cancelled row يكون `effective_from <= local date`.
- وقت الجدول المتكرر محفوظ كـlocal wall-clock minutes، وقراءة التاريخ تتم دائمًا حسب timezone العيادة `Africa/Cairo`.
- `UNAVAILABLE` يلغي أي recurring interval أو `AVAILABLE_OVERRIDE` متداخل. الاستثناء العام للطبيب يستخدم `branch_id = null`، بينما `AVAILABLE_OVERRIDE` يحتاج فرعًا محددًا.
- الـSchedule لا ينشئ Appointment slots ولا يحجز مواعيد. `WorkingIntervalCalculator` internal pure domain service يرجع working intervals فقط.
- Appointment Engine يحسب قابلية الحجز من: Clinic booking window + effective Doctor schedule + active exceptions + existing appointments. لا يُعتبر أي منها منفردًا availability نهائية.
- أي تغيير مستقبلي في schedule أو exception يؤثر على Appointment موجود بالفعل يجب أن ينتج conflict review صريح؛ ممنوع auto-cancel أو auto-reschedule.
- slot step المقترح مستقبلًا هو 5 دقائق، لكنه ليس جزءًا من Schedule API الحالية ولا Business Rule منفذًا بعد.

## Schedule وPresence

Schedule هو وقت العمل المتوقع. Presence هو هل الطبيب حاضر فعليًا الآن؛ لا يغيّر Schedule، ولا يُستنتج من login. قيم Presence المحتملة مستقبلًا: `NOT_ARRIVED` و`PRESENT` و`LEFT`. لا يوجد Presence implementation حاليًا.

إذا أصبح Doctor غير متاح في تاريخ محجوز، لا يحدث auto-cancel أو auto-reschedule. تُعرض المواعيد المتأثرة لموظف مصرح له، ثم يتواصل Call Center أو الموظف المصرح له مع المرضى، وبعد موافقة المريض يحدث Reschedule صريح مع حفظ التاريخ.

الفجوات بين intervals تمثل breaks. التداخل في نفس اليوم ممنوع حتى لو كان بين فرعين مختلفين، بينما touching boundaries مسموحة. قواعد travel time بين الفروع وAppointment conflict UX تحتاج قرارًا مستقلًا قبل تنفيذ Appointment Engine.
