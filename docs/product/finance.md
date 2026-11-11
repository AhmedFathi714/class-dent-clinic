# Finance V1 — Operational Clinic Finance

## Status

`TASK 04 IMPLEMENTED`

## Domain boundaries

`Service Catalog != Treatment Plan != Performed Service != Charge != Payment != Payment Allocation != Expense != Cash Movement != Refund != Financial Adjustment`.

- Appointment وTreatment Plan وService reference price و`PLANNED/IN_PROGRESS` service lines لا ينشئوا مديونية.
- إنهاء Visit يحفظ التنفيذ الإكلينيكي فقط. كل standalone service line بحالة `COMPLETED` تظل ظاهرة للاستقبال حتى تفعيلها من workflow مالي مصرح، وعندها فقط ينشأ immutable Charge واحد مربوط بهوية السطر وبسعر Catalog معتمد أو Owner exception مدقق.
- `treatment_plan_items.estimated_cost` التاريخي ليس سعرًا ماليًا معتمدًا ولا يجيز Reception activation. السعر يأتي من `APPROVED_DEFAULT` الحالي أو من Owner exception صريح بمبلغ وسبب محفوظين داخل نفس Transaction والـaudit؛ ولا يعاد تفسير Billing Units أو Charges التاريخية.
- إعادة المحاولة أو التوازي لا ينشئان Charge مكررًا؛ التغطية داخل اتفاق تقويم نشط تمنع Charge مستقلًا.
- Checkout إجراء Journey مستقل، ولا يشترط سداد الرصيد بالكامل.
- Patient balance projection مشتق من Charges وFinancial Adjustments وposted Payments وRefunds؛ لا توجد running-balance rows قابلة للتعديل.

## Payment allocation

- Normal Payment يجب أن يخص Patient حقيقي ويُخصص بالكامل إلى outstanding Charges حقيقية.
- Reception يمكنها اختيار Charges صراحة.
- لو لم تختَر، `PROVISIONAL DEFAULT`: التخصيص من أقدم finalized outstanding Charge إلى الأحدث.
- Normal overpayment ممنوع، وPartial Payment مسموح.
- Payment وAllocation records ثابتة بعد التسجيل؛ التصحيح يتم بـReversal وليس edit/delete.

## Adjustments and refunds

- `DISCOUNT` و`WRITE_OFF` و`CHARGE_CORRECTION` Owner-only append-only records.
- Charge Correction لا يمكن أن يخفض effective charge تحت المبلغ المخصص له بالفعل.
- Refund مختلف عن Payment Reversal، ويمكن أن يكون جزئيًا ولا يتجاوز refundable allocations.
- Payment عليه Refund لا يُعكس بالكامل؛ يلزم Refund workflow حتى لا تختفي حركة مالية صحيحة.
- Refund request متاح لأي receipt/service له refundable allocation حقيقي؛ نوع الخدمة أو اكتمالها إكلينيكيًا ليس whitelist للمنع. وسيلة الصرف مستقلة عن وسيلة التحصيل الأصلية، لكنها في V1 محصورة في `CASH` أو `INSTAPAY` مع الاحتفاظ برابط Payment/Credit الأصلي، والالتزام بأي قيد موثق من مزود التحصيل يمنع وسيلة بديلة.
- `CASH` Refund ينفذه Owner فقط بعد قفل Cash Day والتحقق من رصيد درج الفرع؛ الفشل لا ينشئ Refund أو idempotency record أو حركة جزئية.
- `INSTAPAY` Refund تحويل يدوي خارج Class Dent. الاعتماد وحده لا يرحل Refund ولا يخفض رصيد Patient. يلزم دليل تحويل محمي، Owner attestation صريحة، ثم reconciliation مستقلة مع كشف InstaPay/البنك قبل الترحيل. هذا تسجيل بشري وليس provider verification، ولا يغير physical cash.
- دليل InstaPay الكامل مشفر ومقيد الوصول؛ الواجهات والـaudit تعرض identifiers masked فقط. Transfer reference لا يعاد استخدامه داخل نفس Clinic/Provider/Sending Account، ومحاولات الفشل والمطابقات تحفظ append-only.
- `Refund only` مختلف عن `Refund + obligation correction`. الكشف الأول المدفوع والملغي قبل تنفيذه يمكن تصفير نفس الاستحقاق فقط بطلب صريح معتمد؛ أصل Payment وRefund وCorrection يظلون سجلات منفصلة، ولا يُغفر أي دين علاجي آخر.

## First examination

- `DENTAL_EXAM` و`ORTHODONTIC_EXAM` لهما كشف أول Clinic-wide بقيمة حالية `150.00 EGP` يُنشأ عند أول حضور فقط بعد قرار history صريح، وليس عند الحجز.
- الدفع يسبق دخول Doctor، لكنه لا يثبت إتمام الكشف. الإتمام يُسجل مستقلًا عند اكتمال الـVisit، ولا يعيد Doctor إدخال السعر ولا ينشئ Charge ثانية.
- كشف أول مكتمل لا يصبح مستحقًا مرة أخرى. التاريخ القديم غير المؤكد يحتاج verification صريح، وتغيير السعر لاحقًا prospective فقط.

## Prepayment contract

- `Normal Payment` هو تحصيل جديد مخصص بالكامل لـoutstanding Charges؛ الـoverpayment العادي ممنوع.
- `Prepayment Receipt` هو تحصيل جديد صريح يمكن تسجيله قبل وجود Charge أو file number، ولا ينشئ Appointment أو Visit أو Charge ولا يصدر file number.
- `Credit Application` يستخدم رصيدًا محصلًا سابقًا ضد Charges محددة؛ يقلل `available credit` و`outstanding` ولا ينشئ receipt أو cash inflow جديدًا.
- `Unused Credit Refund` يعيد الجزء غير المستخدم فقط، ولا يفك allocations سابقة ولا ينشئ treatment debt.
- `patient_credit_balances` و`charge_financial_balances` projections مشتقة من events immutable؛ لا يوجد editable balance field.
- receipt date وapplication date مستقلان: التحصيل يُحسب في يوم الاستلام، واستخدام الرصيد لا يُحسب تحصيلًا جديدًا في يوم التطبيق.
- Daily summary يفصل `moneyReceived` و`prepayments` و`creditApplied` و`creditRefunds`؛ application لا تدخل مرة ثانية في `moneyReceived`.

## Electronic wallet

`ELECTRONIC_WALLET` وسيلة دفع خارجية مسجلة يدويًا ومختلفة عن patient prepaid credit. حفظ العملية لا ينفذ تحويلًا لدى provider. `external_reference` يحتفظ بمرجع العملية عند وجوده. الحركة non-cash لا تغير physical cash.

## Approval and execution

Reception تنشئ request محددًا لـRefund/Discount/Write-off/Charge Correction/Reversal أو closed-day expense. `PENDING` و`REJECTED` و`APPROVED` بلا أثر مالي. Owner مختلف عن requester يعتمد snapshot/version محددًا، وOwner فقط ينفذ Refund المعتمد من endpoint منفصل. التنفيذ يعيد التحقق من source/balance/day/branch، ويستخدم البيانات المخزنة فقط، ونتيجته idempotent داخل نفس DB transaction مع تحويل الحالة إلى `EXECUTED`.

Reception لا تحصل على direct `refunds.create` أو `financial_adjustments.create`. Owner يحتفظ بالتصحيحات المباشرة الحالية. Reception Finance branch-wide لليوم فقط، بينما patient account المصرح به يعرض تاريخه. Doctor وCall Center لا يملكان financial mutation؛ Call Center لا يتلقى balances أو credit أو refund details.

## Daily cash

Cash day واحد مشترك لكل `branch + business_date`.

`Expected Cash = Opening + CASH Payments + CASH Prepayments + Cash IN - CASH Expenses - CASH Refunds - CASH Payment Reversals - Cash OUT`، مع عكس آثار Expense/Cash Movement reversals في تاريخ العكس.

كل Open/Close/Reopen cycle يُحفظ في `cash_day_events`. Reception/Owner يفتح ويغلق، وOwner فقط يعيد الفتح بسبب إلزامي.

Reception Finance هي مساحة تشغيل يومية فقط: Backend يثبت `business_date` على تاريخ العيادة الحالي في `Africa/Cairo` ويرفض أي تاريخ مختلف حتى لو جاء من query قديمة. Owner يمكنه الوصول للتاريخ المالي حسب صلاحياته. هذا لا يمنع Reception من رؤية التاريخ المالي داخل حساب Patient المصرح لها به؛ المنع يخص daily branch finance والتقارير التاريخية.

## Scope boundary

V1 هو Operational Clinic Finance وليس General Ledger أو P&L أو Balance Sheet أو Tax/Compliance system. `Financial Period Lock` مؤجل لحين تحديد مسؤول الفترة وآلية unlock/exception؛ منع الكتابة على CLOSED business day مطبق حاليًا.

## Payment workspace and external references

- Payment Workspace واحدة تدعم normal service payment، orthodontic installment payment، prepayment receipt، وcredit application. كل عملية تعرض Patient/Branch/context/amount/method ثم Review step قبل الحفظ.
- دفع installment يخصص على `agreement_obligation_id` محدد ويعرض agreement number، installment sequence وdue date؛ لا يُعامل كرصيد إجمالي مبهم.
- العملية الواحدة تستخدم Payment Method واحدة. Split tender غير مدعوم في V1 ولا يُحاكى بحركة غير حقيقية.
- آخر خمس حركات تظهر في Patient account، وكل التاريخ متاح من server-paginated endpoint مع search/filter. Running balance يظل مشتقًا من كامل التاريخ لا من الصفحة الحالية.
- `external_reference` قيمة manual operational reference وليست provider-authoritative ID. Owner فقط مع `payments.external_reference.correct` يستطيع تصحيحها بسبب إلزامي وidempotency key؛ يحتفظ `finance_external_reference_corrections` بالقيمة القديمة والجديدة والفاعل والوقت، ولا يغير amount/method/allocation.

## Orthodontic financial agreements

- A new agreement draft must reference the exact current Orthodontic Case proposal version. Finance sees only the minimum clinical proposal summary required to prepare terms; Doctor projections contain no prices, balances, installments, or patient contact details.
- Mahmoud's V1 acceptance-evidence policy is not yet approved. Therefore new proposal-bound versions use `acceptance_policy_status=UNRESOLVED`: they may be drafted and reviewed, but acceptance, activation, `Charge` creation, and debt recognition fail closed. Existing historical `LEGACY_WORKFLOW` agreements keep their recorded history and behavior.
- Submitting a proposal-bound draft for review creates no obligation or `Charge`. The agreement only becomes financially effective through the existing authorized activation transaction after a future approved acceptance policy is implemented.

- `Orthodontic Financial Agreement` عقد مالي منفصل عن `Orthodontic Case` الإكلينيكي و`Treatment Plan`.
- الاتفاق يمر بـ`DRAFT → REVIEW → ACTIVE`. المسودة والمراجعة لا تنشئان دينًا. التفعيل يتطلب قبول النسخة الحالية المسجل إداريًا واعتماد Owner.
- التفعيل ينشئ جدول `orthodontic_agreement_obligations` كاملًا باعتباره الجدول التعاقدي. البنود المؤرخة تُنشئ `Charge` واحدًا بمصدر `AGREEMENT_OBLIGATION`، لكن بنود `ATTENDANCE` المستقبلية لا تنشئ `Charge` عند التفعيل.
- في `QUALIFYING_ATTENDANCE`، الحضور المؤهل وحده ينشئ `Attendance Due Event` و`Charge` مطابقًا داخل Transaction واحدة. الحجز المجدول، عدم الحضور، مرور الشهر، أول تركيب بلا متابعة سابقة مكتملة، أو Visit غير مرتبطة لا تحقق الاستحقاق.
- unique constraints والـdeferred database guards تمنع تكرار الـDue Event أو الـCharge، وتمنع اكتمال أحدهما دون الآخر. إجمالي الاتفاق header محسوب ولا يُسجل كـCharge إضافي.
- `payment_mode` يفصل `FULL_PAYMENT` عن `DOWN_PAYMENT_INSTALLMENTS`. Full payment ينشئ مصدرًا ماليًا واحدًا بقيمة الاتفاق ولا ينشئ 900 جديدة في المتابعات المغطاة. الوضع الافتراضي الجديد للتقويم هو 900 مقدم ثم عدد finite من دفعات متابعة 900، مع بقاء الإجمالي والمبالغ قابلة للاتفاق الصريح.
- `due_basis` يفصل الاتفاقيات التاريخية `CALENDAR_DATE` عن الاتفاقيات الجديدة `QUALIFYING_ATTENDANCE`. لا يتم تحويل الاتفاقيات القديمة بصمت.
- في `QUALIFYING_ATTENDANCE`، أول fitting يستخدم المقدم فقط. Check-in لمتابعة مؤهلة لاحقة ينشئ due event واحدًا مرتبطًا بالـAppointment، وبعد سداد المقدم؛ الغياب أو مرور الشهور لا ينشئ catch-up debt ولا overdue.
- قبل due event، obligation ذات `ATTENDANCE` تظل planned ضمن `remaining agreement value` بلا `Charge` ولا تدخل في `current collectible debt`. بعد الحضور المؤهل تصبح `OUTSTANDING` حتى تُسدد، ولا تتحول إلى calendar `OVERDUE` بمرور الأيام. الرصيد المقدم غير المستخدم يظل منفصلًا ولا يُطبق تلقائيًا ولا ينشئ cash receipt ثانيًا عند تطبيقه.
- تطبيق `Prepayment` على التزامات الاتفاق يقلل الرصيد والدين بلا Receipt أو Cash movement جديد. التحصيل العادي، Refund، Reversal وApproval/Execution تستخدم نفس Finance authority الحالية.
- تعديل تاريخ قسط غير مسدد يتم بطلب واعتماد append-only مع الاحتفاظ بالتاريخ الأصلي. لا يغير Receipt أو allocation قديم.
- `INCLUDED_IN_AGREEMENT` يمنع Charge منفصل للخدمة المنفذة ويسجل رابط coverage؛ `SEPARATE_BILLABLE_SERVICE` يتبع Charge العادي. التصنيف غير الواضح يمنع إتمام الفوترة.
- الدفعة النهائية ذات `FIXED_DATE` مدعومة وتدخل داخل إجمالي الاتفاق مرة واحدة. `MILESTONE` غير مدعومة في V1 لعدم وجود case milestone event مصرح به، ولا تُستنتج من Visit completion.
- إنهاء/إلغاء/إعادة تفاوض الاتفاق بعد التفعيل خارج V1؛ لا توجد penalties أو interest أو automatic debt forgiveness.

## Refund payout provider policy

- V1 payout methods are limited to `CASH` and `INSTAPAY`; the payout method is distinct from the original collection method.
- Every new Payment and Patient Credit stores an append-only, server-controlled source-policy snapshot. Cash sources are `CASH_ONLY`, InstaPay sources are `INSTAPAY_ONLY`, and Card, bank-transfer and electronic-wallet sources remain `UNKNOWN`.
- An `UNKNOWN` source may be refunded through the same supported method, but cross-method payout fails closed. Caller-supplied policy fields are never authoritative.
- V1 has no Owner override for provider restrictions. Historical `OWNER_DOCUMENTED` rows remain immutable audit history but are evaluated as `UNKNOWN` and cannot authorize a new cross-method payout.
- A refund request stores the exact source-policy revision used at creation. Untrusted historical revisions cannot authorize approval, settlement, reconciliation, or execution.
- Manual InstaPay evidence is encrypted and authenticated. Final posting verifies the settlement, latest matched reconciliation and their complete request/source context inside the same locked transaction.
- Approval alone does not post an InstaPay refund. Missing, unconfirmed, tampered or unverifiable evidence leaves balances unchanged.
