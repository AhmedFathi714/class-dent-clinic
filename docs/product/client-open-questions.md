# قرارات العميل المفتوحة

هذا المستند يسجل القرارات التي لم يؤكدها العميل بعد. `DEFAULT` يعني قاعدة تشغيل مؤقتة وليست قرارًا نهائيًا، و`CONFIRMED` يعني اعتماد العميل، و`CHANGED` يعني أن قرارًا معتمدًا تغيّر مع حفظ تاريخه.

## Compensation

الحالة الحالية: `DEFAULT + PROVISIONAL DEFAULTS`

الافتراضي الحالي في V1: راتب شهري ثابت فقط لموظفي Reception وCall Center والأطباء. لا توجد commission أو bonus أو deductions أو advances محسوبة تلقائيًا.

أسئلة تحتاج تأكيد العميل:

- هل أجر الأطباء fixed salary أم commission؟
- هل النموذج fixed + commission؟
- هل يوجد commission-only؟
- لو وُجدت commission، هل تُحسب على Charges أم Payments؟
- هل توجد service-specific commission؟
- هل توجد قواعد bonus؟
- هل توجد deductions؟
- هل توجد advances؟ وكيف تُسوّى؟
- ما payroll due date؟

أي إجابة تغيّر القاعدة الحالية يجب تسجيلها كـ`CHANGED` بتاريخ القرار، من غير إعادة كتابة فترات `employee_compensation` التاريخية.

ملاحظة تنفيذية مثبتة: إنشاء نسخة راتب بنفس `effective_from` والمبلغ نفسه يُعامل كـidempotent retry، بينما نفس التاريخ بمبلغ مختلف أو تاريخ أقدم من آخر نسخة يرجع `COMPENSATION_EFFECTIVE_DATE_CONFLICT` برسالة مفهومة. سبب الفشل المبلّغ عنه بتاريخ 2026-10-14 كان تعارض التاريخ مع نسخة راتب موجودة، وليس فشلًا عامًا في الحفظ. كما صُحح التعامل مع PostgreSQL `DATE` كـcalendar date حتى لا يتحول يومًا للخلف بسبب timezone.

## Patient Engagement

الحالة الحالية: `DEFAULT`

- `New Patient`: لم يكمل أي `Visit` في العيادة بعد. يظل جديدًا بعد حجز أو `No-show` إلى أن توجد أول `Visit COMPLETED`.
- `Lapsed Patient threshold`: 90 يومًا منذ آخر `Visit COMPLETED`.
- Call Center Telephony: يدوي حاليًا عبر click-to-call ثم تسجيل النتيجة.
- WhatsApp: فتح المحادثة خارجيًا ثم تسجيل نتيجة التواصل يدويًا.

تحتاج العيادة تأكيد مدة `Lapsed Patient` وما إذا كان تصنيفها يختلف حسب نوع العلاج أو الطبيب.

## Booking & Orthodontic Follow-up

### ORTHO-001 — Orthodontic follow-up cadence

- Status: `DEFAULT`
- Default: 28 days
- Needs client confirmation: `YES`

### ORTHO-002 — Call Center contact lead time

- Status: `DEFAULT`
- Default: 3 days before `recommended_due_date`
- Needs client confirmation: `YES`

### ORTHO-003 — Recurring orthodontic reservation

- Status: `DEFAULT`
- Default: `NO`; create a `Follow-up Task`, contact the patient, then book after confirmation.
- Needs client confirmation: `YES`

### BOOK-001 — Nearest availability default window

- Status: `DEFAULT`
- Default: 14 days, with an explicit option to expand to 30 days.
- Needs client confirmation: `YES`

### BOOK-002 — Availability presentation cadence

- Status: `PROVISIONAL DEFAULT`
- القرار المؤقت: تعرض الواجهة بدايات مقترحة كل 15 دقيقة داخل كل Free Availability Interval، مع إظهار بداية الـinterval نفسها أولًا إذا كانت خارج ربع الساعة.
- هذا Presentation default فقط؛ دقة حساب الإتاحة الداخلية وBackend conflict validation لا تتغير، وليس قيدًا على قاعدة البيانات أو مدة الموعد.
- Needs client confirmation: `YES`

## Payment & Checkout

الحالة الحالية: `DEFAULT`

- Partial payment مسموح عندما `amount > 0` و`amount <= current amount due`.
- لا يوجد Minimum Payment قبل Checkout، وNormal overpayment ممنوع. Prepayment له model منفصل لكنه غير مفعّل في UI افتراضيًا لحين تأكيد استخدامه.
- `Journey completion != Payment completion`؛ يمكن إتمام Checkout مع Outstanding Balance.
- Reception تختار `CASH` أو `CARD` أو `INSTAPAY` أو `BANK_TRANSFER` وقت التحصيل، وDoctor لا يختار Payment Method.
- لا يوجد formal installment-plan engine في V1.
- `PROVISIONAL DEFAULT`: عند عدم اختيار Reception لاستحقاقات بعينها، يوزع Payment على أقدم finalized outstanding Charge أولًا.

### FIN-001 — Formal installment schedules

- Status: `OPEN`
- هل تستخدم العيادة جداول أقساط رسمية للتقويم أو الزراعة أو التركيبات أو علاجات أخرى مرتفعة التكلفة؟
- Current V1: Partial Payments فقط، بدون due dates أو installment engine.

### FIN-002 — Prepayments

- Status: `PROVISIONAL DEFAULT`
- الـmodel يدعم Patient Credit/Prepayment ككيان منفصل عن Payment وCharge، لكن إنشاء Prepayment غير مفعّل في UI افتراضيًا.
- Needs client confirmation: هل العيادة تستقبل دفعات مقدمة تتجاوز المديونية الحالية، ومن الأدوار المسموح لها؟

### FIN-003 — Accounting and compliance integration

- Status: `OPEN`
- هل المحاسب يحتاج Excel export أو external accounting integration أو Egyptian e-invoice/e-receipt أو tax reporting؟
- Current V1: Operational Clinic Finance فقط، وليس Accounting/Tax compliance system.

### FIN-004 — Third-party payer

- Status: `OPEN`
- هل العيادة تتعامل مع insurance أو corporate contracts أو medical networks أو third-party payer claims؟
- Current V1: Patient هو payer.

### FIN-005 — Financial period lock

- Status: `OPEN`
- من يملك صلاحية lock/unlock للفترة؟ وهل unlock كامل أم exception per transaction؟
- Current V1: CLOSED branch business day يمنع mutations، وOwner يمكنه Reopen بسبب محفوظ؛ accounting period lock متعدد الأيام مؤجل.

## Compensation & Payroll Operations

الحالة الحالية: `DEFAULT`

- الراتب الشهري Fixed monthly salary، وأي Overtime قيمة مالية يضيفها OWNER يدويًا.
- لا يوجد attendance أو GPS أو clock-in/out أو automatic overtime calculation.
- التغييرات المالية للموظف append-only، وتغييرات الراتب effective-dated ولا تعيد كتابة التاريخ.
- الأنواع التشغيلية الحالية: `SALARY_BASE`، `ADVANCE`، `BONUS`، `DEDUCTION`، `OVERTIME_ADJUSTMENT`، `SALARY_PAYMENT`، `MANUAL_ADJUSTMENT`.

## Doctor Schedule Requests

الحالة الحالية: `DEFAULT`

- Doctor يرسل Schedule Change Request ولا يعدل canonical schedule مباشرة.
- الطلب يمر بـ`PENDING` ثم `APPROVED` أو `REJECTED` من Owner.
- الموافقة تنشئ Schedule Version جديدة، ولا تنقل أو تلغي أي Appointment قائم تلقائيًا.
- التعارضات المستقبلية تظهر كمتطلبات resolution صريحة.

## Inventory Quantity Rules

الحالة الحالية: `DEFAULT`

- كل Item له `unit_of_measure` و`allow_fractional_quantity` و`minimum_stock` و`track_batch_expiry`.
- الافتراضي `allow_fractional_quantity = false` و`track_batch_expiry = false`.
- Batch/Expiry ليست mandatory في V1، والكمية الكسرية لا تُقبل إلا إذا Item configuration سمحت بها.

## Booking Duration

الحالة الحالية: `DEFAULT`

- `CONSULTATION` و`FIRST_VISIT`: 10 دقائق، `FOLLOW_UP`: 15 دقيقة، `ORTHODONTIC_FOLLOW_UP`: 10 دقائق، و`TREATMENT_SESSION` و`EMERGENCY` و`OTHER`: 30 دقيقة.
- لو Service لها `default_duration_minutes` فهي تتقدم على Purpose default، وإلا fallback النهائي 30 دقيقة.
- المدة تحفظ في `planned_duration_minutes` كـsnapshot، وتغيير defaults لا يعدل Appointments قديمة.
- Reception وCall Center لا يعدلان المدة يدويًا في التدفق العادي.

## ERP Workflow Restructure — Provisional Defaults

### OPS-UX-001 — System notification recurrence

- Status: `PROVISIONAL DEFAULT`
- القرار المؤقت: قراءة `System Notification` تُحفظ لكل User مع signature مبنية على نوع التنبيه وعدده. يظل التنبيه مقروءًا طالما العدد لم يتغير، ويعود `unread` عند تغير الحالة التشغيلية.
- السبب: يمنع التنبيه القديم من الظهور كل مرة، بدون إخفاء حدث تشغيلي جديد.
- Needs client confirmation: `YES`

### OPS-UX-002 — Schedule conflicts with existing appointments

- Status: `PROVISIONAL DEFAULT`
- القرار المؤقت: أي Schedule Version أو `UNAVAILABLE` exception تجعل Appointment مستقبلية قائمة خارج الإتاحة تُرفض بـ`409`. لا يحدث auto-cancel أو auto-reschedule.
- السبب: الرفض الآمن يحافظ على الحجوزات القائمة إلى أن تتوفر شاشة resolution معتمدة.
- Needs client confirmation: `YES`

### REPORT-001 — Service filter and financial attribution

- Status: `RESOLVED BY FINANCE V1`
- Collections يمكن نسبتها إلى Doctor/Service من `payment_allocations -> charges` فقط. Expense تظل مستقلة ولا تتبع Clinical Service.
