# V1 Shared Dialog Stabilization — Implementation Plan

**Goal:** Remove the shared root causes of cropped, overlapping, and keyboard-inaccessible release-critical modal workflows.

**Architecture:** Add one portal-backed shared Dialog boundary. Preserve each feature's current form and use-case logic; replace only duplicated overlay, panel, header/body/footer, and focus/scroll behavior.

## Task 1 — RED: modal release behavior

**Files:**
- `frontend/e2e/reception-workspace.spec.ts`

Add focused browser assertions that the Patient and Booking dialogs are above application navigation, remain inside 390/768/1366/1920 viewports, have one scrollable body with visible actions, trap focus, close with Escape, and restore focus. Run the focused test and record the expected failure against the duplicated shells.

## Task 2 — GREEN: shared Dialog primitive

**Files:**
- `frontend/src/shared/components/ui/Dialog.tsx`
- `frontend/src/styles/index.css`

Implement the smallest portal, topmost-dialog stack, reference-counted body lock, focus trap/restore, Escape, backdrop, size, and fixed header/body/footer behavior. Do not add a dependency.

## Task 3 — Migrate critical workflows

**Files:**
- `frontend/src/features/patients/components/PatientFormDialog.tsx`
- `frontend/src/features/journey/components/AppointmentDialog.tsx`
- `frontend/src/features/patients/components/PatientDocumentsPanel.tsx`
- `frontend/src/features/reception/pages/ReceptionAccountsPage.tsx`
- `frontend/src/features/suppliers/pages/SuppliersPage.tsx`
- `frontend/src/features/inventory/pages/InventoryPage.tsx`

Replace only outer shells. Preserve form state, close guards, mutations, payloads, permission checks, and idempotency behavior. Keep nested dialogs safe.

## Task 4 — Verify and review

Run focused Playwright at all required viewports, Frontend unit tests, TypeScript/build, lint, Impeccable detector on changed UI files, and `git diff --check`. Inspect the full diff and request an independent code review. Do not stage, commit, push, run migrations, touch persistent databases, or modify QA evidence.
