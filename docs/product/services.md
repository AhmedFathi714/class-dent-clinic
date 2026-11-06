# Services Catalog — حدود التسعير

يوجد Services Catalog حقيقي. أمثلة القيم الأولية: كشف، استشارة، حشو، علاج عصب، تنظيف، خلع، تركيبات، تقويم، زراعة، تبييض. أي أسعار قديمة/مؤقتة — ومنها 200 EGP — تُصنف `MANUAL_REQUIRED` ولا تُستخدم كـdefault تلقائي.

`pricing_mode` يفصل `MANUAL_REQUIRED` عن `APPROVED_DEFAULT`. الطبيب يختار الإجراء الإكلينيكي فقط ولا يستلم `reference_price` أو actual charge أو أي بيانات تحصيل. بعد اكتمال الخدمة، Reception تراجعها في Queue منفصلة ويشتق Backend السعر من الـOwner-approved Catalog؛ `MANUAL_REQUIRED` يتوقف حتى Owner exception بسبب مُسجل. تغيير Catalog لا يغير Charges نهائية أو اتفاقات قائمة.

أي `estimated_cost` قديم داخل Treatment Plan هو تقدير تاريخي غير معتمد، حتى لو ساوى `reference_price` القديمة. لا يظهر كـCatalog price ولا يستخدم تلقائيًا في activation؛ وجوده لا يغيّر `MANUAL_REQUIRED` إلى سعر مصرح.

لا يجوز إنشاء Charge أو Payment أو amount due لمجرد اختيار خدمة أو تسجيلها `PLANNED`. Reception وCall Center لا يخترعان أو يعدلان الإجراء الإكلينيكي، وReception لا تتجاوز سعر الكتالوج؛ الاستثناء للـOwner فقط مع Audit. Call Center وDoctor لا يتلقيان `reference_price` أو pricing mode في استجاباتهم.

Appointment يعبّر عن نية الزيارة ومدة الحجز المخططة؛ لا يثبت وحده أن Service نُفذت. Visit تدعم عدة service lines مستقلة، بما فيها تكرار الإجراء نفسه لأسنان مختلفة، وتحفظ status وquantity والسن والأسطح والملاحظة. `COMPLETED` يجعل السطر مؤهلًا لتفعيل مالي منفصل ولا ينشئ Charge تلقائيًا؛ `PLANNED` و`IN_PROGRESS` لا يدخلان Queue التحصيل.
