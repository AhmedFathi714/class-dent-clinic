import type { Permission, UserRole } from '../../../shared/types/auth'

export const ROLE_LABELS: Record<UserRole, string> = {
  OWNER: 'المالك / الإدارة',
  RECEPTION: 'الاستقبال',
  CALL_CENTER: 'خدمة العملاء',
  CONFIRMATION_AGENT: 'مسؤول تأكيد المواعيد',
  DOCTOR: 'طبيب',
  FINANCE_VIEWER: 'مراجع مالي',
}

export function hasPermission(
  userPermissions: readonly Permission[],
  requiredPermission?: Permission,
): boolean {
  return requiredPermission ? userPermissions.includes(requiredPermission) : true
}

export function hasAnyPermission(
  userPermissions: readonly Permission[],
  requiredPermissions?: readonly Permission[],
): boolean {
  if (!requiredPermissions || requiredPermissions.length === 0) return true
  return requiredPermissions.some((permission) => userPermissions.includes(permission))
}
