# V1 Shared Dialog Stabilization — Design

## Scope

Stabilize the existing Class Dent modal workflows without changing their business rules or API contracts. The release brief is the approved product design; this slice only fixes the shared presentation and interaction boundary used by Patient registration, Appointment booking, Documents, Reception Finance, Suppliers, and Inventory.

## Current problem

The frontend has no shared Dialog primitive. Feature pages duplicate fixed overlays and panels with different `z-index`, viewport, scrolling, close, and accessibility behavior. The Sidebar uses `z-50`, while some dialogs use `z-40` or `z-50`, so a dialog can render below navigation. Long dialogs scroll the complete panel, which can hide actions. Most copies do not trap focus, restore focus, lock body scrolling, or close consistently with Escape.

## Chosen design

Add one portal-backed Dialog primitive in `shared/components/ui` and migrate the release-critical copies to it.

- Render into `document.body` at a layer above application chrome.
- Keep one bounded panel inside the dynamic viewport using `100dvh` and safe-area-aware spacing.
- Make only the body scroll; header and footer remain visible.
- Lock background scrolling while one or more dialogs are open.
- Trap keyboard focus, close the topmost dialog with Escape, and restore focus on close.
- Close on backdrop only when the actual backdrop is pressed.
- Expose compact size variants instead of feature-specific widths.
- Keep current RTL tokens, typography, form controls, validation, mutation, and authorization behavior.

## Spatial thesis

The primary task path is title/context → form content → validation → actions. Header and actions stay stable; only the potentially long form content scrolls. Mobile uses a near-full-screen surface with safe-area padding and stacked actions. Tablet and desktop use centered bounded panels, with the same DOM and focus order.

## Out of scope

- Finance state-machine or calculation changes.
- Prompt 09.1 report aggregation.
- Document storage or malware-scanning architecture.
- New roles, permissions, routes, dependencies, or migrations.
- Visual redesign outside the affected dialogs.

## Disaster review

- A portal below the Sidebar would preserve the reported overlap; the dialog layer must be higher than all app chrome.
- Per-instance body unlock can re-enable background scrolling while a nested dialog remains open; use a reference-counted lock.
- Escape handlers on every mounted dialog can close multiple layers; only the topmost dialog may respond.
- Replacing feature forms wholesale could break idempotency, financial recovery, validation, or unsaved-change protection; migrate only the outer shell.
- Backdrop events bubbling from form controls can discard data; close only when `event.target === event.currentTarget` and keep existing guarded close callbacks.
- Fixed heights can hide mobile actions behind browser chrome/keyboard; use dynamic viewport units and scrollable body.
- A focus trap that ignores disabled/hidden controls can strand keyboard users; query only usable controls and fall back to the panel.

## Acceptance

- Patient, Booking, Document upload/print, Reception Finance, Supplier, and Inventory dialogs use the shared primitive.
- Dialogs are above Sidebar, bounded, and horizontally contained at 390/768/1366/1920. Patient, Booking, and Document workflows use the fixed footer slot; existing Finance, Supplier, and Inventory form-local actions remain reachable inside the scrollable body until a separate form-structure slice extracts them.
- Tab stays within the topmost dialog; Escape closes only that dialog; focus returns to the opener.
- Existing mutations, permissions, idempotency keys, and API payloads are unchanged.
- Frontend unit/build/lint, focused Playwright, Impeccable detector, and `git diff --check` pass.
