import { AppError } from "../../../shared/errors/appError";
import type { AuthContext } from "../../auth/auth.types";
import { assertLocalDate } from "../../schedules/domain/clinic-time";
import { calendarDate } from "../../../shared/time/calendar-date";
import {
  STOCK_MOVEMENT_TYPES,
  type StockMovementType,
} from "../inventory.types";
import { KnexInventoryRepository } from "../infrastructure/knex-inventory.repository";
import { assertDeferredV1FeatureUnavailable } from "../../../shared/features/v1-feature-gate";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const QUANTITY = /^(0|[1-9]\d{0,9})(\.\d{1,3})?$/;
export class InventoryService {
  constructor(private readonly repository: KnexInventoryRepository, private readonly assertOperationsAvailable: () => void = () => assertDeferredV1FeatureUnavailable("INVENTORY_OPERATIONS")) {}
  async supplyOptions(context:AuthContext){this.assertOperationsAvailable();this.require(context,'inventory.request');return this.repository.listItems(context.clinic.id,context.branches.map(branch=>branch.id));}
  async supplies(context:AuthContext){this.assertOperationsAvailable();this.require(context,'inventory.request');return this.repository.supplyRequests(context.clinic.id,context.branches.map(branch=>branch.id));}
  async createSupply(context:AuthContext,input:Record<string,unknown>){
    this.assertOperationsAvailable();
    this.require(context,'inventory.request');const branchId=this.branch(context,input.branchId);
    const date=this.text(input.date,'date',10);try{assertLocalDate(date)}catch{throw this.invalid('date')}
    const key=this.text(input.idempotencyKey,'idempotencyKey',100);
    const note=this.optionalText(input.note,'note',1000);
    const destination=this.optionalText(input.destination,'destination',180);
    if(!Array.isArray(input.lines)||!input.lines.length||input.lines.length>100)throw this.invalid('lines');
    const lines=input.lines.map((line:Record<string,unknown>)=>({item_id:this.uuid(line?.itemId,'itemId'),requested_quantity:this.quantity(line?.quantity,'quantity')})).sort((a,b)=>a.item_id.localeCompare(b.item_id));
    if(new Set(lines.map(line=>line.item_id)).size!==lines.length)throw this.invalid('lines');
    return this.repository.transaction(async repo=>{
      await repo.lockSupplyKey(context.clinic.id,key);
      const retry=await repo.supplyByKey(context.clinic.id,key);
      if(retry){this.branch(context,retry.branch_id);const stored=await repo.supplyLines(context.clinic.id,retry.id);if(retry.branch_id!==branchId||calendarDate(retry.requested_date)!==date||retry.note!==note||retry.destination!==destination||JSON.stringify(stored.map(line=>({item_id:line.item_id,requested_quantity:line.requested_quantity})))!==JSON.stringify(lines))throw new AppError('Request key belongs to different quantities',409,'INVENTORY_REQUEST_CHANGED');return retry;}
      const rows=[];
      for(const line of lines){const item=await repo.item(context.clinic.id,line.item_id);if(!item||item.status!=='ACTIVE')throw this.invalid('itemId');rows.push({...line,unit_snapshot:item.unit});}
      return repo.createSupply({clinic_id:context.clinic.id,branch_id:branchId,requested_date:date,requested_by:context.user.id,note,destination,idempotency_key:key},rows);
    });
  }
  async fulfillSupply(context:AuthContext,id:string,input:Record<string,unknown>,returning=false){
    this.assertOperationsAvailable();
    this.require(context,'inventory.adjust');const key=this.text(input.idempotencyKey,'idempotencyKey',100);
    const reason=this.text(input.reason,'reason',1000);
    if(!Array.isArray(input.lines)||!input.lines.length||input.lines.length>100)throw this.invalid('lines');
    const lines=input.lines.map((line:Record<string,unknown>)=>({lineId:this.uuid(line?.lineId,'lineId'),quantity:this.quantity(line?.quantity,'quantity')})).sort((a,b)=>a.lineId.localeCompare(b.lineId));
    if(new Set(lines.map(line=>line.lineId)).size!==lines.length)throw this.invalid('lines');
    return this.repository.transaction(async repo=>{
      await repo.lockSupplyKey(context.clinic.id,key);
      const request=await repo.supplyRequest(context.clinic.id,this.uuid(id,'id'),true);if(!request)throw new AppError('Request not found',404,'SUPPLY_NOT_FOUND');this.branch(context,request.branch_id);
      const payload={lines,reason};const retry=await repo.supplyOperationByKey(context.clinic.id,key);
      if(retry){if(retry.request_id!==id||retry.operation_type!==(returning?'RETURN':'ISSUE')||JSON.stringify(retry.payload.lines)!==JSON.stringify(lines)||retry.payload.reason!==reason)throw new AppError('Operation key belongs to another action',409,'INVENTORY_REQUEST_CHANGED');return request;}
      const stored=await repo.supplyLines(context.clinic.id,id);
      const operation=await repo.createSupplyOperation({clinic_id:context.clinic.id,request_id:id,operation_type:returning?'RETURN':'ISSUE',idempotency_key:key,payload:JSON.stringify(payload),actor_user_id:context.user.id});
      // Stable item order avoids deadlocks when two requests issue the same set of items.
      for(const line of stored){const inputLine=lines.find(value=>value.lineId===line.id);if(!inputLine)continue;
        const q=(value:string)=>BigInt(value.replace('.',''));
        const capacity=returning?q(line.issued_quantity)-q(line.returned_quantity):q(line.requested_quantity)-q(line.issued_quantity);
        if(q(inputLine.quantity)>capacity)throw new AppError('Quantity exceeds the request or unreturned issue',409,'SUPPLY_QUANTITY_EXCEEDED');
        const balance=await repo.lockBalance(context.clinic.id,request.branch_id,line.item_id);
        if(!returning&&q(balance.quantity)<q(inputLine.quantity))throw new AppError('Insufficient available stock',409,'INVENTORY_NEGATIVE_STOCK');
        const movement=await repo.createMovement({clinicId:context.clinic.id,branchId:request.branch_id,itemId:line.item_id,type:returning?'ADJUSTMENT_IN':'USAGE',quantity:inputLine.quantity,delta:`${returning?'':'-'}${inputLine.quantity}`,reference:`SUPPLY:${id}`,reason,key:`supply:${operation.id}:${line.id}`,actor:context.user.id});
        await repo.recordSupplyLine(context.clinic.id,operation.id,line.id,movement.id,inputLine.quantity,returning);
      }
      if(lines.some(line=>!stored.some(item=>item.id===line.lineId)))throw this.invalid('lineId');
      return repo.finishSupply(context.clinic.id,id,context.user.id,operation.id,returning);
    });
  }
  async list(context: AuthContext) {
    this.require(context, "inventory.view");
    return this.repository.listItems(
      context.clinic.id,
      context.branches.map((branch) => branch.id),
    );
  }
  async movements(context: AuthContext, input: Record<string, unknown>) {
    this.assertOperationsAvailable();
    this.require(context, "inventory.view");
    const limit = input.limit === undefined ? 50 : Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      throw this.invalid("limit");
    return this.repository.listMovements(
      context.clinic.id,
      context.branches.map((branch) => branch.id),
      limit,
    );
  }
  async createItem(context: AuthContext, input: Record<string, unknown>) {
    this.assertOperationsAvailable();
    this.require(context, "inventory.manage");
    const name = this.text(input.name, "name", 180);
    const unit = this.text(input.unit, "unit", 40);
    const sku = this.optionalText(input.sku, "sku", 80);
    const minimum = this.quantity(
      input.minimumLevel ?? "0",
      "minimumLevel",
      true,
    );
    try {
      return await this.repository.createItem(
        {
          clinic_id: context.clinic.id,
          name,
          sku,
          unit,
          minimum_level: minimum,
          status: "ACTIVE",
        },
        context.user.id,
      );
    } catch (error) {
      this.translateConstraint(error);
    }
  }
  async recordMovement(context: AuthContext, input: Record<string, unknown>) {
    this.assertOperationsAvailable();
    const type = this.oneOf(
      input.type,
      STOCK_MOVEMENT_TYPES,
      "type",
    ) as StockMovementType;
    this.require(
      context,
      type === "PURCHASE_RECEIPT" ? "inventory.receive" : "inventory.adjust",
    );
    const branchId = this.branch(context, input.branchId);
    const itemId = this.uuid(input.itemId, "itemId");
    const quantity = this.quantity(input.quantity, "quantity");
    const reason = this.text(input.reason, "reason", 1000);
    const reference = this.optionalText(input.reference, "reference", 180);
    const key = this.text(input.idempotencyKey, "idempotencyKey", 120);
    return this.repository.transaction(async (repo) => {
      const retry = await repo.movementByKey(context.clinic.id, key);
      if (retry) return retry;
      if (!(await repo.item(context.clinic.id, itemId)))
        throw new AppError(
          "Inventory item was not found",
          404,
          "INVENTORY_ITEM_NOT_FOUND",
        );
      const balance = await repo.lockBalance(
        context.clinic.id,
        branchId,
        itemId,
      );
      const incoming = type === "PURCHASE_RECEIPT" || type === "ADJUSTMENT_IN";
      const delta = `${incoming ? "" : "-"}${quantity}`;
      if (Number(balance.quantity) + Number(delta) < 0)
        throw new AppError(
          "Stock cannot become negative",
          409,
          "INVENTORY_NEGATIVE_STOCK",
        );
      return repo.createMovement({
        clinicId: context.clinic.id,
        branchId,
        itemId,
        type,
        quantity,
        delta,
        reference,
        reason,
        key,
        actor: context.user.id,
      });
    });
  }
  async count(context: AuthContext, input: Record<string, unknown>) {
    this.assertOperationsAvailable();
    this.require(context, "inventory.count");
    const branchId = this.branch(context, input.branchId);
    const itemId = this.uuid(input.itemId, "itemId");
    const counted = this.quantity(
      input.countedQuantity,
      "countedQuantity",
      true,
    );
    const note = this.optionalText(input.note, "note", 1000);
    const key = this.text(input.idempotencyKey, "idempotencyKey", 120);
    return this.repository.transaction(async (repo) => {
      const retry = await repo.countByKey(context.clinic.id, key);
      if (retry) return retry;
      if (!(await repo.item(context.clinic.id, itemId)))
        throw new AppError(
          "Inventory item was not found",
          404,
          "INVENTORY_ITEM_NOT_FOUND",
        );
      const balance = await repo.lockBalance(
        context.clinic.id,
        branchId,
        itemId,
      );
      const expected = Number(balance.quantity);
      const variance = Number(counted) - expected;
      let movementId: string | null = null;
      if (variance !== 0) {
        const movement = await repo.createMovement({
          clinicId: context.clinic.id,
          branchId,
          itemId,
          type: variance > 0 ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT",
          quantity: Math.abs(variance).toFixed(3),
          delta: variance.toFixed(3),
          reference: "INVENTORY_COUNT",
          reason: note ?? "Inventory count variance",
          key,
          actor: context.user.id,
        });
        movementId = movement.id;
      }
      return repo.createCount({
        clinic_id: context.clinic.id,
        branch_id: branchId,
        item_id: itemId,
        expected_quantity: expected.toFixed(3),
        counted_quantity: counted,
        variance: variance.toFixed(3),
        adjustment_movement_id: movementId,
        note,
        idempotency_key: key,
        counted_by: context.user.id,
      });
    });
  }
  private require(context: AuthContext, permission: string) {
    if (!context.permissions.includes(permission))
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
  }
  private branch(context: AuthContext, value: unknown) {
    const id = this.uuid(value, "branchId");
    if (!context.branches.some((branch) => branch.id === id))
      throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");
    return id;
  }
  private uuid(value: unknown, field: string) {
    if (typeof value !== "string" || !UUID.test(value))
      throw this.invalid(field);
    return value;
  }
  private quantity(value: unknown, field: string, allowZero = false) {
    const raw = typeof value === "number" ? String(value) : value;
    if (
      typeof raw !== "string" ||
      !QUANTITY.test(raw) ||
      (!allowZero && Number(raw) <= 0)
    )
      throw this.invalid(field);
    return Number(raw).toFixed(3);
  }
  private text(value: unknown, field: string, max: number) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max)
      throw this.invalid(field);
    return value.trim();
  }
  private optionalText(value: unknown, field: string, max: number) {
    return value === undefined || value === null || value === ""
      ? null
      : this.text(value, field, max);
  }
  private oneOf<T extends readonly string[]>(
    value: unknown,
    allowed: T,
    field: string,
  ) {
    if (typeof value !== "string" || !allowed.includes(value))
      throw this.invalid(field);
    return value;
  }
  private invalid(field: string) {
    return new AppError(`Invalid ${field}`, 400, "INVENTORY_INVALID_INPUT", {
      field,
    });
  }
  private translateConstraint(error: unknown): never {
    if (
      typeof error === "object" &&
      error &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    )
      throw new AppError(
        "Inventory item already exists",
        409,
        "INVENTORY_ITEM_DUPLICATE",
      );
    throw error;
  }
}
