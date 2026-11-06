# Reception — عقد المنتج

## التنقل ومسؤوليات الصفحات

قائمة Reception المعتمدة: استقبال اليوم، الحجوزات، المرضى، الحسابات. لا يوجد Sidebar item مستقل لليومية.

| الصفحة | وظيفتها | لا تتحول إلى |
| --- | --- | --- |
| استقبال اليوم | «إيه اللي بيحصل دلوقتي وإيه الإجراء المطلوب مني؟» بحث Patient واحد، أعداد تشغيلية، ملخص مالي قريب من الأعلى، قائمة مرضى اليوم، وتسليمات Doctor القابلة للتنفيذ | Full calendar أو Patient record أو ledger أو analytics dashboard |
| الحجوزات | تفاصيل جدول الأطباء والإتاحة والحجز والتعديل والإلغاء؛ هي مصدر تفاصيل الـschedule | Doctor drawer مكرر أو محرك Walk-in موازٍ |
| المرضى | ملف Patient الإداري المركزي، والبحث والإنشاء | قائمة انتظار أو سجل سريري أو دفتر مالية |
| الحسابات | التفاصيل المالية التي يملكها Finance عندما يُنفّذ | Appointment Engine أو Clinic Journey |

في استقبال اليوم يوجد **Patient search واحد فقط** بالاسم أو الهاتف أو `file_number`. مريض معروف وله Appointment اليوم → check-in؛ معروف بلا Appointment → حجز/Walk-in؛ غير معروف → إعادة استخدام Patient Create Dialog الحالي، لا إنشاء نموذج Reception آخر. لا توجد duplicate patient lists أو Doctor drawer أو event-feed Activity Feed قديم بوصفه workflow أساسيًا.

اختيار Doctor card يفتح الحجوزات مع doctor + today. اختيار Patient يفتح Patient Profile. التفاصيل المالية تفتح الحسابات. يمكن بدء Payment من سياق استقبال اليوم مستقبلًا، لكن السجل نفسه يظل Finance-owned ويظهر في الحسابات؛ لا توجد سجلات مالية خاصة بالشاشة.

## رحلة المريض والمسؤوليات

Reception أو Owner ينفذ check-in، وهو إثبات الوصول الفعلي للفرع: `NOT_STARTED` → `ARRIVED`. لو Patient مسجل للحجز فقط، يصدر رقم ملفه الرسمي داخل نفس Transaction قبل إتمام الانتقال. بعدها ينقل Reception `ARRIVED` → `WAITING`. Call Center وDoctor لا ينفذان check-in. الـDoctor المعيّن يبدأ `WAITING` → `WITH_DOCTOR`، ويُنهي الجزء السريري بنقل `WITH_DOCTOR` → `READY_FOR_CHECKOUT`. Reception أو Owner فقط يُنهي `READY_FOR_CHECKOUT` → `COMPLETED`؛ يتم checkout حتى لو `amount due = 0`، ولا تتحكم حالة Payment في Clinic Journey.

عند إنهاء Visit ينشئ Backend `reception_handoffs` record واحدًا لكل Visit داخل نفس Transaction. يحتوي على Doctor وPatient وadministrative-safe diagnosis summary وvisit summary والمبلغ المعترف به ماليًا وقت الإنهاء وحالة follow-up. الخدمات الإكلينيكية المكتملة التي لم تُفعّل ماليًا تظل في Queue الحساب ولا تُضاف للمبلغ بصمت. Reception يستطيع فتح حساب Patient وتفعيل كل خدمة مؤهلة بسعر الكتالوج ثم التحصيل عبر Finance القائم؛ لا تُكشف diagnosis أو doctor notes الخاصة تلقائيًا.

توصية Doctor بالمتابعة لا تنشئ Appointment تلقائيًا: توصية → Follow-up task → تواصل Call Center مع Patient → موافقة Patient على الوقت → إنشاء Appointment بالمحرك نفسه.

**Provisional workflow default pending client confirmation:** طلب حجز/تواصل لمريض موجود يمكن أن يرسله Reception إلى موظف Call Center المتخصص، مع category صريحة وBranch وغرض الحجز والتاريخ/الوقت المفضل وملاحظة إدارية آمنة فقط. Reception يظل قادرًا على رؤية الإتاحة والحجز مباشرةً، ولو حجز من الطلب المرتبط فإن نفس الطلب فقط يصبح «تم الحجز» ويرتبط بالـAppointment؛ لا تُغلق مهام أخرى لنفس Patient.

Reception request وFollow-up task لا يحملان price أو balance أو private medical questionnaire أو Doctor note. إرسال الطلب أو التواصل أو الحجز لا ينشئ Charge أو Payment ولا يصدر `file_number`؛ الإصدار الرسمي يظل عند Check-in.

## Checkout والمالية

لا ينسّق Frontend checkout عبر writes مستقلة لـPayment وFollow-up وAppointment وAudit وVisit؛ Backend use cases تنفذ الحدود الذرية. يظل Payment تابعًا لـFinance، لا لـAppointment. Payment وExpense وCash Movement مفاهيم منفصلة؛ Payment لا يساوي Revenue، وCash In/Out لا يساوي Revenue/Expense تلقائيًا. Partial Payment مسموح عندما `amount > 0` و`amount <= current amount due`؛ لا advance credit أو overpayment في V1.

Logout ينهي Auth session الحالية فقط؛ لا يغلق يوم Reception أو Cash day، ولا يمس queue أو المواعيد أو حالة Patient أو البيانات المالية. يمكن لمستخدم Reception آخر متابعة يوم العيادة نفسه.

حسابات Reception اليومية operational-today فقط حسب `Africa/Cairo` وBranch المسموح. لا يقبل Backend من Reception اختيار تاريخ مالي قديم من query أو bookmark. هذا القيد لا يمنع فتح حساب Patient ورؤية تاريخه المالي عندما تملك Reception صلاحية الحساب؛ Owner يحتفظ بمسارات التاريخ والتقارير المصرح بها.

سجل مواعيد وتشغيل Reception اليومي يخضع لنفس تاريخ العيادة الحالي؛ Owner وحده يحتفظ بالمراجعة التاريخية من هذه الشاشة، بينما Call Center يحتفظ بجدولة الأيام القادمة. `CONFIRMED_BY_PATIENT` تعني تأكيدًا هاتفيًا فقط ولا تساوي `ARRIVED`. ويمكن لـReception تسجيل `LEFT_BEFORE_SEEN` من `ARRIVED / WAITING` فقط قبل بدء أي Visit؛ لا يلغي ذلك Charge أو Payment ولا ينشئ Refund، وأي تصحيح مالي يمر بمسارات Finance القائمة.

## حالة التنفيذ

Patient search وملف Patient وAppointments وملخص اليوم وAccounts وReception Handoffs متصلة بالـBackend APIs. لا توجد mock operational data في runtime.
