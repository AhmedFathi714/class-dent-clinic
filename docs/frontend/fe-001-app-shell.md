# FE-001 — Class Dent Application Shell

> **Superseded implementation brief.** تفاصيل mock authentication وpermission bundles هنا تاريخية؛ النظام الحالي يستخدم Backend Auth/RBAC. المرجع الحالي: [Engineering Guidelines](../engineering-guidelines.md) و[Reception contract](../product/reception.md). لا تستخدم هذا الملف لتحديد Business Rules جديدة.

## Status

Frontend complete with mock authentication context. Backend authentication and integration are intentionally deferred.

## Feature brief

### Goal

Provide the reusable Arabic-first application shell used by every Class Dent internal module. The shell must expose only the navigation and routes allowed by the current user's permissions.

### Roles

- `OWNER`
- `RECEPTION`
- `CALL_CENTER`
- `DOCTOR`

### Business rules

1. Access is permission-based. UI code must not rely on role names to authorize an action.
2. Roles are bundles of permissions. The backend will become the source of truth after integration.
3. The sidebar renders only modules for which the current user has at least one required permission.
4. Direct navigation to a protected route without a matching permission renders the 403 flow.
5. `OWNER` currently receives all permissions in the frontend mock.
6. The mocked user is supplied internally and is not exposed as a role switcher in the production-facing UI.
7. No patient, finance, call-center, clinical, inventory, or reporting business logic belongs to FE-001.

## Data contract

The shell needs this data before it can render:

```ts
type UserRole = 'OWNER' | 'RECEPTION' | 'CALL_CENTER' | 'DOCTOR'

interface CurrentUser {
  id: string
  name: string
  initials: string
  role: UserRole
  permissions: Permission[]
  branch: {
    id: string
    name: string
  }
}
```

### Future authentication response

The backend login/session endpoint should return a shape compatible with `CurrentUser`:

```json
{
  "user": {
    "id": "uuid",
    "name": "سارة محمد",
    "role": "RECEPTION",
    "permissions": [
      "patients.view",
      "appointments.view",
      "appointments.check_in",
      "finance.payment.create",
      "finance.expense.create",
      "finance.today.view"
    ],
    "branch": {
      "id": "uuid",
      "name": "فرع الشيخ زايد"
    }
  }
}
```

The frontend derives `initials` when the API does not provide it.

## Permission bundles used by the mock

### Reception

- `patients.view`
- `appointments.view`
- `appointments.check_in`
- `finance.payment.create`
- `finance.expense.create`
- `finance.today.view`

### Call center

- `patients.search`
- `patients.create`
- `appointments.create`
- `appointments.reschedule`
- `followups.manage`

### Doctor

- `patients.view_clinical`
- `clinical.visit.view`
- `clinical.visit.create`
- `treatment_plan.manage`
- `followup.request`

### Owner

- All registered permissions.

## Frontend implementation

- `src/app/router` — route declarations, route container, neutral workspace and module placeholders.
- `src/app/providers` — shared providers and mocked authentication state.
- `src/app/layout` — responsive shell, sidebar, topbar, and permission-aware navigation config.
- `src/features/auth` — mock users, role permission bundles, route guard, and 403 page.
- `src/shared` — reusable design-system components, helpers, and shared types.

Future feature directories are created only when their slice starts; empty placeholder modules are intentionally avoided.

## Acceptance checks

- [x] React + TypeScript + Vite foundation.
- [x] Arabic RTL and Class Dent brand tokens/fonts.
- [x] Responsive sidebar, topbar, and main content container.
- [x] Permission-aware sidebar using mocked current-user data.
- [x] Protected routes and branded 403 page.
- [x] Mock users and permission bundles for all four roles.
- [x] Reusable UI components.
- [x] No real API calls or authentication.
- [x] No finance, patient, appointment, or backend implementation.

## Integration exit criteria

FE-001 becomes fully done after the backend provides users, roles, permissions, login/session handling, authentication middleware, and permission middleware, then the mock provider is replaced by the real session response. Until then, only the frontend portion is complete.
