# Patient Documents and Private Attachments

## Status vocabulary

- **IMPLEMENTED:** الكود والـschema موجودان في الـrepository.
- **CONFIGURED:** إعداد بيئي فعلي متاح للبيئة المحددة.
- **VERIFIED:** اتجرّب بمسار معزول حقيقي.
- **NOT CONFIGURED:** capability محتاجة قرار أو infrastructure قبل Production.
- **NOT VERIFIED:** موجودة لكن لم تُثبت في البيئة المقصودة.
- **DEFERRED:** خارج V1 الحالي.

## Document types and canonical sources

| Document | Source of truth | Access |
| --- | --- | --- |
| `CLINICAL_FILE` | Patient identity, reviewed Medical Safety, patient-reported intakes مع provenance، Dental Chart، Visits وTreatment Plan read models | Doctor مخول للمريض فقط |
| `ORTHODONTIC_NOTEBOOK` | Orthodontic case، finalized/draft follow-up notes وappend-only addenda، chronological بلا API truncation | Responsible Doctor فقط |
| `ACCOUNT_STATEMENT` | Canonical Finance patient account + current Agreement read model عند cutoff وقت التحضير | Reception / Owner |
| `ORTHODONTIC_AGREEMENT` | Agreement version محددة، scope، canonical schedule/obligations، approved due-date amendments | Reception / Owner |

الطباعة read-only snapshot وتعمل audit لـ`PATIENT_DOCUMENT_PREPARED`. لا تصدر `file_number`، ولا تفعّل Agreement، ولا تنشئ Charge/Payment، ولا تثبت أن الطباعة الورقية تمت.

## Role and content matrix

| Role | Administrative attachments | Clinical attachments/print | Financial documents |
| --- | --- | --- | --- |
| `OWNER` | list/upload/download/quarantine | read/download/print داخل Clinic/Branches المصرح بها، بدون Doctor impersonation أو clinical write bypass | print |
| `RECEPTION` | list/upload/download | غير ممنوحة | print |
| `DOCTOR` | غير ممنوحة | list/upload/download/quarantine/print للمريض المرتبط بالطبيب | غير ممنوحة |
| `CALL_CENTER` | ممنوعة | ممنوعة | ممنوعة |

كل check يتنفذ في Backend على Clinic، Branch، Patient، category، operation، وDoctor ownership حيث يلزم. إخفاء UI ليس Authorization.

## Attachments and agreement-version binding

**IMPLEMENTED:** `patient_attachments` تحفظ server-generated `storage_key`، detected MIME، size، SHA-256، uploader/time، optional document date والروابط، وحالات `UPLOADING / VALIDATING / AVAILABLE / QUARANTINED / FAILED`.

الأنواع المقبولة: JPEG، PNG، PDF. الحد الافتراضي `20 MiB` وقابل للضبط عبر `PRIVATE_UPLOAD_MAX_BYTES`. لا يتم recompression أو downsampling. DICOM/CBCT/ZIP/SVG/HTML/Office formats **DEFERRED** وغير مقبولة.

`SIGNED_AGREEMENT` لازم يرتبط بـ`agreement_id` و`agreement_version_id` متطابقين مع نفس Patient/Clinic. Version 1 لا تتحول تلقائيًا إلى Version 2. الاستبدال ينشئ Attachment جديدة مرتبطة بالأصل وسبب الاستبدال؛ لا يوجد overwrite أو hard-delete.

تصنيفات الصور السريرية مستقلة: `RADIOGRAPH` للأشعة، `DIAGNOSTIC_IMAGE` للصورة التشخيصية غير المصنفة كأشعة، و`CLINICAL_PHOTO` للصورة الإكلينيكية. يمكن ربط المرفق اختياريًا بزيارة أو حالة تقويم من الخيارات التي يعيدها Backend للمستخدم والفرع المصرح لهما فقط؛ المستخدم الإداري لا يتلقى IDs سريرية لمجرد امتلاكه upload إداري.

## Storage and failure handling

**Development — CONFIGURED and VERIFIED:** `LocalPrivateObjectStorage` تحت `PRIVATE_STORAGE_ROOT` خارج static/webroot ومُستبعد من Git. الكتابة تمر بـstaging، `fsync`، atomic rename، checksum، ثم فقط تتحول metadata إلى `AVAILABLE`. retry يستخدم `(clinic_id, uploaded_by, idempotency_key)` لمنع duplicate rows. Object مفقود أو checksum مختلف يفشل صراحةً ولا يعطي silent success.

**Production — NOT CONFIGURED:** لم يتم اختيار durable object storage أو malware scanner. Local Development adapter لا يعتبر Production storage. `NOT_CONFIGURED` للـscanner حالة صريحة، وليست clean/PASS. PDF لا يُعرض inline؛ التنزيل authenticated مع `no-store`, `nosniff`, sandbox CSP. image preview داخل browser فقط وليس diagnostic viewer.

## Backup and restore

PostgreSQL backup وحده لا يحتوي bytes. الاسترجاع الصحيح يحتاج snapshot متسق من:

1. PostgreSQL metadata.
2. مجلد `PRIVATE_STORAGE_ROOT/objects` أو الـProduction object-store version المقابل.
3. تحقق SHA-256 بعد الاسترجاع قبل إتاحة الملفات.

**VERIFIED:** الـisolated document gate نسخ metadata/file bytes، أعاد الـstorage، عمل backend restart، ونزّل نفس bytes/checksum. أي cleanup للـstaging لازم يستهدف state/ownership معروفين فقط؛ ممنوع اعتباره orphan cleanup عام للملفات التاريخية.

## Audit and retention

**IMPLEMENTED:** upload، download، quarantine، document preparation، replacement relation. Audit metadata لا تنسخ document contents أو clinical text.

**NOT CONFIGURED / client-security decision:** مدة الاحتفاظ، legal hold، Production encryption/key management، malware provider، durable storage provider، وProduction backup/restore runbook. لا توجد automatic retention/deletion policy في V1.

## Explicitly deferred

Certified e-signature، legal-consent workflow، public links، email/WhatsApp delivery، OCR، DICOM/PACS/CBCT، milestone final payments، post-activation scope/total renegotiation، وTask 07 reports redesign.
