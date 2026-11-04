import { AppError } from "../../../shared/errors/appError";

const FINANCE_VIEWER = "FINANCE_VIEWER";

export function assertAllowedRoleCombination(
  roleCodes: readonly string[],
  statusCode = 409,
): void {
  const unique = new Set(roleCodes);
  if (unique.has(FINANCE_VIEWER) && unique.size !== 1) {
    throw new AppError(
      "The Finance Viewer role cannot be combined with another role",
      statusCode,
      "AUTH_FINANCE_VIEWER_ROLE_EXCLUSIVE",
    );
  }
}

export function assertAllowedAuthorizationScope(
  roleCodes: readonly string[],
  permissionCodes: readonly string[],
  statusCode = 403,
): void {
  assertAllowedRoleCombination(roleCodes, statusCode);
  const uniquePermissions = new Set(permissionCodes);
  const isFinanceViewer = roleCodes.includes(FINANCE_VIEWER);
  const hasFinanceViewerPermission = uniquePermissions.has("finance.viewer.read");
  if (!isFinanceViewer) {
    if (hasFinanceViewerPermission) {
      throw new AppError(
        "The Finance Viewer permission is reserved for the Finance Viewer role",
        statusCode,
        "AUTH_FINANCE_VIEWER_PERMISSION_SCOPE_INVALID",
      );
    }
    return;
  }
  if (uniquePermissions.size !== 1 || !uniquePermissions.has("finance.viewer.read")) {
    throw new AppError(
      "The Finance Viewer authorization scope is invalid",
      statusCode,
      "AUTH_FINANCE_VIEWER_PERMISSION_SCOPE_INVALID",
    );
  }
}
