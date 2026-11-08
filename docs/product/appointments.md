# Appointment — عقد المنتج

## التعريف والحدود

Appointment هو سجل الجدولة المشترك بين Call Center وReception وقائمة Doctor اليومية وسجل مواعيد Patient والتقارير لاحقًا. يخص Clinic وBranch، بينما Patient نفسه Clinic-level. يربط Patient بطبيب ووقت ومدة حجز مخططة، مع غرض للزيارة. Appointment لا يساوي Visit أو Treatment Plan أو Payment أو Invoice. مدة الحجز المخططة تختلف عن المدة الفعلية التي يسجلها Visit مستقبلًا.

Walk-in ليس entity أو table مستقلًا؛ هو Appointment عبر المحرك نفسه مع `source = WALK_IN`. يجب تحديد Doctor وإتاحة مناسبة قبل دخول قائمة انتظار الطبيب. لا يوجد `walk_ins` table أو parallel booking engine أو Reception queue business record مكرر.

## الحالات والانتقالات المعتمدة

`CONFIRMED` ليس ضمن Appointment lifecycle. Confirmation مفهوم تواصل منفصل بالقيم `NOT_CONTACTED` و`CONFIRMED_BY_PATIENT` و`NO_ANSWER` و`RESCHEDULE_REQUESTED` و`CANCEL_REQUESTED`. افصل Booking/outcome عن Clinic Journey. حالتا `AWAITING_PAYMENT` و`READY_TO_RETURN_TO_DOCTOR` تنسقان مكان المريض فقط ولا تمثلان ledger أو إثبات سداد؛ Finance records تظل المرجع المالي.

كل محاولة Phone أو WhatsApp يسجلها Call Center كـ`contact_attempts` row جديد باسم الموظف ووقت المحاولة ونتيجتها؛ لا يتم overwrite للمحاولة السابقة. عندما تحدّث المحاولة حالة التواصل للموعد، يحفظ Backend المحاولة وحالة `appointment_communications` داخل Transaction واحدة.

Call Center يبدأ دائمًا بـPatient search بالاسم أو الهاتف أو رقم الملف، ثم يختار Patient موجودًا أو يسجل شخصًا للحجز بعد duplicate review. هذا التسجيل لا يصدر رقم ملف رسمي. بعد ذلك يحدد `Appointment Purpose` والطبيب والإتاحة والتاريخ والوقت والمدة. وصول المريض لا ينشئ Patient أو حجزًا ثانيًا؛ Reception يجد الـAppointment القائم وينفذ `Check-in`، فيصدر Backend رقم الملف على نفس Patient داخل نفس Transaction عند الحاجة.

Call Center يرى اسم الـService المختارة لتوضيح غرض الحجز، لكنه لا يستلم `reference_price` أو quote أو pricing data من API. لا يجوز للـbooking payload أن يقبل financial fields أو `file_number` من العميل.

Follow-up routing يخص الـtask وليس Patient كله. يوجد تخصصان تشغيليان: `ORTHODONTICS` و`PROSTHODONTICS_OTHER`، مع مسؤول أساسي واحد لكل Clinic + Branch + specialization يضبطه Owner من Settings. الموظف المؤهل يجب أن يكون حسابه ووظيفته نشطين، وله `CALL_CENTER` و`followups.manage` ودخول المستخدم والموظف لنفس Branch. عند غياب إعداد مؤهل لا تضيع المهمة ولا تنتقل لتخصص آخر؛ تظل «غير مسندة» ويراها Owner لإعادة تعيين audited.

تاريخ المتابعة العلاجي ونافذة التواصل مفهومان منفصلان. نافذة التواصل تبدأ قبل target date بثلاثة calendar days حسب تاريخ العيادة في `Africa/Cairo`: قبلها `UPCOMING`، وداخلها `ACTIONABLE`، وبعد محاولة فاشلة `RETRY`، وبعد ثلاث محاولات `EXHAUSTED`. `CALL_BACK_LATER` لا يظهر كعمل مطلوب قبل `next_retry_at`. هذا لا يغيّر `confirmation_lead_hours` للموعد، والذي يظل افتراضيًا 24 ساعة.

الحجز من Follow-up task يعيد استخدام Appointment engine والـDB overlap protection. Patient وBranch وPurpose والسياق المعروف تُملأ من المهمة، و`ORTHODONTICS` يقفل Doctor على responsible Doctor في ACTIVE case. موافقة Patient مطلوبة صراحةً، وإنشاء Appointment وإغلاق المهمة المرتبطة يحدثان في Transaction واحدة. الإلغاء أو No-show لموعد مرتبط يعيدان فتح نفس المهمة بدل إغلاق كل مهام Patient أو خلق recovery duplicate؛ Reschedule يحتفظ بالربط واستمرارية طبيب التقويم.

رحلة العيادة العادية: `NOT_STARTED` → `ARRIVED` → `WAITING` → `WITH_DOCTOR` → `READY_FOR_CHECKOUT` → `COMPLETED`. عند تحصيل مبلغ متفق عليه قبل العلاج يمكن لنفس الـVisit الانتقال `WITH_DOCTOR` → `AWAITING_PAYMENT` → `READY_TO_RETURN_TO_DOCTOR` → `WITH_DOCTOR`، بدون Visit أو installment جديد وبدون Review قبل الـcheckout النهائي. `CANCELLED` و`NO_SHOW` outcomes منفصلان. يمكن check-in مباشرةً من Appointment نشط مجدول دون confirmation.

`LEFT_BEFORE_SEEN` outcome منفصلة عن `CANCELLED / NO_SHOW / COMPLETED`، وتُسجل فقط بعد الوصول وقبل بدء العمل السريري. الموعد الذي وصل إلى `READY_FOR_CHECKOUT` يخرج من قائمة Doctor النشطة ويظهر للاستقبال كحالة بانتظار الحساب؛ يظل ملخص الزيارة read-only للطبيب.

| الانتقال أو الإجراء | الملكية المعتمدة |
| --- | --- |
| Create / Reschedule / Cancel Appointment | Reception، Call Center، Owner |
| Confirm Appointment / record communication attempts | Confirmation Agent، Call Center، Owner داخل الفروع المصرح بها |
| Cancel after explicit patient request | Confirmation Agent بعد تسجيل `CANCEL_REQUESTED` وسبب الإلغاء، أو Reception، Call Center، Owner |
| Check-in، ثم `ARRIVED` → `WAITING` | Reception، Owner |
| Mark `NO_SHOW` | Reception، Call Center، Owner |
| `WAITING` → `WITH_DOCTOR` | Doctor المعيّن فقط، مع `visits.start` وClinic/Branch context صحيح وطلب غير stale؛ Owner فقط بمسار استثنائي يُصمم لاحقًا |
| `WITH_DOCTOR` → `READY_FOR_CHECKOUT` | Doctor المعيّن |
| `WITH_DOCTOR` → `AWAITING_PAYMENT` → `READY_TO_RETURN_TO_DOCTOR` → `WITH_DOCTOR` | Doctor المعيّن يرسل؛ Reception تسجل/تتحقق من السداد؛ نفس Doctor يستكمل نفس Visit |
| `READY_FOR_CHECKOUT` → `COMPLETED` | Reception، Owner |

Backend permissions هي المرجع النهائي. أمثلة حالية: `appointments.create`، `appointments.reschedule`، `appointments.cancel`، `appointments.outcome.correct`، `appointments.check_in`، `appointments.mark_waiting`، `appointments.mark_no_show`، `visits.start`، `visits.complete`، `checkout.complete`. تصحيح outcome تاريخية منفصل عن صلاحية الإلغاء العادي؛ ولا تُبنَ القواعد على إخفاء أزرار Frontend.

`CONFIRMATION_AGENT` Role مستقلة ومحدودة بقائمة التأكيدات في الفروع المصرح بها، وبيانات الاتصال الدنيا الموجودة في Appointment projection، وتسجيل المحاولات والنتائج والتأكيد. لا تنشئ أو تعيد جدولة Appointment، ولا تنفذ Check-in، ولا ترى Patient clinical/financial profile. الإلغاء يتطلب طلب المريض المسجل `CANCEL_REQUESTED` وسببًا إلزاميًا وAudit. لا توجد `ADMIN` Role؛ حسابات المالكين المستقلة تستخدم `OWNER` بنفس الصلاحيات وAudit identity منفصلة، مع منع تعطيل آخر Owner نشط.

واجهة التأكيد canonical section داخل Call Center وليست Dashboard مستقلة. `CONFIRMATION_AGENT` يدخل مباشرة على نفس القسم بصلاحياته المحدودة، والـbookmark التاريخي `/call-center/confirmations` يعيد التوجيه إليه. التأكيد الهاتفي يظل منفصلًا عن Reception check-in الفعلي.

Cancel يحتاج actor وtimestamp وسببًا إلزاميًا. لا يتاح الوقت إلا بعد نجاح الإلغاء. `NO_SHOW` غير تلقائي؛ بعد مهلة 30 دقيقة يمكن لمستخدم مصرح له وضعه، وأي تصحيح لاحق يجب أن يكون audited. تعديل الموعد يحتفظ بالتاريخ، ولا يُستبدل موعد قديم بصمت.

Doctor لا يبدأ Appointment يخص Doctor آخر بمجرد معرفة الـID. نقل Patient لطبيب آخر يحتاج فعل `Reassign Doctor` صريحًا يحفظ القديم والجديد والمنفّذ والوقت والسبب. إذا بدأ Visit بالفعل، فالنقل ليس تعديل حجز عاديًا ويحتاج workflow مستقلًا.

## الوقت والإتاحة

### قرار معتمد في 2026-10-23 — جلسات استكمال العلاج (التنفيذ قيد الاستكمال)

كشف الأسنان الأول وكشف التقويم الأول 30 دقيقة، ومتابعة التقويم 15 دقيقة. جلسة استكمال العلاج لها مدة يحددها الطبيب للجلسة الفعلية؛ يمكن إعادة استخدام service-level default معتمد عند وجوده، مع السماح بمدة خاصة بالحالة. لا يُفترض زمن موحد للحشو أو العصب أو التيجان أو الجسور.

طلب الجلسة ينقل غرض العلاج ومدته وربطه بالخطة إلى Call Center تلقائيًا. عند غياب المدة يلزم قرار الطبيب/مستخدم مخول بالجدولة الإكلينيكية؛ لا تُستخدم 30 دقيقة كـfallback ولا يُطلب من Call Center تقدير المدة. يجب حجز الفترة كاملة والتحقق من التعارض عند التأكيد وإعادة الجدولة. عودة المريض لاستكمال Plan Item لا تعني كشفًا أول جديدًا ولا تنشئ رسم كشف 150 جنيه. المواعيد والتاريخ المالي القائم لا يتغيران بأثر رجعي.

الجدول الثابت أدناه يصف التنفيذ السابق للأنواع الحالية، ولا يمثل موافقة على استخدام مدة المتابعة العامة لجلسة علاج. يلزم إتمام نقل مدة الطبيب عبر availability/nearest/create/reschedule قبل اعتماد مسار الاستكمال الجديد.

مدة كل Appointment صريحة ومخزنة على الحجز، لكن Backend يشتقها من `Appointment Purpose`: `DENTAL_EXAM = 30`، `ORTHODONTIC_EXAM = 30`، `ORTHODONTIC_FOLLOW_UP = 15`، وباقي أنواع المتابعة الحالية = `10` دقائق ما لم توجد مدة معتمدة صريحة لنوع آخر. متابعة التقويم تستخدم بدايات على 15-minute grid، بينما الأنواع ذات العشر دقائق تستخدم 10-minute grid. كل المواعيد تستخدم half-open intervals `[start, end)`؛ لذلك موعد ينتهي 16:15 لا يتعارض مع موعد يبدأ 16:15. تغيير القواعد لاحقًا لا يغير الحجوزات القائمة ولا يزيح المواعيد التالية تلقائيًا.

نافذة Clinic العامة في V1: 12:00 → 22:00 بتوقيت `Africa/Cairo`. داخلها، ساعات Doctor القياسية هي 16:00 → 22:00 في الأيام المعتمدة لكل Doctor، مع استمرار تطبيق الاستثناءات بتاريخ محدد. يجب أن يقع الموعد كاملًا داخل نافذة Doctor وألا يتعارض مع حجز قائم. أي تغيير في الجدول لا ينقل أو يلغي أو يخفي Appointment قائمًا بصمت؛ أي تعارض قائم يُعرض للمراجعة البشرية.

## قواعد أمان التنفيذ

كل قراءة أو تعديل ضمن Clinic المستخدم، ومع Branch access عند الحاجة؛ لا يُوثق بـ`clinic_id` المرسل من العميل. تحمي قاعدة البيانات تعارض المواعيد، وتحمي idempotency retries بعد فقد الرد، ويفحص Backend انتقالات الحالة والطلبات القديمة ويكتب audit للتغييرات. لا يُستخدم UI disabled slot أو إخفاء زر بوصفه الحماية الوحيدة.
