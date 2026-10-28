# Prompt 07 — Treatment Plans and Orthodontic Agreements

## Goal

Close only source-proven V1 integrity gaps in the existing Journey and Finance modules while preserving the approved separation between proposed treatment, clinical execution, Charge recognition, Payment, patient credit, and orthodontic obligations.

## Reuse decision

- Keep `JourneyService` and `KnexJourneyRepository` as the treatment-plan and clinical-execution boundary.
- Keep `TreatmentBillingService` and the existing `finance_idempotency_commands` table as the ordinary-treatment financial authorization boundary.
- Keep `AgreementService` and the existing orthodontic agreement/version/obligation tables unchanged unless a failing test proves a defect.
- Do not add a second treatment-plan engine, command ledger, payment flow, or approval state.

## Source-backed gaps

1. A Visit carries optimistic locking for the Visit but not for the shared active Treatment Plan. Two separate Visits can therefore save sequentially against different snapshots and the later save can silently overwrite plan decisions.
2. Ordinary-treatment activation binds an idempotency key only to the Treatment Plan Item. Reusing the same key with changed totals, terms, acceptance evidence, restoration data, or override reason can return the original financial result instead of rejecting changed intent.
3. The Doctor editor labels `approval_status` as a preliminary patient decision while financial activation also uses it for recorded acceptance. This is an existing semantic overlap. Prompt 07 will not redefine it without an approved rule, and will preserve covered-agreement execution behavior.
4. The active Treatment Plan is patient-scoped, but the draft save path does not verify that its authoring Doctor matches the current Visit Doctor. A different assigned Doctor can therefore overwrite another Doctor's plan without an explicit reassignment/correction workflow.

## Implementation plan

### Task 1 — RED: shared Treatment Plan optimistic locking

- Add an integration test with two authorized Visits loading the same plan version.
- Save the first plan edit successfully.
- Prove the second stale plan edit is rejected and cannot change items, revisions, or audit history.
- Extend the Visit draft contract with the expected Treatment Plan version (`null` only when no active plan was loaded).

### Task 2 — GREEN: version-safe plan mutation

- Validate the expected Treatment Plan version in `JourneyService`.
- Lock the active plan and compare the submitted expected version before any plan mutation.
- Reject create/update races with `TREATMENT_PLAN_VERSION_CONFLICT`.
- Reject cross-Doctor plan mutation with `TREATMENT_PLAN_DOCTOR_MISMATCH`; do not infer reassignment authority from Visit assignment.
- Keep the Visit, plan revision, and audit writes inside the current transaction so rejection rolls everything back.
- Send the loaded plan version from the existing Doctor Visit UI and surface the existing localized conflict response.

### Task 3 — RED: treatment-billing semantic idempotency

- Add isolated PostgreSQL tests proving identical retries return one Billing Unit and one set of Charges.
- Reuse the key with changed total, term schedule, acceptance evidence, restoration identity, expected version, or override reason and require an explicit conflict.
- Prove concurrent changed-intent requests cannot both succeed.
- Prove failed activation leaves no orphan command identity.
- Prove authorization and branch scope are checked before replay.

### Task 4 — GREEN: canonical financial command identity

- Proceed only after independent financial Safety Review.
- Use `financialCommandFingerprint` and the existing Migration 69 command table; do not add a migration.
- Claim the command in the same transaction as Treatment Billing activation.
- Bind the key to the complete normalized financial intent and fail closed on mismatches or legacy partial state.
- Preserve existing Charge uniqueness and exact minor-unit arithmetic.

### Task 5 — focused UX and regression verification

- Add/update frontend tests only where the new expected-plan-version contract changes behavior.
- Run Impeccable detection for any changed UI file.
- Verify treatment-plan, Journey, Treatment Billing, orthodontic agreement, permissions/privacy, CRM/booking, and live-authorization regressions.
- Run TypeScript, lint, builds, disposable PostgreSQL suites, selected browser flows, and `git diff --check`.
- Request a fresh independent code review of the final diff.

## Disaster review

- **Silent clinical overwrite:** without a plan-version precondition, a second Doctor/Visit can replace a newer clinical plan while both Visit records appear valid.
- **Financial replay ambiguity:** without a semantic command identity, a changed payment schedule can be mistaken for a harmless retry, hiding that the accepted agreement differs from the stored one.
- **Partial writes:** command identity, Billing Unit, terms, Charge, plan approval, revision, and audit must share the existing transaction; otherwise retries can become permanently blocked or duplicate money.
- **Authorization disclosure:** idempotent replay before current item/branch authorization can expose whether another branch already activated treatment.
- **Historical corruption:** changing approval semantics or rewriting existing agreement/Charge rows would alter accepted clinical/financial history; this plan does neither.
- **Schema drift:** adding another idempotency table would duplicate Migration 69 and complicate upgrade safety; this plan reuses the existing canonical table.
- **UI stale state:** if the frontend omits the shared plan version, the backend cannot distinguish a legitimate edit from a stale snapshot; the contract and UI must change together.

## Safety rulings

- Work on the current isolated feature branch because the Owner required this exact repository/HEAD and prohibited commits; no new worktree is necessary.
- Use only disposable randomized PostgreSQL databases ending in `_test`.
- Preserve `qa-evidence/` and all persistent databases.
- No staging, commit, push, deployment, or Prompt 08 work.
