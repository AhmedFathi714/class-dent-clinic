# V1 Essential Fixes — Approved Design

## Scope

This slice fixes four approved operational gaps without changing financial or clinical business rules:

1. Missing Clinic booking-window configuration must be an explicit setup state, not a generic schedule validation failure. Operational dashboards keep successfully loaded appointment and Doctor data; booking and schedule mutations remain blocked until an Owner uses the existing Settings workflow.
2. Patient-document upload choices come from a patient-scoped Backend policy. Clinical categories remain contingent on the live Doctor–Patient relationship and branch access. Malware scanning remains fail closed.
3. Multi-role users must pass through an explicit workspace chooser on every new authenticated login session, then may switch without logging out. No first-role fallback is permitted. The selection is user-scoped, session-only browser state and never changes the roles or permissions in the access token. Single-role users enter their only workspace directly.
4. Greetings use the authenticated employee display name, the active workspace, and Cairo local time. Existing employee onboarding is integration-audited only; its temporary-credential and MANUAL_ONLY security contracts remain unchanged.

## Interface decisions

- `CLINIC_BOOKING_WINDOW_REQUIRED` is the stable Backend code for a missing effective booking window. It is separate from malformed interval errors.
- Owner daily operations represent the condition as `SETUP_REQUIRED` per Doctor and return empty schedule intervals. Appointment and Doctor counts remain authoritative and visible.
- The setup state links authorized Owners to the existing `/settings` booking-hours workflow. No default hours are inserted or inferred.
- The document module exposes a patient-scoped upload policy containing only allowed categories. The upload command independently rechecks the same policy.
- The active workspace is selected from roles already present in the authenticated session and stored under a user-scoped `sessionStorage` key. A multi-role session with no valid explicit selection is gated at `/select-workspace`, including direct links. Logout, expiry and a new login clear the choice; refresh within the same session retains it. Revocation removes an invalid selection on the next live authorization refresh.

## Disaster review

- **Invented availability:** a UI fallback could accidentally make a Doctor bookable. Mitigation: empty intervals plus explicit `SETUP_REQUIRED`; booking APIs fail with the typed setup error.
- **Dashboard data loss:** one missing config row could reject the whole summary. Mitigation: contain only the known setup condition per Doctor; rethrow every other error.
- **Privilege escalation:** a workspace choice could be mistaken for authorization. Mitigation: workspace filtering is presentation-only; all routes and APIs retain existing permission guards.
- **Stale cross-user workspace:** browser state could leak the prior user's choice. Mitigation: key by authenticated user ID and validate against current roles on every session change.
- **Chooser bypass:** a direct role URL or invalid/stale stored role could silently select `available[0]`. Mitigation: multi-role resolution returns no active workspace until an explicit valid choice exists, and protected routes gate before rendering role-specific UI.
- **Document policy widening:** Frontend categories could drift from Backend checks. Mitigation: Backend policy is authoritative and the upload command revalidates it; Doctor relationship and branch access remain fail closed.
- **Malware bypass:** availability messaging could encourage unsafe uploads. Mitigation: `uploadEnabled` remains false without configured scanning and the service still returns `DOCUMENT_UPLOAD_NOT_CONFIGURED` before persistence.
- **Identity collision:** onboarding changes could reintroduce case-insensitive duplicate usernames. Mitigation: preserve Migration 90, shared normalization, forced first-login password change, session revocation and existing audit tests; no new identity schema is added.
