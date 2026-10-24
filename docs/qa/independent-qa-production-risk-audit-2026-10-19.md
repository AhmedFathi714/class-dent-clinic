# Class Dent — Independent QA & Production-Risk Audit

**تاريخ المراجعة:** 2026-10-19 (Africa/Cairo)  
**الدور:** Principal QA Engineer + Security/Financial Systems Auditor  
**النطاق:** مراجعة مستقلة، من غير تعديل application code أو migrations أو business records.  
**القرار النهائي:** `IMPLEMENTATION REQUIRED — VERIFIED DEFECTS`

Human approval لسه مطلوب. التقرير ده مش production approval.

## 1. Executive summary

النسخة الحالية **مش جاهزة لـHuman UAT نظيف ولا production release**. الـBackend integration coverage واسعة ونجحت على disposable databases، والـfinance full-stack gate نجح مع DB reconciliation، لكن في blockers وdefects مثبتة:

- Documents full-stack gate بيفشل بشكل متكرر بـ`ORTHODONTIC_OBLIGATION_NOT_RESCHEDULABLE`.
- الـdefault Playwright regression suite فيها 6 failures، وبعضها واضح إنه test drift بعد تغيير الـUI، وبالتالي الـrelease regression signal نفسه غير موثوق.
- الـdefault Backend environment متصل بـ`Class-Dent-clinic` المتأخرة 6 migrations عن Human UAT.
- فيه duplicate active catalog names (`تبييض` و`خلع جراحي`) والـDoctor selector بيعرضهم من غير source/version يميزهم؛ ده خطر اختيار خدمة/سعر غلط.
- فيه draft-loss paths مثبتة في Orthodontic case وDocument upload، ومعاهم false unsaved warning في Doctor Visit.
- Appointment reschedule ممكن يتبعت بوقت غير متاح من الـUI؛ الـBackend بيرفضه صح، لكن الرسالة بتختزل كل `409` في generic slot error.
- Production documents durable storage وmalware scanning مش configured؛ تشغيل feature دي في production يبقى P0 blocker.

المشاكل الأصلية الخاصة بـpaid checkout، cashier return، same-Visit continuation، diagnosis visibility، patient classification وDental Chart compression **ما اتكررتش كـproduct failure** في الكود/الـisolated tests والـread-only UAT reconciliation الحالي. لكن مفيش fresh Human UAT mutation اتعملت لأن التكليف منع تعديل business records، فبعض الـUI assertions تفضل `NOT VERIFIED` بدل ادعاء PASS كامل.

## 2. Tested code state and environment

| Item | Evidence |
|---|---|
| Repository | `/Users/ahmedfathi/Desktop/class-dent-project` |
| Branch | `feature/backend-setup` tracking `origin/feature/backend-setup` |
| HEAD | `b6b15520ddf9311ca22f0d14305509243405fa6e` |
| Tested state | HEAD + working tree بتاريخ المراجعة؛ working tree كان dirty جدًا قبل المراجعة (66 tracked files in diff، ومجموعة كبيرة untracked). التقرير لم ينسب التغييرات دي للمراجع. |
| Expected Human UAT DB | `class_dent_v1_human_uat` — **verified** |
| Human UAT PostgreSQL identity | DB `class_dent_v1_human_uat`، user `postgres`، local `::1:5432` |
| Human UAT migrations | 58 applied، آخر migration `202610170006_catalog_v2_restoration_pricing.js`، pending = 0 |
| Default Backend `.env` DB | `Class-Dent-clinic` |
| Default DB migrations | 52 applied، 6 pending (`202610170001` إلى `202610170006`) |
| Local UAT roles found | `OWNER`, `RECEPTION`, `DOCTOR`, `CALL_CENTER` + disabled/invited/locked synthetic accounts؛ لم يتم عرض passwords أو password hashes |
| Production | **No access attempted** |

### Safety / Disaster Review

- كل استعلامات Human UAT كانت `SELECT` فقط، ومفيش business record اتغير.
- destructive/concurrent tests استخدمت guarded disposable DBs بأسماء `_test` واتعمل لها drop بعد التشغيل.
- حصل Playwright artifact collision لما finance وdocuments gates اتشغلوا بالتوازي؛ النتيجتين اتلغوا كدليل واتعادوا sequentially. الـsequential rerun هو الدليل المعتمد.
- مفيش `commit`, `push`, `reset`, deployment أو production access.
- مفيش patient PII أو clinical text اتسجل في التقرير؛ الـUUIDs المذكورة synthetic test records.
- الصور الموجودة تحت `.uat-evidence` artifacts سابقة للمراجعة. تم فحصها بصريًا فقط، ومش محسوبة independent execution evidence.

## 3. Exact commands and results

| Command | Result |
|---|---|
| `npm run typecheck` (Backend) | **PASS** |
| `npm test` (Backend) | أول run داخل sandbox: 58 failures بسبب `EPERM listen 127.0.0.1` — environment failure. Escalated rerun: **15 files passed, 16 skipped; 128 tests passed, 119 skipped** |
| `ALLOW_TEST_DB_RESET=true npm run test:integration:isolated` (Backend) | **PASS — 31 files, 247 tests**؛ disposable DB created/dropped |
| `npm run build` (Frontend) | **PASS** |
| `npm run lint` (Frontend) | **PASS** |
| `npm test -- --run` (Frontend) | **PASS — 20 files, 56 tests** |
| `ALLOW_TEST_DB_RESET=true npm run test:fullstack:finance-agreements` | **PASS — 4 Playwright tests total across initial + due-date phase** |
| `ALLOW_TEST_DB_RESET=true npm run test:fullstack:documents` | **FAIL — 1 failed**؛ اتكرر sequentially بنفس error code |
| `npm run test:e2e` (default non-persistent suite) | **FAIL — 58 total: 37 passed, 15 skipped, 6 failed**؛ 2.7m |
| `git diff --check` | **PASS** (no whitespace errors in pre-existing working diff) |

### Failed request evidence — Documents gate

Sanitized request:

```http
POST /api/orthodontic-agreements/obligations/<synthetic-obligation-uuid>/due-date-amendments
Content-Type: application/json
Authorization: Bearer <redacted>
```

Sanitized response:

```json
{
  "success": false,
  "error": {
    "code": "ORTHODONTIC_OBLIGATION_NOT_RESCHEDULABLE",
    "message": "Orthodontic agreement conflicts with current state"
  }
}
```

Reproduction point: `frontend/e2e/fullstack-documents-gate.spec.ts:48`. الـfixture أنشأ active agreement فيها 24 monthly installments × 500 EGP، وطبق 3000 EGP prepayment على down payment، وبعدها حاول due-date amendment على `installments[2]`. الـservice بيرفض لما `due_date` مفقود أو `outstanding <= 0` في `backend/src/modules/finance/application/agreement.service.ts` (reschedulability guard). بما إن disposable DB اتعمل لها drop، سبب mismatch النهائي بين fixture selection والـcanonical obligation state محتاج instrumentation/test repair؛ الفشل نفسه متكرر ومثبت.

### Default E2E failures

1. Patient Account test استنى label قديم `تأكيد التحصيل` لحد timeout.
2. Prepayment test استنى `طريقة الدفع` بينما snapshot كان Login.
3. Patient history test استنى top-level tab قديم `السجل الإداري`.
4. Dental Chart test استنى top-level tab قديم `خريطة الأسنان`.
5. Reception Accounts استنى heading `الحسابات اليومية` بينما snapshot كان Login.
6. Transaction reference `EXP-000123` ما ظهرش.

التلاتة الخاصة بالـPatient UI متسقين مع redesign حالي: Patient Profile بقى فيه main spaces وداخلها navigation، وPayment Workspace بقى review ثم execution. فشل Login/route في حالتين محتاج فصل auth/session setup عن feature assertions. النتيجة: suite نفسها red ومش gate صالح لrelease لحد ما تتصلح tests أو يثبت product regression.

## 4. Defect and risk register

| ID | Severity | Module | Reproduction | Expected | Actual | Root-cause evidence | Data risk | Missing test | Recommended owner |
|---|---|---|---|---|---|---|---|---|---|
| ENV-001 | P1 | Runtime / Migrations | Start Backend بالـdefault `.env` ثم اعرض migration state | Local entry point يشغل schema المطابق للكود أو يفشل بوضوح | Default DB متأخرة 6 migrations، بينما Human UAT كاملة | `.env` target = `Class-Dent-clinic`; migration inspection: 52 applied / 6 pending | تشغيل كود جديد على schema قديم؛ failures أو partial workflows | Startup schema-version gate | DevOps + Backend |
| DOC-001 | P1 | Documents / Orthodontic agreements | شغّل `test:fullstack:documents` sequentially | due-date amendment على outstanding installment ينجح ويظهر في document snapshot | HTTP conflict `ORTHODONTIC_OBLIGATION_NOT_RESCHEDULABLE` | Request/response أعلاه؛ gate line 48؛ service reschedulability guard | Document/financial schedule workflow متوقف؛ لا corruption مثبت | Fixture-level assertion للـselected obligation before amendment + service contract test | Finance + Documents + QA |
| QA-001 | P1 | Regression test system | شغّل `npm run test:e2e` | Current UI regression suite تكون green وتختبر routes الحالية | 6 failures؛ stale labels/tabs + auth/session redirects | Trace/error contexts تحت `frontend/test-results`; current components ما فيهاش بعض labels القديمة | Regressions حقيقية ممكن تعدي لأن gate noisy وغير موثوق | Stable current-flow selectors + explicit login/setup assertion per spec | Frontend + QA |
| CAT-001 | P1 | Service Catalog / Doctor Visit | Query active services ثم افتح service selector | كل active option تتميز بوضوح، ومافيش ambiguity بين legacy/current | 47 active services؛ duplicate active names: `تبييض` و`خلع جراحي`; selector يعرض الاسم/السعر من غير source/version | `ServiceLinesEditor` في `DoctorVisitPage.tsx`; active catalog read-only query | اختيار service ID أو actual price غلط ممكن ينشئ charge غلط | Integration/UI test لduplicate names + selection/charge identity | Product + Clinical Frontend + Services Backend |
| ORTHO-001 | P1 | Orthodontic Case | اكتب diagnosis/start/stage/duration ثم اضغط Back/route away | warning أو draft persistence قبل فقد الإدخال | local state موجود من غير `useUnsavedChanges`; Back Link مباشر | `frontend/src/features/clinical/pages/OrthodonticCasePage.tsx` | فقد clinical draft قبل الحفظ | Navigation/unload draft-loss Playwright test | Clinical Frontend |
| DOC-002 | P2 | Patient Documents | افتح Upload، اختار file واكتب title/date ثم غيّر route | warning أو استعادة draft | dialog local state بلا unsaved guard | `PatientDocumentsPanel.tsx` `UploadDialog` | إعادة عمل، واحتمال رفع attachment بسياق غلط بعد الرجوع؛ لا server-side loss قبل upload | Upload draft navigation test | Documents Frontend |
| CLN-001 | P2 | Doctor Visit | افتح orthopedic Visit جديدة من غير user edit | الصفحة ما تعتبرش نفسها dirty قبل interaction، أو توضح إن default recommendation draft | initial load بيضيف follow-up recommendation وبعدها JSON comparison تعتبره dirty | `DoctorVisitPage.tsx` initialization lines around 91، dirty comparison 105–107، guard 115 | false warning يقلل الثقة؛ المستخدم ممكن يتجاهل warning حقيقي لاحقًا | Initial-load dirty-state test + product decision | Product + Clinical Frontend |
| SCH-001 | P2 | Appointments / Schedule | في edit/reschedule أدخل وقت خارج availability واضغط Save | submit disabled برسالة دقيقة قبل request | non-`patientFirst`/appointment path لا يعطّل Save على `slotAvailable`; أي HTTP 409 يتحول generic slot message | `AppointmentDialog.tsx`: `submit`, catch mapping، footer disabled expression | Backend يمنع invalid persistence؛ UX يسبب retries وممكن يخفي version/business conflict | Reschedule invalid-slot UI test + error-code mapping tests | Scheduling Frontend |
| FIN-001 | P1 | Compensation / Money | راجع money conversions والحدود | كل canonical money arithmetic تستخدم shared exact-money primitive | `compensation.service.ts` بيستخدم `Number(...).toFixed(2)` في أكتر من موضع بدل `shared/money`; Journey عنده cents parser منفصل | Source inspection؛ shared `money.ts` موجود لكن مش مستخدم هنا | rounding/validation divergence في payroll/compensation؛ corruption غير مثبت | Boundary/property tests + shared-money conformance | Finance Backend + independent Safety Reviewer |
| DOC-003 | P0 | Production Documents | راجع production config وproduct doc | durable private storage + malware scanning + failure/retry policy قبل enablement | موثق إن production storage/malware integration غير configured | `docs/product/patient-documents.md`; configuration paths | Malware/security exposure أو فقد document history لو feature اتفتحت production | Production adapter contract, malware quarantine, durability/restore drill | Security + DevOps + Documents |
| ARCH-001 | P2 | Architecture / High-risk services | راجع representative route→controller→service→repo | قواعد high-risk قابلة للمراجعة ومش مكررة | `finance.service.ts` ~1461 LOC، journey repository ~885، journey service ~620؛ money/validation formulas متكررة | LOC/source inspection؛ transaction tests قوية لكن boundaries كبيرة | يزيد احتمال تغيير جانبي وصعوبة safety review؛ لا defect data مثبت | Characterization tests قبل extraction | Backend Architecture + Finance Safety Reviewer |

## 5. Gate 1 — Reported failures disposition

| # | Reported issue | Status | Independent evidence |
|---|---|---|---|
| 1 | 150 EGP paid، outstanding 0، checkout fails without payment | **PASS (API/DB), UI fresh run NOT VERIFIED** | Isolated journey/finance tests passed. Read-only UAT synthetic completed exam record: appointment/visit `COMPLETED`, charges 150, paid 150, outstanding 0، handoff count 1. No fresh mutation allowed. |
| 2 | Cashier handoff doesn't reliably reach Reception | **NOT VERIFIED** | Current UAT had 11 handoffs، كلهم `ACKNOWLEDGED` ومربوطين بـ11 distinct Visits؛ no stranded row found. ده لا يثبت reliability under live race، ومافيش failed source request متاح. |
| 3 | Doctor can't continue same Visit after intermediate payment | **PASS (API/DB), UI fresh run NOT VERIFIED** | Synthetic UAT record: same Visit في `DRAFT`, appointment رجع `WITH_DOCTOR`, charges 11700, paid 900, outstanding 10800. Finance full-stack and concurrency tests passed. |
| 4 | Diagnosis missing from later summaries | **PASS (current model/API), historical failure NOT VERIFIED** | Completed UAT record had `diagnosis_present=true`; Patient journey mapper/UI يعرض previous diagnosis وvisit diagnosis. Original failed request/screenshot source مش متاح للتتبع. |
| 5 | Documents/orthodontic navigation loses drafts or false warnings | **FAIL** | ORTHO-001، DOC-002، CLN-001 مثبتين من state/navigation paths الحالية. |
| 6 | Current ortho draft unclear versus finalized history | **PASS (mock UI + API integration)** | UI labels `آخر متابعة تقويم معتمدة` مقابل `ملاحظة متابعة اليوم`; 6 UAT notes كلها `FINALIZED`; mocked narrow/desktop separation test passed. Fresh persistent UI mutation NOT VERIFIED. |
| 7 | Dental Chart compressed/unreadable | **PASS (current responsive implementation), Human UAT fresh run NOT VERIFIED** | Chart يستخدم stacked layout تحت container breakpoint و`min-w-[720px]` مع horizontal scroll. Mock tests passed. Existing 390px screenshots visually readable، لكنها pre-existing evidence فقط. |
| 8 | Oversized ambiguous service selector | **FAIL** | CAT-001: 47 active options + duplicate legacy/current names بلا disambiguation. |
| 9 | Generic schedule save / invalid time | **FAIL** | SCH-001. Backend overlap/window enforcement passed integration، لكن UI path يسمح submit ثم generic 409. |
| 10 | File issuance/exam/returning classification conflated | **PASS (API/model), full UI lifecycle NOT VERIFIED** | Repository classifies `RETURNING` فقط لو prior `visits.status='COMPLETED'` قبل appointment؛ file issuance first check-in path منفصل؛ integration tests passed. Existing appointment reuse doesn't issue duplicate file. |

## 6. Complete lifecycle coverage

المطلوب كان lifecycle واحد متصل من Call Center لحد Reports لكل من General Dentistry وOrthodontics. **النتيجة: NOT VERIFIED كـsingle end-to-end Human UAT lifecycle** لأن ممنوع تعديل business records، والـexisting persistent artifacts مش دليل مستقل.

اللي اتثبت independently:

- API modules اتغطت على disposable DB في 247 integration tests: auth, patients, employees, doctors/services, schedules, journey, medical history, notifications, inventory, suppliers, compensation, settings, finance, orthodontic agreements, documents, reports, operations, waitlist, laboratory, patient links.
- Finance + Reports full-stack flow نجح على disposable DB.
- Role restrictions للـCall Center نجحت في integration/mocked UI: مفيش prices، financial data أو private clinical history في contract المسموح.
- duplicate patient file prevention وreturning classification نجحوا في integration tests.
- longitudinal history بيتقرأ من completed Visits؛ مفيش copy للـprevious Visit بالكامل إلى Visit جديدة.
- General Dentistry وOrthodontic **fresh browser lifecycle من البداية للنهاية** لم يكتمل؛ Documents gate وقف، والdefault E2E suite red.

## 7. Finance audit

| Control | Status | Evidence / limitation |
|---|---|---|
| Exact canonical money arithmetic | **PASS مع risk FIN-001** | Shared bigint/cents tests passed في core finance؛ compensation path خارج الـprimitive الموحدة |
| First examination eligibility | **PASS** | Integration tests + 150 EGP completed synthetic state |
| Paid Visit checkout without new Payment | **PASS (API/DB)** | Isolated tests + reconciled completed UAT state؛ fresh browser not run |
| Overpayment rejection | **PASS** | Finance integration |
| Cash vs non-cash physical cash effect | **PASS** | Finance/report integration + full-stack report reconciliation |
| Prepayment receipt vs credit application | **PASS** | Full-stack finance gate |
| Partial installments / attendance obligations | **PASS in finance gate; Documents extension FAIL** | Core finance gate passed؛ due-date amendment document gate failed |
| No duplicate agreement/service charges | **PASS** | Idempotency/attendance integration and full-stack tests |
| Case-specific actual price and explicit zero | **PASS** | Catalog V2 integration; selector ambiguity remains CAT-001 |
| Refund/reversal/adjustment permissions | **PASS** | Integration boundaries; owner approval separate from execution |
| Closed-day + payment/close concurrency | **PASS** | Isolated concurrent integration tests |
| Retry/network idempotency | **PASS** | Service idempotency integration |
| No duplicate cashier-return/checkout collection | **PASS** | Journey/finance integration |
| Statement vs canonical source | **PASS** | Direct full-stack reconciliation |
| Report totals vs source records | **PASS** | Direct full-stack reconciliation |
| Cross-patient/branch/clinic denial | **PASS** | Integration authorization/tenant tests |

### Independent financial reconciliation snapshot

Finance/Reports full-stack gate reconciled the disposable DB directly:

```text
obligations=13
requestListObligations=20
actualRequests=1
canonicalCharges=13
executedRefunds=3
prepaymentReceipts=4
```

الأرقام اتاخدت من test-owned synthetic DB؛ مفيش frontend-calculated total اتقبل كدليل لوحده.

## 8. Clinical, patient-file and document audit

| Concern | Status | Evidence / gap |
|---|---|---|
| Patient identity | **PASS** | Patient module منفصل وصلاحياته backend-enforced |
| Patient-reported intake | **PASS** | Intake model/endpoint منفصل عن doctor-reviewed history |
| Versioned doctor-reviewed medical history | **PASS** | Version/conflict tests passed؛ historical entries not silently overwritten |
| Visit complaint/exam/diagnosis | **PASS** | Visit-specific fields؛ completed Visit immutable/addenda path covered |
| Longitudinal dental chart | **PASS (model/API)** | chart state منفصل عن individual Visit؛ responsive current UI evidence limited as above |
| Single active treatment plan + revisions | **PASS** | DB constraint/integration coverage |
| Actually performed procedures | **PASS** | executed service lines create canonical charges؛ planned estimates don't |
| Orthodontic ongoing notebook | **PASS with ORTHO-001** | finalized history/current note separation موجود؛ case draft navigation loss defect قائم |
| Consent / signed-document history | **BLOCKED for legal consent claim** | attachment/document history موجود؛ مفيش certified e-signature/legal-consent workflow. Paper/uploaded template لوحده مش إثبات موافقة رقمية قانونية |
| Financial agreements | **FAIL at document gate** | Finance core passes؛ DOC-001 prevents clean document proof |
| A4 printing | **PASS at automated generation; reference comparison BLOCKED** | generated clinical, ortho, statement/agreement PDFs موجودة واختبارات generation مرت؛ لكن الـtwo-page patient-file reference المذكور في التكليف **مش مرفق في الرسالة ولا موجود كreference مميز في repo**، فfield-by-field comparison ماينفعش يتدّعى |
| Production private attachments | **BLOCKED** | DOC-003 |

### Missing/duplicated responsibility notes

- Visit diagnosis/complaint تخص الجلسة؛ medical intake/history لها ownership/versioning منفصل. الشكل الحالي بيفصلهم، وده صح.
- Treatment-plan estimated cost لا ينشئ charge؛ performed service هي مصدر الاستحقاق. UI بيشرح ده.
- Ortho case setup draft محتاج owner واضح للحفظ/الإلغاء قبل التنقل؛ حاليًا responsibility غير محمية.
- Document upload title/date/context محتاج unsaved lifecycle؛ حاليًا browser state هو المصدر الوحيد قبل upload.
- uploaded consent image/PDF لازم يتسمى artifact فقط، مش “legally signed” من غير قرار قانوني وidentity/signature evidence.

## 9. Architecture and security review

### What held up

- Auth context بيشتق identity/clinic/branches من Backend token/session، مش من editable request fields.
- representative money/journey mutations محاطة transactions، ومعاها optimistic versions وDB locks/constraints.
- cross-tenant/branch and permission tests واسعة ونجحت.
- completed clinical corrections تعتمد addenda/versioning بدل silent overwrite.
- no patient PII ظهر في application logs اللي اتراجعت أثناء الاختبارات.

### Structural risks and safe extraction boundaries

1. `finance.service.ts`: افصل policy calculators/read-only projections عن transaction orchestration بعد characterization tests؛ transaction boundary تفضل في application service.
2. `knex-journey.repository.ts`: افصل query projections (worklists/patient history) عن mutation repository من غير نقل business rules للـSQL layer.
3. وحّد money parsing/formatting في `shared/money.ts`، خصوصًا compensation وjourney، بعد independent finance safety review.
4. Error-code-to-Arabic-message mapping يبقى typed وفي UI boundary؛ مايتحولش كل `409` لنفس السبب.
5. startup migration compatibility check يبقى fail-fast؛ مايتعملش auto-migrate للـHuman UAT أو production.

ملاحظة test harness: PostgreSQL طبع warning متكرر `Calling client.query() when client already executing`; الاختبارات نجحت، لكن لازم يتعالج كـresource/concurrency hygiene عشان ما يخبيش race أو connection misuse.

## 10. Whole-system smoke matrix

`UI opens` هنا معناها test current UI route/render، مش مجرد HTTP 200. `Workflow` و`DB` متفصلين عمدًا.

| Feature | UI opens | API works | Full workflow | DB reconciled | Authorization | Overall |
|---|---|---|---|---|---|---|
| Owner/Admin | PASS (mocked E2E) | PASS | NOT VERIFIED live | PARTIAL | PASS | **NOT VERIFIED** |
| Reception | FAIL in default E2E (login/route assertion) | PASS | PARTIAL | PASS for journey/finance | PASS | **FAIL** |
| Doctor | PASS (mocked/current components) | PASS | PARTIAL | PASS | PASS | **FAIL** بسبب ORTHO-001/CAT-001 |
| Call Center | PASS (mocked mobile) | PASS | NOT VERIFIED full live | PARTIAL | PASS incl. privacy | **NOT VERIFIED** |
| Reports | PASS in full-stack gate | PASS | PASS synthetic | PASS | PASS | **PASS** |
| Payroll/Compensation | PASS mocked | PASS | NOT VERIFIED live | PASS integration | PASS | **FAIL** بسبب FIN-001 risk |
| Inventory | PASS mocked | PASS | NOT VERIFIED live | PASS integration | PASS | **NOT VERIFIED** |
| Laboratory | PASS mocked | PASS | NOT VERIFIED live | PASS integration | PASS | **NOT VERIFIED** |
| Documents | FAIL full-stack gate | PASS partially | FAIL | PARTIAL | PASS | **BLOCKED** |
| Settings | PASS mocked | PASS | NOT VERIFIED live | PASS integration | PASS | **NOT VERIFIED** |
| Notifications | PASS mocked | PASS | NOT VERIFIED external delivery | PASS integration | PASS | **NOT VERIFIED** |
| Waitlist | PASS mocked | PASS | PASS synthetic | PASS integration | PASS | **PASS (synthetic)** |
| Work Center / connected ops | PASS mocked | PASS | PASS synthetic; external providers blocked by config | PASS integration | PASS | **NOT VERIFIED production** |

## 11. Evidence index

### Evidence generated by this independent run

- Backend/Frontend command outputs listed in section 3.
- Playwright traces, screenshots and error contexts under `frontend/test-results/` are generated by the failing runs. Documents gate screenshot was blank/API-only, فمش مفيد بصريًا؛ الـrequest/response هو الدليل.
- Read-only UAT reconciliation (synthetic IDs only):
  - completed paid exam: appointment `f223…`, visit `105d…` — 150 charged / 150 paid / 0 outstanding / 1 handoff.
  - cashier-return proof: appointment `6e2a…`, visit `34ae…` — 11700 charged / 900 paid / 10800 outstanding / same Visit `DRAFT`, appointment `WITH_DOCTOR`.
  - in-progress exam: appointment `0b6f…`, visit `0e54…` — not completed، therefore not accepted as checkout proof.

### Pre-existing artifacts inspected but not accepted as independent execution

- `.uat-evidence/screenshots/dental-chart-human-usability-390.png`
- `.uat-evidence/screenshots/dental-chart-orthodontic-390.png`
- `.uat-evidence/screenshots/uat-correction-doctor-tool.png`
- `.uat-evidence/screenshots/catalog-v2-bridge-editor-390.png`
- `.uat-evidence/confirmed-billing-browser-results.json` and existing PDFs/screenshots

دي useful visual context فقط؛ metadata/results المكتوبة بواسطة agent سابق مش proof مستقل.

## 12. Missing product/business decisions

لازم Product/Engineering يجاوبوا قبل implementation في النقاط دي:

1. لما legacy وCatalog V2 يكونوا active بنفس الاسم، هل المطلوب deactivate/migrate legacy، ولا عرض source/version بوضوح، ولا منع duplicate active semantic service أصلًا؟
2. الـauto-created orthodontic follow-up recommendation في Doctor Visit: هل تعتبر unsaved clinical draft لازم warning من أول load، ولا مجرد suggestion لا تدخل dirty state إلا بعد user acceptance؟
3. لو obligation اتغطت جزئيًا/كليًا بـprepayment، أنهي installment يفضل eligible لتعديل due date، وإيه ترتيب allocation الرسمي اللي Documents gate لازم يعتمد عليه؟
4. هل Reception reschedule لازم يمنع invalid time client-side فقط مع بقاء Backend authority، وإيه الرسائل العربية المطلوبة لكل conflict code (`slot`, `stale version`, `closed day`, `doctor availability`)?
5. هل uploaded consent مجرد scanned artifact، ولا مطلوب legally valid digital consent؟ لو الثاني: مطلوب jurisdiction/legal requirements، signer identity، signature evidence، revocation/version policy.
6. في production، مين مالك قرار provider/storage retention، malware quarantine SLA، backup/restore وdocument deletion/legal hold؟

## 13. Release blockers and engineer handoff

### Blockers

1. أصلح DOC-001 وخلّي Documents full-stack gate green مع assertion على canonical obligation state.
2. وحّد/صحح default E2E suite؛ كل failure لازم يتصنف product defect أو test defect ويتقفل، من غير تجاهل جماعي.
3. امنع تشغيل Backend على schema المتأخر أو وفّر documented explicit environment selection؛ مايتعملش silent migration.
4. اقفل CAT-001 قبل أي production billing use للselector.
5. اقفل ORTHO-001 قبل الاعتماد على clinical draft entry.
6. production documents تفضل disabled لحد durable storage + malware scanning + restore evidence.
7. FIN-001 يحتاج Safety Review مستقل قبل أي refactor أو behavior change.

### Re-test order

1. Product يجاوب business questions 1–4.
2. Backend/QA يصلحوا Documents fixture/contract ويضيفوا canonical-state assertions.
3. Frontend/QA يحدثوا E2E flows الحالية ويثبتوا auth/session setup.
4. Services/Clinical يصلحوا catalog ambiguity وdraft navigation، مع behavioral tests.
5. Finance Safety Reviewer يراجع money unification بشكل مستقل.
6. شغّل بالترتيب: typecheck/unit → isolated integration → finance gate → documents gate → default E2E → fresh Human UAT lifecycle بإذن صريح لكتابة synthetic records.
7. بعد كده فقط Human approver يقرر UAT/production readiness.

## Final recommendation

`IMPLEMENTATION REQUIRED — VERIFIED DEFECTS`

Human approval remains pending.
