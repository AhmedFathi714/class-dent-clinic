# OBS-001 — System Observability Engineering Contract & Roadmap Overlay

## Status and scope

Approved mandatory V1 requirement. This document overlays the existing 16 implementation prompts and four independent QA gates; it does not create a separate project or change their product priority.

Prompt 00 is specification and source audit only. No collector, vendor account, production agent, telemetry SDK, alert, subscription, database migration, or deployment is authorized by this document. Prompt 01 must not start until Owner review.

## Outcomes

Class Dent must provide two deliberately separate systems:

1. **Technical Observability** for the technical Owner/developer: availability, latency, resource pressure, database health, exceptions, release health, backup outcomes, and alerting.
2. **Business Activity Audit** inside the authorized ERP: who performed an important business action, what authorized outcome occurred, when it happened, and the immutable/corrective history.

Technical telemetry is diagnostic and may be sampled or expire. It is never the system of record for business activity. Business audit is durable domain data and must not be exported wholesale to an external monitoring provider.

## Prompt 00 — current code reality

### Existing capability

| Area | Current implementation | Evidence |
| --- | --- | --- |
| Structured logger | `pino` JSON outside Development; `pino-pretty` locally; environment log levels | `backend/src/shared/Logging/logger.ts` |
| Secret redaction | Known password, token, authorization, cookie and session paths are redacted | `backend/src/shared/Logging/logger.ts` |
| Error contract | `AppError(statusCode, code, details)` and safe generic 500 response | `backend/src/shared/errors/appError.ts`, `backend/src/shared/middleware/error.middleware.ts` |
| Startup diagnostics | Runtime environment, migration count, latest migration and port are logged; startup rejection is fatal | `backend/src/server.ts` |
| Liveness | `GET /api/health` returns process liveness | `backend/src/modules/health/health.routes.ts` |
| Readiness | `GET /api/health/ready` executes `select 1` and returns 503 on failure | `backend/src/modules/health/health.routes.ts` |
| Database pool | Explicit Knex PostgreSQL pool min/max | `backend/src/shared/database/knex.ts` |
| Business audit | `audit_logs` contains clinic/branch/actor/action/entity/reason/metadata/time and indexes; actor role snapshots are trigger-captured | migrations `202610090001_create_core_foundation.js`, `202610150007_audit_actor_role_snapshots.js` |
| Security audit | Dedicated `security_audit_events` writer for account lifecycle actions | `backend/src/modules/auth/infrastructure/postgres-security-audit-writer.ts` |
| Audit privacy contract | Sensitive secrets, document bytes and private clinical text are prohibited in audit metadata | `docs/product/audit.md` |
| Release value | `APP_VERSION` is exposed in Settings when configured | `backend/src/modules/settings/settings.service.ts` |
| Backup verification | Local guarded backup/restore scripts exist for Development/Human UAT and disposable rehearsals | `backend/scripts/backup-and-verify-local-uat.js`, `backend/scripts/restore-local-rehearsal.js` |

### Missing or insufficient capability

- No Request ID / Correlation ID middleware, response header, AsyncLocal request context, or correlation across logs and business audit.
- No HTTP access log, duration histogram, request/failure counter, route-template normalization, or outcome classification.
- Production logger use is currently limited mainly to startup and unexpected errors. Expected failures and successful operations have no technical trace contract.
- Unexpected error logs have method and raw `req.path`, but no request/release/route-template context. Redaction cannot protect arbitrary future objects if a developer logs a request body or rich domain object.
- No metrics registry/export endpoint, OpenTelemetry SDK/Collector, Prometheus-compatible metrics, traces, or dashboards.
- No Knex pool metrics, database error counter, SQLSTATE classification, transaction timing, or slow-query detector. Raw SQL/bindings must not be logged when this is added.
- Readiness checks database connectivity only; a failure is not logged or counted, and there is no dependency-specific status or alert.
- No Sentry/equivalent error tracking, release artifact binding, frontend error monitoring, source maps, or regression alert.
- No host CPU/RAM/disk monitoring, PostgreSQL capacity/connection/replication monitoring, or disk-exhaustion alert.
- No external uptime monitor able to detect that both the application and its own host are down.
- Backup scripts do not publish monitored success/failure heartbeats, freshness, size anomaly, or restore-drill status.
- Background notification/message jobs do not share a standard attempt/outcome/duration/retry/dead-letter telemetry contract.
- Authorization failures have no centralized safe technical security signal. Account lifecycle audit exists, but login failures and suspicious denial rates are not a complete monitoring feed.
- Business audit writers are distributed across modules. Coverage is broad, but same-transaction atomicity and metadata safety are not centrally enforced for every command.
- `audit.view` is not a generic Owner activity viewer; current product documentation explicitly limits the exposed projection.
- No documented SLOs, alert thresholds, escalation owner, acknowledgement target, incident severity model, retention policy, or incident runbook.
- The current large untracked worktree remains non-reproducible from Git. Monitoring cannot prove release identity until Prompt 00 source recovery is complete.

## Canonical event classification

Every request, job attempt, and instrumented use case uses one of these bounded outcomes:

| Outcome | Meaning | Typical examples | Alert behavior |
| --- | --- | --- | --- |
| `SUCCESS` | Authorized operation completed or idempotent replay returned its original result | booking created, payment recorded, duplicate retry returns same payment | No outage alert; business counters may increment |
| `HUMAN_INPUT_ERROR` | Input is malformed or incomplete and the user can correct it | missing required field, invalid date/amount format | Dashboard only; rate anomaly may indicate UX defect |
| `BUSINESS_REJECTION` | Valid request rejected by an expected rule or permission | occupied slot, stale version, insufficient permission, closed cash day, duplicate external reference | Not a server outage; bounded-code trend/security alert only when anomalous |
| `TECHNICAL_FAILURE` | System/dependency could not complete the operation | unhandled exception, database unavailable, timeout, storage/provider failure | Error budget and alert candidate |

HTTP status alone does not determine the class. In particular, `401/403/409/422/429` are not automatically outages, while a provider failure represented safely by `503` is a technical failure.

## Technical telemetry contract

### Request context

- Generate a UUID request ID at the trusted application edge. Accept an inbound `X-Request-ID` only if it matches the approved bounded UUID format; otherwise replace it.
- Return `X-Request-ID` in every HTTP response, including errors.
- Keep request context with `AsyncLocalStorage` or an equivalent request-scoped adapter so Controller, Service and Repository diagnostics use the same ID without passing Express objects into domain code.
- Background jobs generate a new correlation ID and preserve a separate safe `causation_id` when invoked by an earlier request/event.

### Structured log envelope

Allowed standard fields are bounded and schema-tested:

```text
timestamp, level, service, environment, release,
request_id, trace_id, module, operation,
http.method, http.route_template, http.status_class, duration_ms,
outcome, error_code, dependency, retry_count
```

External technical telemetry must not contain raw URL parameters, query strings, request/response bodies, patient/user/clinic/branch identifiers, names, phones, emails, DOB, diagnoses, notes, documents, money instrument details, credentials, tokens, cookies, headers, SQL bindings, or database rows.

The opaque `request_id` is the bridge between the systems. When a sensitive business command is audited, its local business audit metadata may store only that request ID plus approved domain identifiers. An authorized operator can investigate locally; the external provider cannot reconstruct the patient record.

### Metrics

Metric labels must be low-cardinality: service, environment, release, route template, method, status class, bounded outcome/error code, module and dependency. Never use request IDs or business identifiers as labels.

Minimum metrics:

- HTTP request count, active requests, duration histogram and technical-failure count.
- Authentication rejection/lockout rate without identifiers.
- PostgreSQL pool used/free/pending connections, acquisition wait, query duration, slow-query count, transaction rollback and database error count.
- Node process CPU, memory, event-loop lag, open handles and restart count.
- Job attempt/success/retry/failure/age, notification delivery result, and dead-letter/backlog size where a real queue/provider exists.
- Backup last-success timestamp, duration, encrypted artifact size, failure count, and last verified-restore timestamp.
- Critical transaction failure counters for payments, financial corrections, appointment booking and inventory posting. These report technical outcome only; authoritative totals remain in PostgreSQL.

Slow-query telemetry records a stable query name/fingerprint, duration and safe SQLSTATE class only. It never records SQL text or bindings.

### Traces and exceptions

- Use OpenTelemetry-compatible context/instrumentation behind adapters to avoid vendor lock-in.
- Use sampled traces for latency investigations; never attach domain payloads.
- Use Sentry or equivalent for unhandled Backend/Frontend exceptions and release health. Disable Session Replay and request-body/default-user capture unless a later security review proves a safe need.
- Sentry `beforeSend`/equivalent must enforce allowlisting, not rely only on vendor-side scrubbing.
- Source maps are uploaded as release artifacts using deployment credentials; they are not publicly served.

## Proposed production architecture

```text
React + Express + Knex/PostgreSQL
        |          |
        |          +-- permanent Business Audit in PostgreSQL
        |
        +-- Pino JSON stdout + OpenTelemetry metrics/traces
                          |
                 local Grafana Alloy / OTel Collector
                          |
                 Grafana Cloud (logs/metrics/traces/dashboards)

Frontend/Backend unhandled exceptions --sanitized--> Sentry

Independent external uptime service -----------> public liveness/readiness probes

Host/PostgreSQL/backup exporters ---------------> Collector/Grafana alerts
```

Recommended tools for Prompt 15, subject to Owner cost/security approval:

- **Grafana Cloud** with Grafana Alloy/OpenTelemetry Collector for metrics, sanitized logs, infrastructure/PostgreSQL dashboards and alert rules.
- **Sentry** for exception grouping, stack traces and release health only.
- **UptimeRobot or equivalent independent provider** for external HTTPS/liveness monitoring. It must not depend on the monitored server or Grafana stack.
- `node_exporter`/host integration and PostgreSQL exporter/managed-database metrics. Exporter credentials are read-only and least-privileged.
- Alert delivery initially to two independent channels owned by the technical operator; SMS/phone escalation is added only if required by the incident policy.

Self-hosting the full observability stack on the same clinic server is not recommended for V1 because it cannot report host loss and adds storage/upgrade/on-call burden. A local collector may buffer briefly, but external telemetry is not the only copy of business evidence.

## Business Activity Audit contract

- Important successful mutations are written inside the same database transaction as the business change, or in the domain's immutable history table when that is the canonical history.
- Corrections append an authorized event; they do not overwrite or delete financial/clinical history.
- Expected rejected requests are technical classified events unless a security/product contract specifically requires a permanent security audit event.
- Owner activity UI requires a dedicated Backend permission such as `audit.activity.view`; frontend visibility is not authorization.
- Every query is clinic-scoped and branch-scoped where applicable, paginated, date-bounded, allowlisted by event type, and projects only approved metadata.
- Call Center never receives finance/private clinical activity. Reception receives only its operational scope. Raw `audit_logs` metadata is never exposed as a generic dump.
- The Owner view must distinguish `SUCCEEDED`, `REJECTED`, and later corrective actions without pretending that a technical log is a business record.

## Roadmap integration

### Prompt 00 — Current Source Baseline

- Recover a reproducible Git source and bind QA evidence to a source/release identity.
- Audit logging, errors, health, audit history and monitoring gaps.
- Approve this architecture, privacy allowlist, classification model, retention, tool budget and incident ownership.
- No SDK, collector, subscription, migration or deployment.

### Prompt 01 — Engineering Foundation

Implement only the vendor-neutral application foundation:

1. Request/correlation context and `X-Request-ID` response contract.
2. Pino child logger with explicit allowlist and tests proving PII/secrets are absent.
3. Central HTTP completion logging, duration metrics and outcome classifier.
4. Consistent error-code registry rules without breaking existing API codes.
5. Knex pool/database error and configurable slow-query instrumentation without SQL/bindings.
6. Internal metrics endpoint or collector export path, unreachable from the public application network.
7. Liveness/readiness dependency metrics and release identity.
8. Unit/integration tests for correlation, classification, cardinality and sanitization.

No paid vendor or production deployment is required in Prompt 01.

### Prompts 02–14 — Feature development

Each vertical slice adds feature-specific telemetry and permanent audit where appropriate:

| Feature family | Successful operation | Human/business rejection | Technical failure |
| --- | --- | --- | --- |
| Patient registration | registered/file issued counters; permanent audit | duplicate candidate, invalid input | transaction/database failure |
| Booking | create/reschedule/cancel/confirm counters; permanent audit | overlap, stale availability, closed schedule | database/timezone/provider failure |
| Paper-first treatment/Visit | authorized workflow transition audit | missing prescription/acceptance, invalid state | transaction/storage failure |
| Payments/agreements/refunds | existing immutable finance/audit history | duplicate reference, unauthorized approval, closed cash day | commit/provider failure; critical alert after reconciliation-safe classification |
| Inventory | movement/request/return audit | insufficient stock, stale count | transaction/database failure |
| Authorization | successful sensitive action audit where required | denied/lockout counters without identity | token/database dependency failure |
| Jobs/notifications | attempt/result/retry metrics and provider reference kept locally | invalid recipient/business cancellation | provider timeout, retry exhaustion/backlog alert |

Feature acceptance must prove all four canonical outcome classes where they apply and prove no telemetry payload contains synthetic PII fixtures.

### Prompt 15 — Production Infrastructure

1. Approve contracts/DPA, region, retention and access for chosen vendors.
2. Provision separate Production projects/stacks; no shared Development credentials.
3. Deploy collector/exporters with egress allowlist and least privilege.
4. Configure sanitized Grafana dashboards and Sentry release tracking.
5. Configure external HTTPS, liveness, readiness and certificate-expiry checks.
6. Monitor CPU, RAM, disk, process restart, PostgreSQL connection/capacity/failure and backup freshness/restore drill.
7. Define SLOs and alert thresholds from an initial measured baseline; avoid invented latency thresholds.
8. Implement severity, acknowledgement, escalation, maintenance-window and incident runbooks.
9. Prove alerts by controlled outage, database-unavailable simulation, critical transaction fault and backup failure in a non-production rehearsal before go-live.

## Retention and access policy

Proposed minimum Production policy for approval:

- Sanitized technical request/application logs: 30 days.
- Sampled traces: 14 days.
- Metrics: 13 months for capacity and reliability trends.
- Exception events: 90 days; issue summaries may remain longer without event payloads.
- Development/test telemetry: maximum 14 days and a separate project.
- Business/security audit: no automatic deletion in V1. It remains in PostgreSQL and protected backups until an explicit clinic/legal retention and deletion policy is approved.

Technical telemetry access is limited to the technical Owner/developer using MFA and individual accounts. Business audit access is enforced by ERP Backend RBAC. Vendor support access, exports and API tokens require least privilege, rotation and documented revocation. Production and non-production data/projects must be isolated.

## Cost model

Cost approval occurs in Prompt 15 using measured volume. Components are:

- Grafana Cloud plan/base fee plus metrics series/DPM, log ingestion/retention/query, trace volume, database/host hours and synthetic checks.
- Sentry plan plus error/event/trace volume and retention. AI debugging is not required.
- External uptime check frequency, monitor count, seats and notification channels.
- Host/managed PostgreSQL monitoring, telemetry egress, encrypted backup storage and restore rehearsal resources.
- SMS/phone/on-call escalation and human incident-response time.

Planning ranges as of 2026-10-24, to be rechecked before purchase:

- Pilot can start at **US$0/month** within free tiers, but Grafana free retention is 14 days and UptimeRobot free checks are 5-minute, below the proposed Production retention/response target.
- A small paid baseline is approximately **US$57/month before usage, tax, egress and SMS**: Grafana Cloud Pro from US$19/month + usage, Sentry Team around US$29/month, and an external one-minute uptime tier around US$9/month.
- Actual Production cost must be calculated from a sanitized one-week staging volume test with budget alerts and ingestion caps. Enterprise plans are not justified for current V1 scale unless legal/security procurement requires them.

Current pricing references: [Grafana Cloud pricing](https://grafana.com/pricing/), [Grafana Cloud pricing and usage](https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/), [Sentry pricing reference](https://sentry.io/pricing/), and [UptimeRobot pricing](https://uptimerobot.com/pricing/).

## Acceptance criteria

### Prompt 00 gate

- Current capability and gaps are evidence-linked to source files.
- Tool architecture, privacy allowlist, retention proposal, cost components and roadmap mapping are documented.
- No infrastructure, provider account, code instrumentation or persistent database is changed.
- Prompt 01 waits for Owner approval.

### Prompt 01 gate

- Every response has a valid unique `X-Request-ID`; a valid inbound ID is safely propagated according to the edge policy.
- Successful, validation, conflict/authorization and unhandled-failure requests produce the correct bounded outcome.
- HTTP latency/status/error metrics use route templates and bounded labels; tests reject high-cardinality identifiers.
- A simulated slow query reports only fingerprint/name and duration; SQL text, bindings and rows are absent.
- Sanitization tests inject patient names, phones, diagnoses, tokens, cookies and payment details and assert none reach logs, metrics, traces or exception events.
- Technical telemetry failure never blocks or rolls back a business transaction.
- Business mutation and its audit event commit or roll back together where the domain contract requires it.

### Feature gates for Prompts 02–14

- Every critical feature demonstrates `SUCCESS`, relevant expected rejection classes, and `TECHNICAL_FAILURE` without alert misclassification.
- Duplicate/retried booking, payment and inventory commands preserve idempotency and do not inflate success/business counters.
- Authorization and tenant tests prove no cross-clinic/branch audit visibility.
- GET/read endpoints produce no business audit mutation.

### Prompt 15 production gate

- Public HTTPS and external liveness/readiness checks are green and release identity is visible.
- Controlled API outage triggers the expected alert and escalation; recovery resolves it.
- Controlled database unavailability triggers a dependency alert without leaking connection details.
- A synthetic critical transaction failure is traceable by request ID while containing no patient/financial payload.
- Backup failure/staleness alerts and a successful matched restore drill are verified.
- CPU, RAM, disk, process restart and PostgreSQL saturation alerts are rehearsed.
- Dashboards distinguish expected business rejections from technical outages.
- Access review, MFA, secret rotation, retention, cost caps, runbooks and alert owners are signed off.

## Disaster review

- Logging request bodies or SQL bindings could export patient, clinical, authentication or payment data to an external vendor.
- Unbounded labels such as patient/request IDs can make metrics unusable and create uncontrolled cost.
- Alerting on all `4xx/409` responses will hide real outages in noise and incorrectly classify normal booking conflicts as infrastructure incidents.
- Treating technical logs as audit loses durable evidence through sampling/retention and bypasses ERP RBAC.
- Running the only monitoring stack on the clinic server makes host failure invisible.
- Blocking a transaction on telemetry delivery can stop appointments or payments during a monitoring outage.
- Deploying monitoring before source reproducibility prevents reliable release attribution and incident rollback.
- A generic raw audit viewer can expose cross-branch financial or clinical metadata even when the underlying feature permission is denied.

## Prompt 00 decision

**SPECIFIED — PENDING OWNER REVIEW. Prompt 01 has not started.**
