import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";

export class KnexNotificationRepository {
  constructor(private readonly connection: Knex = db) {}

  listAnnouncements(clinicId: string, userId: string, roles: string[], branchIds: string[]) {
    return this.connection("management_announcements as announcement")
      .select("announcement.*", "announcement_reads.read_at")
      .leftJoin("announcement_reads", function joinRead() { this.on("announcement_reads.announcement_id", "=", "announcement.id").andOnVal("announcement_reads.user_id", "=", userId); })
      .where("announcement.clinic_id", clinicId)
      .andWhere((builder) => builder
        .whereExists(this.connection("announcement_recipients as recipient").select(1).whereRaw("recipient.announcement_id = announcement.id").andWhere("recipient.clinic_id", clinicId).andWhere("recipient.user_id", userId))
        .orWhere((legacy) => legacy
          .whereNotExists(this.connection("announcement_recipients as any_recipient").select(1).whereRaw("any_recipient.announcement_id = announcement.id"))
          .andWhere((target) => target.where("announcement.target_type", "ALL")
            .orWhere((nested) => nested.where("announcement.target_type", "USER").where("announcement.target_user_id", userId))
            .orWhere((nested) => nested.where("announcement.target_type", "ROLE").whereIn("announcement.target_role", roles.length ? roles : ["__NONE__"]))
            .orWhere((nested) => nested.where("announcement.target_type", "BRANCH").whereIn("announcement.target_branch_id", branchIds.length ? branchIds : ["00000000-0000-0000-0000-000000000000"])))))
      .orderBy("announcement.created_at", "desc")
      .orderBy("announcement.id", "desc")
      .limit(30);
  }
  createAnnouncement(input: Record<string, unknown>) { return this.connection("management_announcements").insert(input).returning("*").then((rows) => rows[0]); }
  async createAnnouncementForRecipients(input: Record<string, unknown>, recipientUserIds: string[], actorUserId: string, auditMetadata: Record<string, unknown>) {
    return this.connection.transaction(async (trx) => {
      const [row] = await trx("management_announcements").insert(input).returning("*");
      await trx("announcement_recipients").insert(recipientUserIds.map((userId) => ({ clinic_id: input.clinic_id, announcement_id: row.id, user_id: userId }))).onConflict(["announcement_id", "user_id"]).ignore();
      await trx("audit_logs").insert({ clinic_id: input.clinic_id, actor_user_id: actorUserId, action: "ANNOUNCEMENT_SENT", entity_type: "ANNOUNCEMENT", entity_id: row.id, metadata: JSON.stringify(auditMetadata) });
      return row;
    });
  }
  async recipientUserIds(clinicId: string, all: boolean, roles: string[], branchIds: string[], userIds: string[]) {
    const ids = new Set<string>();
    const active = (query: Knex.QueryBuilder, alias = "users") => query.where(`${alias}.clinic_id`, clinicId).andWhere(`${alias}.status`, "ACTIVE");
    const rows = await Promise.all([
      all ? active(this.connection("users").select("users.id")) : Promise.resolve([]),
      roles.length ? active(this.connection("users").distinct("users.id").join("user_roles", "user_roles.user_id", "users.id").join("roles", "roles.id", "user_roles.role_id").whereIn("roles.code", roles)) : Promise.resolve([]),
      branchIds.length ? active(this.connection("users").distinct("users.id").join("user_branches", "user_branches.user_id", "users.id").whereIn("user_branches.branch_id", branchIds)) : Promise.resolve([]),
      userIds.length ? active(this.connection("users").select("users.id").whereIn("users.id", userIds)) : Promise.resolve([]),
    ]);
    for (const row of rows.flat()) ids.add(row.id);
    return [...ids];
  }
  announcement(clinicId: string, id: string) { return this.connection("management_announcements").where({ clinic_id: clinicId, id }).first(); }
  markRead(clinicId: string, announcementId: string, userId: string, readAt: Date) { return this.connection("announcement_reads").insert({ clinic_id: clinicId, announcement_id: announcementId, user_id: userId, read_at: readAt }).onConflict(["announcement_id", "user_id"]).merge({ read_at: readAt }); }
  listSystemReads(clinicId: string, userId: string) { return this.connection("system_notification_reads").select("notification_key", "signature", "read_at").where({ clinic_id: clinicId, user_id: userId }); }
  markSystemRead(clinicId: string, userId: string, notificationKey: string, signature: string, readAt: Date) { return this.connection("system_notification_reads").insert({ clinic_id: clinicId, user_id: userId, notification_key: notificationKey, signature, read_at: readAt }).onConflict(["user_id", "notification_key"]).merge({ clinic_id: clinicId, signature, read_at: readAt }); }
  async markAnnouncementsRead(clinicId: string, userId: string, announcementIds: string[], readAt: Date) { if (!announcementIds.length) return; await this.connection("announcement_reads").insert(announcementIds.map((announcementId) => ({ clinic_id: clinicId, announcement_id: announcementId, user_id: userId, read_at: readAt }))).onConflict(["announcement_id", "user_id"]).merge({ read_at: readAt }); }
  async branchExists(clinicId: string, id: string) { return Boolean(await this.connection("branches").where({ clinic_id: clinicId, id }).first()); }
  async userExists(clinicId: string, id: string) { return Boolean(await this.connection("users").where({ clinic_id: clinicId, id }).first()); }
  async systemCounts(clinicId: string, userId: string, owner: boolean, branchIds: string[], today: string, now: Date, canReception: boolean, canFollowUps: boolean, canCash: boolean, canInventory: boolean, canFinanceReview: boolean) {
    let ready = 0; let pendingFinance = 0;
    if (canReception) { const [row] = await this.connection("appointments").count({ count: "id" }).where({ clinic_id: clinicId, journey_state: "READY_FOR_CHECKOUT" }).whereNull("outcome").whereIn("branch_id", branchIds); ready = Number(row?.count ?? 0); }
    let overdue = 0; let noShowFollowUps = 0; let actionableFollowUps=0;let actionableFollowUpSignature="";let unassignedFollowUps=0;let unassignedFollowUpSignature=""; let cashVariance = 0; let lowStock = 0;
    if (canFollowUps) {
      const employee=await this.connection("employees").select("id").where({clinic_id:clinicId,user_id:userId,employment_status:"ACTIVE"}).first();
      const followUpScope=(query:Knex.QueryBuilder)=>{
        query.where({"follow_up_tasks.clinic_id":clinicId}).whereIn("follow_up_tasks.branch_id",branchIds).whereIn("follow_up_tasks.status",["OPEN","IN_PROGRESS"]);
        if(!owner)query.where("follow_up_tasks.assigned_employee_id",employee?.id??"00000000-0000-0000-0000-000000000000");
        return query;
      };
      const [row] = await followUpScope(this.connection("follow_up_tasks").count({ count: "id" })).andWhere("due_date", "<", today); overdue = Number(row?.count ?? 0);
      const [noShow] = await followUpScope(this.connection("follow_up_tasks").count({ count: "id" })).andWhere("reason_type", "NO_SHOW"); noShowFollowUps = Number(noShow?.count ?? 0);
      if(employee){const actionable=await this.connection("follow_up_tasks as task").select("task.id","task.updated_at").select(this.connection.raw("(SELECT concat(attempt.id, ':', COALESCE(attempt.next_retry_at::text, '')) FROM contact_attempts attempt WHERE attempt.follow_up_task_id = task.id ORDER BY attempt.occurred_at DESC, attempt.id DESC LIMIT 1) AS attempt_identity")).where({"task.clinic_id":clinicId,"task.assigned_employee_id":employee.id}).whereIn("task.branch_id",branchIds).whereIn("task.status",["OPEN","IN_PROGRESS"]).whereRaw("task.due_date - 3 <= ?::date",[today]).whereRaw("COALESCE((SELECT attempt.next_retry_at FROM contact_attempts attempt WHERE attempt.follow_up_task_id = task.id ORDER BY attempt.occurred_at DESC, attempt.id DESC LIMIT 1), ?::timestamptz) <= ?::timestamptz",[now,now]).orderBy("task.id");actionableFollowUps=actionable.length;actionableFollowUpSignature=actionable.map(row=>`${row.id}:${new Date(row.updated_at).toISOString()}:${row.attempt_identity??''}`).join("|");}
      if(owner){const unassigned=await this.connection("follow_up_tasks").select("id","updated_at").where({clinic_id:clinicId}).whereNull("assigned_employee_id").whereIn("branch_id",branchIds).whereIn("status",["OPEN","IN_PROGRESS"]).orderBy("id");unassignedFollowUps=unassigned.length;unassignedFollowUpSignature=unassigned.map(row=>`${row.id}:${new Date(row.updated_at).toISOString()}`).join("|");}
    }
    if (canCash) { const [row] = await this.connection("cash_days").count({ count: "id" }).where({ clinic_id: clinicId, status: "CLOSED" }).whereIn("branch_id", branchIds).whereNot("variance", 0); cashVariance = Number(row?.count ?? 0); }
    if (canInventory) { const [row] = await this.connection("inventory_items").count({ count: "inventory_items.id" }).leftJoin("inventory_balances", function joinBalance() { this.on("inventory_balances.item_id", "=", "inventory_items.id").andOn("inventory_balances.clinic_id", "=", "inventory_items.clinic_id"); }).where({ "inventory_items.clinic_id": clinicId, "inventory_items.status": "ACTIVE" }).whereIn("inventory_balances.branch_id", branchIds).andWhereRaw("inventory_balances.quantity <= inventory_items.minimum_level"); lowStock = Number(row?.count ?? 0); }
    if (canFinanceReview) { const [row] = await this.connection("finance_approval_requests").count({ count: "id" }).where({ clinic_id: clinicId }).whereIn("branch_id", branchIds).whereIn("status", ["PENDING", "READY_TO_EXECUTE"]); pendingFinance = Number(row?.count ?? 0); }
    return { readyForCheckout: ready, overdueFollowUps: overdue, noShowFollowUps, actionableFollowUps,actionableFollowUpSignature,unassignedFollowUps,unassignedFollowUpSignature,cashVariance, lowStock, pendingFinance };
  }
  audit(clinicId: string, actor: string, action: string, id: string, metadata: Record<string, unknown>) { return this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: "ANNOUNCEMENT", entity_id: id, metadata: JSON.stringify(metadata) }); }
}
