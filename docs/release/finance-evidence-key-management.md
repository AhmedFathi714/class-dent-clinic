# Finance evidence key management

## Scope

`FINANCE_EVIDENCE_ENCRYPTION_KEY` protects manual InstaPay refund settlement and reconciliation evidence. It must be a base64-encoded 32-byte random key kept outside Git and application logs.

## Provisioning and custody

1. Generate the key in the deployment secret-management system (a command such as `openssl rand -base64 32` is suitable on an access-controlled operator machine).
2. Store the active value in the production secret manager, not in `.env` files committed to the repository.
3. Keep an independently protected recovery copy under the clinic's documented break-glass procedure. Access must be limited and audited.
4. Inject the key into the Backend process only. Never expose it to the browser, screenshots, support exports or telemetry.

The application may start without this key so non-settlement workflows and historical read-only access remain available. Recording, reconciling or posting an InstaPay refund fails closed with `FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE` until the correct key is restored.

## Loss, restart and recovery

- A restart must receive the same key. The Backend authenticates stored AES-256-GCM evidence again before final posting.
- Missing, wrong or damaged keys do not permit a plaintext fallback. Pending InstaPay refunds remain unposted and patient balances remain unchanged.
- Restore the verified recovery copy, restart the Backend and rerun the settlement verification. Do not recreate or edit encrypted database fields.
- If the key cannot be recovered, stop the affected refund workflow and escalate. A new attestation/recovery procedure requires a separately approved, append-only financial design; historical evidence must not be rewritten.

## Rotation and evidence versions

Evidence format version `2` is separate from encryption key version `1`. The current release supports key version `1` only and deliberately rejects unknown versions. Do not rotate the key in place: existing lookup hashes and encrypted evidence depend on it. A future rotation requires a versioned key ring, dual-read verification, an approved migration/re-attestation policy and independent financial QA.

Legacy format-version `1` rows remain readable for history, but cannot be used to newly post an InstaPay refund. Final posting requires authenticated format-version `2` settlement and reconciliation evidence.

## Operational checks

- Confirm the secret exists and has the expected decoded length without printing it.
- Exercise a synthetic InstaPay settlement/reconciliation/posting flow in an isolated `_test` database after deployment.
- Alert on `FINANCE_EVIDENCE_PROTECTION_UNAVAILABLE`, `EXTERNAL_REFUND_EVIDENCE_INVALID` and unexpected evidence-version errors without including patient or evidence content.
- The current V1 process permits the same authorized Owner to record, reconcile and post. This is an accepted operational residual risk; immutable evidence, separate workflow states and audit identity remain mandatory.
