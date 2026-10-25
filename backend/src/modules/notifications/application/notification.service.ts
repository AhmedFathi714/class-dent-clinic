import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import { localDateAt } from "../../schedules/domain/clinic-time";
import { KnexNotificationRepository } from "../infrastructure/knex-notification.repository";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TARGETS = ["ALL", "ROLE", "BRANCH", "USER"] as const;
const ROLES = ["OWNER", "RECEPTION", "CALL_CENTER", "CONFIRMATION_AGENT", "DOCTOR"] as const;

export class NotificationService {
  constructor(private readonly repository: KnexNotificationRepository, private readonly now = () => new Date()) {}
  async list(context: AuthContext) {
    this.require(context, "notifications.view");
    const branchIds = context.branches.map((branch) => branch.id);
    const [announcements, counts, readRows] = await Promise.all([
      this.repository.listAnnouncements(context.clinic.id, context.user.id, context.roles, branchIds),
      this.repository.systemCounts(context.clinic.id, context.user.id, context.roles.includes("OWNER"), branchIds, localDateAt(this.now(), "Africa/Cairo"), this.now(), context.permissions.includes("appointments.view") || context.permissions.includes("checkout.complete"), context.permissions.includes("followups.view") || context.permissions.includes("followups.manage"), context.permissions.includes("cash_day.view"), context.permissions.includes("inventory.view"), context.permissions.includes("finance_requests.review")),
      this.repository.listSystemReads(context.clinic.id, context.user.id),
    ]);
    const readByKey = new Map(readRows.map((row) => [row.notification_key, row]));
    const item = (key: string, title: string, body: string, value: number, identity?:string) => { const signature = `${key}:${identity??value}`; const read = readByKey.get(key); return { id: `system:${key}`, type: "SYSTEM_NOTIFICATION", title, body, createdAt: this.now(), readAt: read?.signature === signature ? read.read_at : null, signature }; };
    const system = [
      counts.readyForCheckout ? item("ready-for-checkout", "مرضى جاهزون للحساب", `${counts.readyForCheckout} حالة تحتاج إتمام الخروج`, counts.readyForCheckout) : null,
      counts.overdueFollowUps ? item("followups-overdue", "متابعات متأخرة", `${counts.overdueFollowUps} متابعة تجاوزت موعدها`, counts.overdueFollowUps) : null,
      counts.noShowFollowUps ? item("no-show-followups", "حالات عدم حضور تحتاج متابعة", `${counts.noShowFollowUps} حالة في قائمة الكول سنتر`, counts.noShowFollowUps) : null,
      counts.actionableFollowUps ? item("followups-actionable", "متابعات مطلوبة منك الآن", `${counts.actionableFollowUps} متابعة دخلت نافذة التواصل`, counts.actionableFollowUps, counts.actionableFollowUpSignature) : null,
      counts.unassignedFollowUps ? item("followups-unassigned", "متابعات غير مسندة", `${counts.unassignedFollowUps} متابعة تحتاج تعيين مسؤول`, counts.unassignedFollowUps, counts.unassignedFollowUpSignature) : null,
      counts.lowStock ? item("low-stock", "تنبيه مخزون", `${counts.lowStock} صنف عند أو تحت الحد الأدنى`, counts.lowStock) : null,
      counts.cashVariance ? item("cash-variance", "فروق خزنة تحتاج مراجعة", `${counts.cashVariance} يوم مالي به فرق`, counts.cashVariance) : null,
      counts.pendingFinance ? item("pending-finance", "طلبات مالية تحتاج مراجعة", `${counts.pendingFinance} طلب في انتظار قرار`, counts.pendingFinance) : null,
    ].filter((value): value is NonNullable<typeof value> => value !== null);
    return [...system, ...announcements.map((row) => ({ id: row.id, type: "MANAGEMENT_ANNOUNCEMENT", title: row.title, body: row.body, createdAt: row.created_at, readAt: row.read_at }))]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id.localeCompare(a.id));
  }
  async create(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, "announcements.send"); const title = this.text(input.title, 160); const body = this.text(input.body, 4000);
    if (input.targets && typeof input.targets === "object" && !Array.isArray(input.targets)) {
      const targets = input.targets as Record<string, unknown>;
      const all = targets.all === true;
      const roles = this.stringList(targets.roles, "roles").map((role) => this.oneOf(role, ROLES, "roles"));
      const branchIds = this.stringList(targets.branchIds, "branchIds").map((id) => this.uuid(id, "branchIds"));
      const userIds = this.stringList(targets.userIds, "userIds").map((id) => this.uuid(id, "userIds"));
      if (all && (roles.length || branchIds.length || userIds.length)) throw new AppError("ALL cannot be combined with other targets", 400, "NOTIFICATION_INVALID_INPUT");
      if (!all && !roles.length && !branchIds.length && !userIds.length) throw new AppError("At least one recipient is required", 400, "NOTIFICATION_INVALID_INPUT");
      if ((await Promise.all(branchIds.map((id) => this.repository.branchExists(context.clinic.id, id)))).some((exists) => !exists)) throw this.notFound();
      if ((await Promise.all(userIds.map((id) => this.repository.userExists(context.clinic.id, id)))).some((exists) => !exists)) throw this.notFound();
      const recipients = await this.repository.recipientUserIds(context.clinic.id, all, roles, branchIds, userIds);
      if (!recipients.length) throw new AppError("No active recipients match the selection", 400, "NOTIFICATION_INVALID_INPUT");
      const legacy = all ? { target_type: "ALL", target_role: null, target_branch_id: null, target_user_id: null }
        : roles.length ? { target_type: "ROLE", target_role: roles[0], target_branch_id: null, target_user_id: null }
          : branchIds.length ? { target_type: "BRANCH", target_role: null, target_branch_id: branchIds[0], target_user_id: null }
            : { target_type: "USER", target_role: null, target_branch_id: null, target_user_id: userIds[0] };
      return this.repository.createAnnouncementForRecipients(
        { clinic_id: context.clinic.id, sender_user_id: context.user.id, title, body, ...legacy }, recipients, context.user.id,
        { targetMode: "RECIPIENT_SNAPSHOT", all, roles, branchIds, userIds, recipientCount: recipients.length },
      );
    }
    const targetType = this.oneOf(input.targetType, TARGETS, "targetType");
    let targetRole: string | null = null; let targetBranchId: string | null = null; let targetUserId: string | null = null;
    if (targetType === "ROLE") targetRole = this.oneOf(input.targetIdentifier, ROLES, "targetIdentifier");
    if (targetType === "BRANCH") { targetBranchId = this.uuid(input.targetIdentifier, "targetIdentifier"); if (!(await this.repository.branchExists(context.clinic.id, targetBranchId))) throw this.notFound(); }
    if (targetType === "USER") { targetUserId = this.uuid(input.targetIdentifier, "targetIdentifier"); if (!(await this.repository.userExists(context.clinic.id, targetUserId))) throw this.notFound(); }
    const row = await this.repository.createAnnouncement({ clinic_id: context.clinic.id, sender_user_id: context.user.id, title, body, target_type: targetType, target_role: targetRole, target_branch_id: targetBranchId, target_user_id: targetUserId });
    await this.repository.audit(context.clinic.id, context.user.id, "ANNOUNCEMENT_SENT", row.id, { targetType, targetRole, targetBranchId, targetUserId }); return row;
  }
  async markRead(context: AuthContext, id: string, signature?: unknown) { this.require(context, "notifications.view"); if (id.startsWith("system:")) { if (typeof signature !== "string" || signature.length > 160 || !signature.startsWith(`${id.slice(7)}:`)) throw new AppError("Invalid notification signature", 400, "NOTIFICATION_INVALID_INPUT"); const visible = await this.list(context); const current = visible.find((row: any) => row.id === id && row.signature === signature); if (!current) throw this.notFound(); await this.repository.markSystemRead(context.clinic.id, context.user.id, id.slice(7), signature, this.now()); return { read: true }; } const announcement = await this.repository.announcement(context.clinic.id, this.uuid(id, "id")); if (!announcement) throw this.notFound(); const visible = await this.repository.listAnnouncements(context.clinic.id, context.user.id, context.roles, context.branches.map((branch) => branch.id)); if (!visible.some((row) => row.id === id)) throw this.notFound(); await this.repository.markRead(context.clinic.id, id, context.user.id, this.now()); return { read: true }; }
  async markAllRead(context: AuthContext) { this.require(context, "notifications.view"); const visible = await this.list(context) as any[]; const now = this.now(); await Promise.all([this.repository.markAnnouncementsRead(context.clinic.id, context.user.id, visible.filter((row) => row.type === "MANAGEMENT_ANNOUNCEMENT").map((row) => row.id), now), ...visible.filter((row) => row.type === "SYSTEM_NOTIFICATION").map((row) => this.repository.markSystemRead(context.clinic.id, context.user.id, row.id.slice(7), row.signature, now))]); return { read: true }; }
  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN"); }
  private text(value: unknown, max: number) { if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new AppError("Invalid text", 400, "NOTIFICATION_INVALID_INPUT"); return value.trim(); }
  private uuid(value: unknown, field: string) { if (typeof value !== "string" || !UUID.test(value)) throw new AppError(`Invalid ${field}`, 400, "NOTIFICATION_INVALID_INPUT"); return value; }
  private stringList(value: unknown, field: string) { if (value === undefined) return []; if (!Array.isArray(value) || value.length > 100 || value.some((item) => typeof item !== "string")) throw new AppError(`Invalid ${field}`, 400, "NOTIFICATION_INVALID_INPUT"); return [...new Set(value as string[])]; }
  private oneOf<T extends string>(value: unknown, options: readonly T[], field: string): T { if (typeof value !== "string" || !options.includes(value as T)) throw new AppError(`Invalid ${field}`, 400, "NOTIFICATION_INVALID_INPUT"); return value as T; }
  private notFound() { return new AppError("Notification was not found", 404, "NOTIFICATION_NOT_FOUND"); }
}
