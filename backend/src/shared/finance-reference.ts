import type { Knex } from "knex";

type Connection = Knex | Knex.Transaction;
export type FinanceReferenceType =
  | "PAY"
  | "RFD"
  | "REV"
  | "ADJ"
  | "EXP"
  | "CRD"
  | "CAP"
  | "CRF"
  | "CSH"
  | "SIV"
  | "SPY"
  | "SAL"
  | "SPR"
  | "SRF";

export async function nextFinanceReference(connection: Connection, clinicId: string, type: FinanceReferenceType) {
  const result = await connection.raw<{ rows: Array<{ last_value: string }> }>(`
    INSERT INTO finance_reference_counters (clinic_id, transaction_type, last_value, updated_at)
    VALUES (?, ?, 1, now())
    ON CONFLICT (clinic_id, transaction_type)
    DO UPDATE SET last_value = finance_reference_counters.last_value + 1, updated_at = now()
    RETURNING last_value
  `, [clinicId, type]);
  return `${type}-${String(result.rows[0].last_value).padStart(6, "0")}`;
}
