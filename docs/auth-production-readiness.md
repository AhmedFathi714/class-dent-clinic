# Class Dent Auth — Production Simulation

Use fake clinic data only. Never copy production patient or employee data into this environment.

## Environment

- Build the frontend with `npm run build` and serve the generated output.
- Run the backend with `NODE_ENV=production`, unique 32+ character access/refresh secrets, TLS at the reverse proxy, and `TRUST_PROXY=true` only behind that trusted proxy.
- Point SMTP settings at Mailpit, MailHog, Mailtrap, or another dedicated sandbox inbox.
- Use a dedicated staging PostgreSQL database and run all migrations and the development seed there only.
- Confirm the refresh cookie is `HttpOnly`, `Secure` in production, `SameSite=Lax`, and scoped to `/api/auth`.

## Fake accounts

| State / role | Username | Expected result |
| --- | --- | --- |
| OWNER | `owner` | Full auth administration access |
| RECEPTION | `reception` | Reception navigation only; admin API returns 403 |
| DOCTOR | `doctor` | Doctor permissions only |
| CALL_CENTER | `callcenter` | Call-center permissions only |
| CONFIRMATION_AGENT | provisioned through User Management | Appointment confirmation and patient-requested cancellation only |
| INVITED | `invited` | Login denied until invitation acceptance |
| DISABLED | `disabled` | Login denied and existing sessions revoked |
| LOCKED | `locked` | Login denied until reset/reactivation |

Passwords come from staging environment variables; do not publish them in test evidence.

## Manual release checklist

1. Log in with each active role and compare visible navigation with `/api/auth/me` permissions.
2. Confirm unauthenticated protected API calls return 401, insufficient permission returns 403, and Owner succeeds.
3. Create an employee, inspect the sandbox email, accept the invitation once, and confirm reuse/expiry fails.
4. Request reset for known and unknown emails and compare status, body, timing, and logs for account enumeration.
5. Complete reset, confirm the token cannot be reused, and verify every prior browser/device session is rejected.
6. Open two browser profiles, rotate refresh credentials, and confirm an old refresh credential is rejected.
7. Cancel logout in SweetAlert and confirm no API request occurs; confirm logout and verify both access and refresh fail.
8. From User Management, open an employee's active sessions and terminate one device; verify that session is rejected while another session remains active.
9. Verify two independent Owner accounts receive the same `OWNER` permissions and keep separate sessions/audit identities. Attempt to disable or remove the role from the last active Owner; both operations must return 409 and preserve access. There is no separate `ADMIN` role.
10. Change roles and branches, confirm the UI updates, the backend enforces the new access, and audit rows are created.
11. Edit an employee form and navigate through the sidebar; cancel and confirm the unsaved-changes warning paths.
12. Exceed rate limits for login, forgot/reset, refresh, and change password; verify 429 and `Retry-After`.
13. Inspect frontend responses, backend logs, reverse-proxy logs, and `security_audit_events`: no password, hash, token, cookie, or authorization header may appear.
14. Stop SMTP temporarily. Confirm password/invitation delivery errors are safe and forgot-password still does not reveal account existence.
15. Verify security errors have stable codes and no stack trace or internal provider details in production responses.

## Release evidence

Capture migration version, build commit, test output, rate-limit results, cookie attributes, representative audit rows with fake IDs, and sandbox email delivery timestamps. Do not capture credentials or token-bearing links.
