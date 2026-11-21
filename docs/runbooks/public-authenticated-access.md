# Public Authenticated Access Runbook

This runbook changes only the network access gate for a reviewed Class Dent release. It does not weaken authentication, role or branch authorization, document privacy, audit, or rate limiting. There is no database migration and no business-data change in this procedure.

## Preconditions

- Use the exact independently approved source manifest and release artifact.
- Run behind the reviewed direct Nginx reverse proxy. Node and PostgreSQL remain loopback-only.
- Keep `TRUST_PROXY=true`. Nginx must overwrite `X-Forwarded-For` with `$remote_addr`; it must never append caller-supplied values.
- Keep `CLINIC_ACCESS_ALLOWED_IPS` populated with the clinic or VPN public IP even while public access is active. It is the prepared rollback allowlist.
- Confirm HTTPS, secure cookies, the strong internal metrics token, current encrypted backup, and an operator with console access.
- Validate the candidate with the focused security suite. Do not make this mode change as part of an unrelated deployment.

## Activate after independent approval

1. Capture the current protected environment-file checksum and record the active release SHA. Do not print secrets.
2. Change exactly `CLINIC_NETWORK_ACCESS_MODE=RESTRICTED` to `CLINIC_NETWORK_ACCESS_MODE=PUBLIC_AUTHENTICATED` in `/etc/class-dent/backend.env`.
3. Run `nginx -t` and the systemd unit verification before restarting the backend. A mode change does not require an Nginx reload when its reviewed configuration is already active.
4. Restart only the backend service and verify that startup identifies `PUBLIC_AUTHENTICATED` without exposing the allowlist or secrets.
5. From a synthetic non-allowlisted client, verify:
   - HTTPS health is reachable.
   - an unauthenticated protected API request returns 401;
   - valid login is rate-limited by the closest real client IP;
   - an authenticated synthetic user sees only their permitted roles, branches, patients, documents, and financial capabilities;
   - `/api/internal/` is not publicly reachable.
6. From the clinic connection, repeat login, first-password-change where applicable, logout/session revocation, and one role/branch isolation smoke.
7. Monitor bounded technical security events and authentication-rate-limit events. Never record passwords, tokens, patient data, financial payloads, or the protected environment contents.

Stop and roll back immediately if client IP attribution is wrong, an anonymous business endpoint responds successfully, a cross-branch response appears, or operator-only routes are exposed.

## One-variable rollback

1. Set `CLINIC_NETWORK_ACCESS_MODE=RESTRICTED` in the protected environment file. Do not remove or edit the prepared `CLINIC_ACCESS_ALLOWED_IPS` during the incident.
2. Restart only the backend service.
3. Verify a non-allowlisted client receives 403 before authentication, while the allowlisted clinic or VPN can still authenticate normally.
4. Preserve logs and the release artifact for investigation. Rollback does not delete or rewrite clinical, financial, authentication, or audit history.

Invalid mode values fail startup. A missing mode is treated as `RESTRICTED`, so older deployments do not silently become public.
