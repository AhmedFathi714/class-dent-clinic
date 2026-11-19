import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { NotificationService } from "./application/notification.service";
import { KnexNotificationRepository } from "./infrastructure/knex-notification.repository";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();
describe.skipIf(!enabled)("Notifications and announcements PostgreSQL integration", () => {
  let clinicId = ""; let branchId = ""; let ownerId = ""; let callCenterId = ""; let receptionId = ""; const announcementIds: string[] = []; const inventoryIds: string[] = [];
  const service = new NotificationService(new KnexNotificationRepository(db), () => new Date("2026-10-12T10:00:00.000Z"));
  const context = (userId: string, roles: AuthContext["roles"], permissions: string[]): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: userId, username: "notification.fixture", email: "notification.fixture@example.invalid", name: "Fixture", initials: "F", status: "ACTIVE" }, clinic: { id: clinicId, name: "Class Dent" }, branches: [{ id: branchId, name: "الشيخ زايد" }], roles, permissions });
  beforeAll(async () => { const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first(); clinicId = clinic.id; branchId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id; ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id; callCenterId = (await db("users").where({ clinic_id: clinicId, username: "callcenter" }).first()).id; receptionId = (await db("users").where({ clinic_id: clinicId, username: "reception" }).first()).id; });
  afterAll(async () => { await db("system_notification_reads").whereIn("user_id", [ownerId, callCenterId, receptionId]).delete(); if (inventoryIds.length) { await db("inventory_balances").whereIn("item_id", inventoryIds).delete(); await db("inventory_items").whereIn("id", inventoryIds).delete(); } if (announcementIds.length) { await db("announcement_reads").whereIn("announcement_id", announcementIds).delete(); await db("announcement_recipients").whereIn("announcement_id", announcementIds).delete(); await db("audit_logs").whereIn("entity_id", announcementIds).delete(); await db("management_announcements").whereIn("id", announcementIds).delete(); } await db.destroy(); });
  it("targets a role without leaking to other roles and tracks reads", async () => {
    const announcement: any = await service.create(context(ownerId, ["OWNER"], ["announcements.send"]), { title: "Call Center only", body: "Operational fixture", targetType: "ROLE", targetIdentifier: "CALL_CENTER" }); announcementIds.push(announcement.id);
    const announcementId=announcement.id;
    const callCenter = await service.list(context(callCenterId, ["CALL_CENTER"], ["notifications.view", "followups.view"])); expect(callCenter.some((item: any) => item.id === announcementId)).toBe(true);
    expect(callCenter).toEqual([...callCenter].sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id.localeCompare(a.id)));
    const reception = await service.list(context(receptionId, ["RECEPTION"], ["notifications.view"])); expect(reception.some((item: any) => item.id === announcementId)).toBe(false);
    await service.markRead(context(callCenterId, ["CALL_CENTER"], ["notifications.view"]), announcementId);
    const read = await service.list(context(callCenterId, ["CALL_CENTER"], ["notifications.view"])); expect(read.find((item: any) => item.id === announcementId)?.readAt).toBeTruthy();
    await expect(service.create(context(receptionId, ["RECEPTION"], ["notifications.view"]), { title: "Denied", body: "Denied", targetType: "ALL" })).rejects.toMatchObject({ statusCode: 403 });
  });
  it("snapshots combined role, branch and individual recipients without duplicate delivery", async () => {
    const announcement: any = await service.create(context(ownerId, ["OWNER"], ["announcements.send"]), { title: "Combined targets", body: "Synthetic deduplication fixture", targets: { all: false, roles: ["CALL_CENTER"], branchIds: [branchId], userIds: [callCenterId] } });
    announcementIds.push(announcement.id);
    const activeBranchUsers = await db("users as user").distinct("user.id").join("user_branches as access", "access.user_id", "user.id").where({ "user.clinic_id": clinicId, "user.status": "ACTIVE", "access.branch_id": branchId });
    const recipients = await db("announcement_recipients").where({ announcement_id: announcement.id });
    expect(recipients).toHaveLength(activeBranchUsers.length);
    expect(new Set(recipients.map((row) => row.user_id)).size).toBe(recipients.length);
    const callCenterFeed = await service.list(context(callCenterId, ["CALL_CENTER"], ["notifications.view"]));
    expect(callCenterFeed.filter((item: any) => item.id === announcement.id)).toHaveLength(1);
    const audit = await db("audit_logs").where({ entity_id: announcement.id, action: "ANNOUNCEMENT_SENT" }).first();
    expect(audit?.metadata).toMatchObject({ targetMode: "RECIPIENT_SNAPSHOT", recipientCount: activeBranchUsers.length });
  });
  it("persists system notification reads per user and makes changed counts unread again", async () => {
    const [first] = await db("inventory_items").insert({ clinic_id: clinicId, name: `Notification fixture ${Date.now()}`, unit: "piece", minimum_level: 2 }).returning("id"); inventoryIds.push(first.id);
    await db("inventory_balances").insert({ clinic_id: clinicId, branch_id: branchId, item_id: first.id, quantity: 1 });
    const owner = context(ownerId, ["OWNER"], ["notifications.view", "inventory.view"]);
    const initial = await service.list(owner) as any[]; const low = initial.find((row) => row.id === "system:low-stock"); expect(low?.readAt).toBeNull();
    await service.markRead(owner, low.id, low.signature);
    expect((await service.list(owner) as any[]).find((row) => row.id === low.id)?.readAt).toBeTruthy();
    const [second] = await db("inventory_items").insert({ clinic_id: clinicId, name: `Notification fixture ${Date.now()} second`, unit: "piece", minimum_level: 1 }).returning("id"); inventoryIds.push(second.id);
    await db("inventory_balances").insert({ clinic_id: clinicId, branch_id: branchId, item_id: second.id, quantity: 0 });
    expect((await service.list(owner) as any[]).find((row) => row.id === low.id)?.readAt).toBeNull();
    await service.markAllRead(owner); expect((await service.list(owner) as any[]).every((row) => row.readAt)).toBe(true);
  });
});
