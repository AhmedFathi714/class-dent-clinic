# Secure Public Authenticated Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add explicit restricted/public-authenticated network modes while preserving trusted real-IP attribution and all existing authentication and authorization.

**Architecture:** A shared network-access configuration module validates the mode and canonicalizes IPs. The existing clinic middleware enforces the allowlist only in restricted mode, while Express trusts exactly one loopback reverse-proxy hop and Nginx overwrites forwarded identity.

**Tech Stack:** Node.js 22, Express 5, TypeScript, Vitest/Supertest, Nginx deployment templates.

**Spec:** `docs/superpowers/specs/2026-11-21-public-authenticated-access-design.md`

## Global Constraints

- Start from `565df54f9b98f465ed62a064b81b0f42e12355d2` on `codex/public-authenticated-access`.
- No migrations, persistent database access, real identities, VPS changes, commit, push, merge, or deployment.
- Default missing mode to `RESTRICTED`; accept only `RESTRICTED` or `PUBLIC_AUTHENTICATED`.
- Backend and PostgreSQL remain loopback-only; authentication/RBAC remain authoritative.
- Use tests first and synthetic data only.

## Review Focus

- Missing/invalid mode must never make production public.
- IPv4-mapped and equivalent IPv6 allowlist entries must compare canonically.
- Multi-value spoofed XFF must not change the closest real client selected behind the single proxy.
- PUBLIC_AUTHENTICATED must not expose protected APIs or internal metrics.
- Rollback must need only a mode change, not reconstruction of the old allowlist.

---

### Task 1: Validated network mode and restricted gate

**Files:**
- Create: `backend/src/shared/config/network-access.ts`
- Modify: `backend/src/shared/config/production-safety.ts`
- Modify: `backend/src/shared/config/production-safety.test.ts`
- Modify: `backend/src/shared/middleware/clinic-access.middleware.ts`
- Modify: `backend/src/shared/middleware/clinic-access.middleware.test.ts`

**Interfaces:**
- Produces: `resolveNetworkAccessConfig(environment)` and `normalizeIpAddress(value)`.
- Consumes: `CLASS_DENT_ENVIRONMENT`, `CLINIC_ACCESS_ENFORCEMENT`, `CLINIC_NETWORK_ACCESS_MODE`, and `CLINIC_ACCESS_ALLOWED_IPS`.

- [ ] Write failing tests for public mode, restricted default, invalid mode, and IPv4/IPv6 normalization.
- [ ] Run focused tests and confirm failures are caused by the missing mode behavior.
- [ ] Implement the minimal validated configuration and middleware branch.
- [ ] Rerun focused tests to green.

### Task 2: Trusted proxy, real-IP rate limits and audit

**Files:**
- Create: `backend/src/shared/config/trusted-proxy.ts`
- Create: `backend/src/shared/config/trusted-proxy.test.ts`
- Modify: `backend/src/app.ts`
- Modify: `backend/src/modules/auth/auth.test.ts`

**Interfaces:**
- Produces: `configureTrustedProxy(app, environment)` trusting loopback hop zero only.
- Consumes: existing `req.ip` in auth rate-limit keys and session client attribution.

- [ ] Write failing tests for two distinct clients, spoofed XFF chains, IPv6, rate-limit keys, and stored session IP.
- [ ] Run focused tests and confirm the trust configuration is missing.
- [ ] Implement and wire the loopback single-hop trust function.
- [ ] Rerun focused auth/proxy tests to green.

### Task 3: Deployment template and rollback preparation

**Files:**
- Modify: `deployment/hostinger/backend.env.example`
- Modify: `deployment/hostinger/class-dent.nginx.conf`
- Modify: `deployment/hostinger/README.md`
- Modify: `backend/scripts/deployment-templates.test.js`
- Create: `docs/runbooks/public-authenticated-access.md`

**Interfaces:**
- Produces: safe default `RESTRICTED`, demo activation/rollback steps, public internal-route denial, and retained XFF replacement.

- [ ] Write failing deployment-template tests for explicit mode, internal-route protection, and rollback documentation.
- [ ] Run the template tests to RED.
- [ ] Update templates and runbook without touching a server.
- [ ] Rerun template tests to green and record whether runtime `nginx -t` is available.

### Task 4: Security regressions and frozen QA handoff

**Files:**
- Create: external frozen manifest and handoff under `.codex/release-handoffs/` so evidence is not part of its own candidate fingerprint.

**Interfaces:**
- Consumes: the completed Tasks 1–3 candidate.
- Produces: exact changed-path manifest, fingerprint, counts, verification evidence, and deployment prerequisites.

- [ ] Run focused config, middleware, auth/onboarding and security tests.
- [ ] Run affected browser login/session tests, typechecks, builds, lint and production artifact checks.
- [ ] Run targeted branch/role/Doctor privacy regressions justified by the diff.
- [ ] Review full diff, run whitespace/secret scans, freeze the candidate and handoff.
- [ ] Obtain a fresh whole-branch review; fix only verified Critical/Important findings through RED→GREEN.

## Execution ruling

The generic executing-plans workflow normally commits each task. This request explicitly forbids commits before independent QA, so all tasks remain uncommitted in one frozen candidate.
