import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../shared/database/knex";
import type { AuthContext } from "../auth/auth.types";
import { InventoryService } from "./application/inventory.service";
import { KnexInventoryRepository } from "./infrastructure/knex-inventory.repository";

const enabled = process.env.RUN_DB_INTEGRATION === "true";
const { assertSafeTestDatabase } = require("../../../scripts/test-database-guard") as { assertSafeTestDatabase: () => string };
if (enabled) assertSafeTestDatabase();
describe.skipIf(!enabled)("Deferred Inventory PostgreSQL contract", () => {
  let clinicId = ""; let branchId = ""; let ownerId = ""; let itemId = "";
  // Deferred inventory mechanics remain covered without enabling their V1
  // API or the default service boundary.
  const service = new InventoryService(new KnexInventoryRepository(db), () => undefined);
  const context = (): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: ownerId, username: "owner", email: "owner@example.invalid", name: "Owner", initials: "O", status: "ACTIVE" }, clinic: { id: clinicId, name: "Class Dent" }, branches: [{ id: branchId, name: "الشيخ زايد" }], roles: ["OWNER"], permissions: ["inventory.view", "inventory.manage", "inventory.receive", "inventory.adjust", "inventory.count"] });
  beforeAll(async () => { const clinic = await db("clinics").where({ code: "CLASS_DENT" }).first(); clinicId = clinic.id; branchId = (await db("branches").where({ clinic_id: clinicId, code: "MAIN" }).first()).id; ownerId = (await db("users").where({ clinic_id: clinicId, username: "owner" }).first()).id; });
  afterAll(async () => { if (itemId) { const ids = (await db("stock_movements").where({ item_id: itemId }).select("id")).map((row) => row.id); await db("inventory_counts").where({ item_id: itemId }).delete(); await db("audit_logs").whereIn("entity_id", [itemId, ...ids]).delete(); await db("stock_movements").where({ item_id: itemId }).delete(); await db("inventory_balances").where({ item_id: itemId }).delete(); await db("inventory_items").where({ id: itemId }).delete(); } await db.destroy(); });
  it("records receiving, usage, idempotent counts and never mixes financial categories with stock", async () => {
    const item: any = await service.createItem(context(), { name: `قفازات ${randomUUID()}`, sku: `G-${randomUUID()}`, unit: "علبة", minimumLevel: "10" }); itemId = item.id;
    const receiptKey = randomUUID(); const receipt: any = await service.recordMovement(context(), { branchId, itemId, type: "PURCHASE_RECEIPT", quantity: "20", reason: "استلام فعلي", idempotencyKey: receiptKey }); expect(receipt.balanceQuantity).toBe("20.000");
    const retry: any = await service.recordMovement(context(), { branchId, itemId, type: "PURCHASE_RECEIPT", quantity: "20", reason: "استلام فعلي", idempotencyKey: receiptKey }); expect(retry.id).toBe(receipt.id); expect(await db("stock_movements").where({ item_id: itemId }).count<{ count: string }>("* as count").first()).toMatchObject({ count: "1" });
    await service.recordMovement(context(), { branchId, itemId, type: "USAGE", quantity: "12", reason: "استهلاك", idempotencyKey: randomUUID() });
    const listed: any[] = await service.list(context()); expect(listed.find((row) => row.id === itemId)).toMatchObject({ quantity: "8.000", stockStatus: "LOW_STOCK" });
    const countKey = randomUUID(); const count: any = await service.count(context(), { branchId, itemId, countedQuantity: "7", note: "جرد فعلي", idempotencyKey: countKey }); expect(Number(count.variance)).toBe(-1); const countRetry: any = await service.count(context(), { branchId, itemId, countedQuantity: "7", note: "جرد فعلي", idempotencyKey: countKey }); expect(countRetry.id).toBe(count.id);
    await expect(service.recordMovement(context(), { branchId, itemId, type: "USAGE", quantity: "8", reason: "مرفوض", idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: "INVENTORY_NEGATIVE_STOCK" });
    expect(Number((await db("inventory_balances").where({ item_id: itemId, branch_id: branchId }).first()).quantity)).toBe(7);
    const mixed = await db("services as s").join("expense_categories as e", function () { this.on("s.clinic_id", "=", "e.clinic_id").andOn("s.name", "=", "e.name"); }).where("s.clinic_id", clinicId).count<{ count: string }>("* as count").first(); expect(mixed?.count).toBe("0");
  });
  it("keeps drafts stock-neutral and serializes partial issue, retries and bounded returns",async()=>{
    const owner={...context(),permissions:[...context().permissions,'inventory.request']};
    const requester={...owner,roles:['RECEPTION'] as AuthContext['roles'],permissions:['inventory.request']};
    const item:any=await service.createItem(owner,{name:`Synthetic supplies ${randomUUID()}`,unit:'قطعة',minimumLevel:'8'});
    await service.recordMovement(owner,{branchId,itemId:item.id,type:'PURCHASE_RECEIPT',quantity:'10',reason:'Synthetic receipt',idempotencyKey:randomUUID()});
    const request=await service.createSupply(requester,{branchId,date:'2026-10-23',lines:[{itemId:item.id,quantity:'12'}],idempotencyKey:randomUUID()});
    const stock=async()=> (await db('inventory_balances').where({item_id:item.id,branch_id:branchId}).first()).quantity;
    expect(request.status).toBe('DRAFT');expect(await stock()).toBe('10.000');
    const line=await db('inventory_supply_lines').where({request_id:request.id}).first();
    const issue={lines:[{lineId:line.id,quantity:'4'}],reason:'Actual issue',idempotencyKey:randomUUID()};
    await expect(service.fulfillSupply(requester,request.id,issue)).rejects.toMatchObject({statusCode:403});
    await expect(service.fulfillSupply({...owner,branches:[]},request.id,issue)).rejects.toMatchObject({statusCode:403});
    await Promise.all([service.fulfillSupply(owner,request.id,issue),service.fulfillSupply(owner,request.id,issue)]);
    expect(await stock()).toBe('6.000');
    expect((await service.supplies(owner)).find(row=>row.id===request.id)?.status).toBe('PARTIALLY_ISSUED');
    expect((await service.list(owner)).find(row=>row.id===item.id)?.stockStatus).toBe('LOW_STOCK');
    await expect(service.fulfillSupply(owner,request.id,{...issue,lines:[{lineId:line.id,quantity:'8'}],idempotencyKey:randomUUID()})).rejects.toMatchObject({code:'INVENTORY_NEGATIVE_STOCK'});
    const returning={lines:[{lineId:line.id,quantity:'2'}],reason:'Unused eligible supplies returned',idempotencyKey:randomUUID()};
    await service.fulfillSupply(owner,request.id,returning,true);
    await service.fulfillSupply(owner,request.id,returning,true);
    expect(await stock()).toBe('8.000');
    await expect(service.fulfillSupply(owner,request.id,{...returning,lines:[{lineId:line.id,quantity:'3'}],idempotencyKey:randomUUID()},true)).rejects.toMatchObject({code:'SUPPLY_QUANTITY_EXCEEDED'});
    expect(await db('inventory_supply_movements').where({line_id:line.id})).toHaveLength(2);
  });
});
