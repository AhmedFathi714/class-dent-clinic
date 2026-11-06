# Patient — عقد المنتج

## الحدود والهوية

Patient يتبع الـClinic، وليس Branch. هويته الداخلية UUID ثابتة منذ التسجيل. التسجيل الإداري للحجز لا يصدر `file_number`؛ يظل فارغًا حتى أول حضور فعلي، وعند أول `Check-in` يصدر Backend رقم الملف التجاري الفريد داخل العيادة على نفس Patient record بلا إنشاء Patient جديد. رقم الهاتف ليس unique لأن الأسرة قد تشترك في رقم واحد. يحتفظ النظام بالقيمة الأصلية المعروضة للهاتف، ويمكن استخدام قيمة normalized للبحث والمقارنة.

Patient Core يملك بيانات الهوية والإدارة الأساسية فقط. لا يملك Appointments أو clinical notes أو diagnoses أو treatment plans أو invoices أو payments أو X-rays؛ ترتبط هذه السجلات بالمريض من نطاقاتها الخاصة.

## البحث والإنشاء والتغيير

- Search-before-create جزء من التدفق، مع Duplicate Detection يعرض مرشحين منظمين. تطابق الهاتف تحذير وليس منعًا آليًا؛ والإنشاء رغم التحذير يحتاج explicit duplicate override.
- إصدار رقم الملف يتم مرة واحدة داخل Transaction الـ`Check-in`، مع actor وtimestamp وaudit event. إعادة المحاولة المتزامنة أو المكررة لا تصدر رقمًا ثانيًا، وفشل الـCheck-in يرجع إصدار الرقم معه.
- الحالات `ACTIVE` و`INACTIVE`. لا يوجد hard-delete أو archive copy منفصل. جميع القراءات والتعديلات ضمن Clinic المستخدم المصادق عليه، مع audit للتغييرات.
- قبل Deactivation في النظام المكتمل: افحص المبلغ المستحق غير المحسوم، وأي Patient credit غير محسوم، والمواعيد المستقبلية. وجود حالة مالية غير محسومة يمنع Deactivation حتى حلّها. والمواعيد المستقبلية لا تُلغى تلقائيًا؛ يجب حلّها صراحةً أولًا. يبقى `file_number` وكل السجل المرتبط والتاريخ محفوظًا.

## تعريفات تشغيلية مؤقتة

- `New Patient` يعني مريضًا لم يُكمل أي `Visit` في العيادة بعد. التسجيل أو إصدار رقم الملف أو الحجز أو `No-show` وحدهم لا يغيّرون هذا التصنيف، وأول `Visit COMPLETED` ينهيه.
- `Lapsed Patient` له `DEFAULT` تشغيلي مؤقت قدره 90 يومًا منذ آخر `Visit COMPLETED`. هذا ليس قرارًا نهائيًا للعميل ولا يُستخدم كحقيقة طبية.

## Patient 360

- البيانات الإدارية تشمل المهنة، جهة اتصال الطوارئ وصلة القرابة، ومصدر معرفة العيادة. تظل البيانات السريرية والمالية في نطاقاتها المستقلة حتى لو ظهرت في Tabs داخل الملف نفسه.
- الـTabs والـquick actions تُعرض حسب Backend permissions. Reception وCall Center لا يحصلان على التاريخ الصحي أو Dental Chart لمجرد قدرتهما على فتح الملف الإداري.
- Complaint / reason for visit تسجل في سياق Visit، وليست خاصية ثابتة على Patient.
- Dental Chart يستخدم ترقيم الأسنان الثابت `1–32`. كل Finding أو Work Completed أو Planned Treatment هو event جديد append-only يمكن ربطه بـVisit أو Treatment Plan Item؛ لا يتم استبدال التاريخ السابق.
- كل Treatment Plan Item يدعم service/description والسن والأسطح والأولوية وحالة التنفيذ. الطبيب لا يسجل أو يرى السعر أو القبول المالي؛ Reception توثق قبول المريض وتستخدم السعر المعتمد، وOwner فقط يعتمد الاستثناء. الخطة وحدها لا تنشئ Charge.

## Clinical history وMedical Safety

- تاريخ الزيارات للطبيب Timeline مرتبة من الأحدث، وتوضح التاريخ والطبيب و`Appointment Purpose` والتشخيص والملاحظات حسب صلاحية المشاهد والخدمات المنفذة والمتابعة. Doctor لا يتلقى أسعارًا أو `actual charges` من هذا العرض.
- `Medical History` بيانات Clinical فقط بإجابات `YES` / `NO` / `NOT_RECORDED` وتفاصيل منظمة للأدوية والحساسية والأمراض والملاحظات المهمة، مع last reviewed date وreviewed by.
- كل تحديث للـMedical History يضيف snapshot مؤرخًا؛ لا يستبدل التاريخ بصمت. وعند بدء Visit يجب تسجيل هل health history تغيّر.
- أول Visit لا تبدأ قبل حفظ النسخة الصحية الأولى. في الزيارات التالية يختار Doctor بوضوح إما «لا، بدون تغيير» أو يحدّث البيانات ويحفظ نسخة جديدة؛ بدء الجلسة يتم من Doctor Today وليس من action مكرر داخل Patient Profile.
- Reception وCall Center لا يستلمان Medical Safety أو diagnosis/doctor notes بدون صلاحية Clinical صريحة من Backend.
- Visit تظل قابلة للتعديل وهي `DRAFT` فقط. بعد `COMPLETED` تصبح immutable؛ أي correction مستقبلية تكون Addendum مستقلًا مع actor وtimestamp وreason وحفظ الأصل.
- مسودة Doctor Visit الصالحة تُحفظ تلقائيًا في سجل الـVisit المصادق عليه على Backend بعد توقف قصير عن الكتابة، مع إعادة محاولة محدودة للأخطاء التقنية. لا تُحفظ البيانات الطبية في `localStorage` أو `sessionStorage`، وتبقى التعديلات الظاهرة في الشاشة عند فشل الحفظ مع زر إعادة محاولة واضح.
- مسودات إنشاء Patient والحجز/إعادة الجدولة تحفظ مؤقتًا على Backend لمدة 24 ساعة، ومقيدة بالمستخدم والعيادة والفرع والصلاحية الحالية. لا تقبل أوامر مالية أو credentials، ولا تستخدم browser storage للبيانات الحساسة. الحفظ النهائي يمسح المسودة المؤقتة فقط ويحافظ على نفس idempotency key عند الاسترجاع.

## نقاط تحتاج تأكيد العميل لاحقًا — ليست Blockers

- هل نحتاج Digital Signature الآن أم في مرحلة لاحقة؟
- الصياغة النهائية الدقيقة لأسئلة الاستبيان الصحي لو تطورت الورقة.
- أي Treatment categories أو Medical fields إضافية غير الموجودة حاليًا.

تفاصيل مستندات A4 والـprivate attachments وصلاحياتها في [Patient Documents and Private Attachments](patient-documents.md).

## Role-aware patient workspace and finalized visits

- واجهة Patient File لها أربع مساحات رئيسية ثابتة: `ملخص المريض`، `العلاج والمتابعات`، `الحساب والدفع`، `المستندات والطباعة`. الأقسام الداخلية تظهر من Backend permissions؛ لا تُنشأ نسخة Patient مختلفة لكل دور.
- `OWNER` يملك authorized read across administrative/clinical/finance/document domains داخل Clinic/Branches المسموح بها، لكن لا ينتحل Doctor identity ولا يتجاوز write ownership.
- `CALL_CENTER` projection من Patient Core تقتصر على identity/contact/file/status اللازمة للبحث والحجز؛ لا ترجع email/address أو clinical/finance fields.
- Visit مكتملة لا يعاد فتحها. Doctor صاحب الزيارة فقط يستطيع إضافة `clinical_visit_addenda` جديدة تحتوي clarification + reason + actor + timestamp، مع بقاء الأصل immutable.
- بعد Checkout ناجح يسجل النظام review-invitation job واحدًا للـVisit بعد 30 دقيقة. بدون provider configuration تظل الحالة `PENDING_PROVIDER_CONFIGURATION`، والزيارة المنقطعة تظل `POLICY_REVIEW_REQUIRED` بدل إرسال تلقائي غير معتمد.
