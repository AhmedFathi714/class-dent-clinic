# Services Catalog — حدود التسعير

يوجد Services Catalog حقيقي. أمثلة القيم الأولية: كشف، استشارة، حشو، علاج عصب، تنظيف، خلع، تركيبات، تقويم، زراعة، تبييض. أي أسعار قديمة/مؤقتة — ومنها 200 EGP — تُصنف `MANUAL_REQUIRED` ولا تُستخدم كـdefault تلقائي.

`pricing_mode` يفصل `MANUAL_REQUIRED` عن `APPROVED_DEFAULT`. السعر المعتمد فقط يظهر للطبيب كاقتراح قابل للتعديل؛ أي range بلا default معتمد يتطلب actual amount يدويًا. الصفر الصريح لا يُستبدل ويظل محتاجًا سببًا حسب rule الحالية. Final review يوضح هل السعر جاء من default معتمد أو إدخال يدوي، ويحفظ snapshot في service line. تغيير Catalog لا يغير Charges نهائية.

لا يجوز إنشاء Invoice أو Payment أو amount due تلقائيًا لأن خدمة لها default price. Reception وCall Center لا يخترعان أو يعدلان سعر العلاج، ولا يتلقى Call Center `reference_price` أو pricing mode في استجابات الـCatalog أو Appointment.

Appointment يعبّر عن نية الزيارة ومدة الحجز المخططة؛ لا يثبت وحده أن Service نُفذت. Visit المكتملة تحدد الخدمات المنفذة والـactual charge، وتبقى Finance مسؤولة عن السجلات المالية.
