# Class Dent — قواعد العمل للـAI agents

قبل أي implementation: افهم المشكلة، واقرأ مستندات المنتج والـarchitecture المرتبطة بها، وافحص الكود الحالي. قدّم Plan وDisaster Review، وقسّم العمل إلى تغييرات صغيرة قابلة للمراجعة. لو Business Rule غير محسومة، اعرض الخيارات وانتظر قرار المهندس. نفّذ الـscope المعتمد فقط، ثم شغّل checks/tests المناسبة واعرض الـdiff للمراجعة. لا تعمل commit أو push بدون موافقة صريحة.

- لا تخترع Business Rules ولا تنشئ dead UI أو إجراء يبدو قابلًا للاستخدام وهو غير موصول.
- Backend permissions هي المرجع النهائي؛ إخفاء زر في Frontend ليس Authorization.
- لا تعدّل ملفات غير مرتبطة، وأضف tests لكل تغيير سلوكي.
- لا تعرض secrets أو PII في الكود أو logs أو التقارير، ولا تستخدم بيانات مرضى حقيقية في tests أو docs.
- أي كود مالي يحتاج Safety Review مستقل قبل التنفيذ؛ لا تغيّر التاريخ المالي أو التجاري بصمت، ولا تعمل hard-delete للتاريخ المالي.
- حافظ على حدود الـModular Monolith، واستخدم diffs صغيرة قابلة للفهم.

المرجع العملي: [Engineering Guidelines](docs/engineering-guidelines.md)، [ADR-001](docs/adr/001-modular-monolith.md)، [Naming Conventions](docs/database/naming-conventions.md)، ومستندات `docs/product/` ذات الصلة. لا تعتبر الـbriefs القديمة داخل `docs/frontend/` مصدرًا حاليًا للـBusiness Rules إذا وُضعت عليها علامة Superseded.
