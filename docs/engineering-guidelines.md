# Engineering Guidelines

## Workflow ومراجعة الكود

1. عرّف المشكلة والـscope، ثم اقرأ مستندات المنتج والـADR والـconventions ذات الصلة، وافحص التنفيذ الحالي.
2. اكتب Plan صغيرًا وحدد الملفات المتوقعة والاختبارات. قبل التنفيذ اسأل: **«إزاي الـfeature دي ممكن تسبب كارثة؟»**
3. راجع حسب طبيعة المهمة: duplicate requests، double submit، network retry، concurrent users، Race Conditions، stale screens، invalid state transitions، cross-clinic/branch access، permission bypass، audit loss، partial DB writes، hard deletes، PII in logs، financial duplication، incorrect reporting، وtimezone errors. التدقيق أشد في المال وبيانات المرضى؛ ليس كل بند مطلوبًا لكل Feature.
4. اعرض الخيارات وانتظر قرار المهندس عند وجود Business Rule غير محسومة. لا تعتبر توصية سابقة قرارًا معتمدًا.
5. نفّذ الـscope المعتمد فقط في تغييرات صغيرة. Controller لمسائل HTTP، وService/Use Case لقواعد العمل وحدود Transaction، وRepository للوصول للبيانات. ضع التقنيات الخارجية خلف adapters عندما يحقق الفصل فائدة فعلية.
6. أضف tests للتغييرات السلوكية، وشغّل TypeScript checks والاختبارات المناسبة. اتبع [`release-checklist.md`](release-checklist.md): Stage لكل الملفات المقصودة بما فيها Untracked قبل اعتماد الـfingerprint، ثم شغّل `git diff HEAD --check` و`git diff --cached --check` وراجع الـdiff الكامل. وضّح أي خطر أو جزء غير مختبر.
7. اعرض للمهندس ما يفتحه وكيف يراجعه. لا تعمل commit أو push إلا بعد موافقة صريحة.

لا تنشئ dead UI، ولا تغيّر ملفات غير مرتبطة، ولا تجعل Frontend visibility بديلًا عن Backend authorization. لا تغيّر سجلًا تاريخيًا ماليًا أو تجاريًا بصمت، ولا تعمل hard-delete للتاريخ المالي.

## Security والبيانات الحساسة

- اعتبر هوية المريض ورقم هاتفه وDOB وسجل مواعيده وبياناته السريرية والمالية وبيانات المصادقة معلومات حساسة.
- استمد `clinic_id` من Auth context، وافرض branch access عند العمليات المرتبطة بفرع. لا تثق في `clinic_id` يرسله العميل. طبّق permissions على Backend لكل Endpoint.
- لا تسجّل request bodies التي تحتوي PII افتراضيًا. لا تضع passwords أو hashes أو tokens أو cookies أو authorization headers أو بيانات مرضى خام في technical logs أو errors.
- قلّل API responses إلى البيانات التي تحتاجها الشاشة، واحفظ audit للإجراءات الحساسة والحقول المهمة المتغيرة دون نسخ السجل الحساس كاملًا بلا داعٍ.
- استخدم بيانات خيالية فقط في fixtures وtests وdocs. لا تطبع أو تنسخ `.env` أو backups أو production exports أو logs الحساسة أثناء الفحص.
- أي Finance implementation يحتاج مراجعة مستقلة لـIdempotency، وتمثيل المال بدقة، وTransactions، ومنع التكرار، وتصحيح مؤرّخ بدل overwrite، وaudit، وreconciliation، والصلاحيات، وإعادة المحاولة بعد DB commit وفقد HTTP response.

## Observability engineering contract

- يطبق [`product/observability.md`](product/observability.md) كـroadmap overlay داخل Prompts 00–15، وليس كمشروع منفصل أو بديل لـProduct/RBAC work.
- كل HTTP request وbackground operation يحمل opaque correlation identifier، وكل technical event يصنف النتيجة إلى `SUCCESS`، `HUMAN_INPUT_ERROR`، `BUSINESS_REJECTION`، أو `TECHNICAL_FAILURE`.
- Expected validation، authorization، conflict، idempotent replay وbusiness-rule rejection لا تُعامل تلقائيًا كـserver outage. الـalerts تعتمد على النوع والمعدل والأثر، ليس HTTP status وحده.
- Technical telemetry لا تحتوي request/response bodies، أسماء أو هواتف مرضى، diagnosis/clinical text، documents، credentials، tokens، cookies، أو payment details. تستخدم route templates وbounded codes بدل raw URLs والـidentifiers.
- Technical observability لا تحل محل permanent business audit. التغييرات المهمة تظل مؤرخة في نفس Business transaction، ويمكن ربطها بـ`request_id` دون نسخ البيانات الحساسة إلى external telemetry.
- إضافة telemetry لـfeature جديدة جزء من acceptance criteria والاختبارات، وليس follow-up بعد الإطلاق.

## مراجع ثابتة

- Architecture: [`adr/001-modular-monolith.md`](adr/001-modular-monolith.md)
- Naming: [`database/naming-conventions.md`](database/naming-conventions.md)
- Product contracts: [`product/`](product/)
- Observability contract and roadmap overlay: [`product/observability.md`](product/observability.md)
- Auth release checks: [`auth-production-readiness.md`](auth-production-readiness.md)
- Source/QA release checks: [`release-checklist.md`](release-checklist.md)
