import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
type Row = Record<string, any>;
const money = (value: unknown) => Number(value).toFixed(2);
export class KnexSupplierRepository {
  constructor(private readonly connection: Knex = db) {}
  async list(clinicId: string) { const rows = await this.connection("suppliers as s").where("s.clinic_id", clinicId).select("s.*", this.connection.raw("COALESCE((SELECT SUM(amount) FROM supplier_invoices WHERE clinic_id=s.clinic_id AND supplier_id=s.id),0) as invoiced"), this.connection.raw("COALESCE((SELECT SUM(amount) FROM supplier_payments WHERE clinic_id=s.clinic_id AND supplier_id=s.id),0) as paid")).orderBy("s.name"); return rows.map(this.project); }
  async find(clinicId: string, id: string) { const row = await this.connection("suppliers").where({ clinic_id: clinicId, id }).first(); return row ?? null; }
  async create(input: Row, actor: string) { const [row] = await this.connection("suppliers").insert(input).returning("*"); await this.audit(input.clinic_id, actor, "SUPPLIER_CREATED", "SUPPLIER", row.id, { changedFields: ["name", "phone", "contactName", "notes"] }); return this.project({ ...row, invoiced: 0, paid: 0 }); }
  async invoiceByKey(clinicId: string, key: string) { return this.connection("supplier_invoices").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  async paymentByKey(clinicId: string, key: string) { return this.connection("supplier_payments").where({ clinic_id: clinicId, idempotency_key: key }).first(); }
  async createInvoice(input: Row) { const [row] = await this.connection("supplier_invoices").insert(input).returning("*"); await this.audit(input.clinic_id, input.created_by, "SUPPLIER_INVOICE_POSTED", "SUPPLIER_INVOICE", row.id, { supplierId: input.supplier_id, invoiceNumber: input.invoice_number, amount: money(input.amount) }); return row; }
  async createPayment(input: Row) { const [row] = await this.connection("supplier_payments").insert(input).returning("*"); await this.audit(input.clinic_id, input.created_by, "SUPPLIER_PAYMENT_POSTED", "SUPPLIER_PAYMENT", row.id, { supplierId: input.supplier_id, amount: money(input.amount), method: input.method }); return row; }
  async ledger(clinicId: string, supplierId: string) { const rows = await this.connection.raw(`SELECT id, 'INVOICE' AS type, invoice_date::timestamptz AS occurred_at, invoice_number AS reference, amount AS debit, 0::numeric AS credit FROM supplier_invoices WHERE clinic_id=? AND supplier_id=? UNION ALL SELECT id, 'PAYMENT', occurred_at, reference, 0::numeric, amount FROM supplier_payments WHERE clinic_id=? AND supplier_id=? ORDER BY occurred_at, id`, [clinicId, supplierId, clinicId, supplierId]); let balance = 0; return rows.rows.map((row: Row) => { balance += Number(row.debit) - Number(row.credit); return { id: row.id, type: row.type, occurredAt: row.occurred_at, reference: row.reference, debit: money(row.debit), credit: money(row.credit), balance: money(balance) }; }); }
  private project = (row: Row) => ({ id: row.id, name: row.name, phone: row.phone, contactName: row.contact_name, notes: row.notes, status: row.status, invoiced: money(row.invoiced), paid: money(row.paid), balance: money(Number(row.invoiced) - Number(row.paid)) });
  private async audit(clinicId: string, actor: string, action: string, type: string, id: string, metadata: Row) { await this.connection("audit_logs").insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: type, entity_id: id, metadata: JSON.stringify(metadata) }); }
}

