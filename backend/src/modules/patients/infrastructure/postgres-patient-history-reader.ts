import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import type { PatientHistoryReader } from "../contracts/patient-history-reader";
import type { PatientAuditAction } from "../contracts/patient-audit-writer";
import type { PatientHistoryItem, PatientHistoryPage } from "../patient.types";

const PATIENT_ACTIONS: PatientAuditAction[] = [
  "PATIENT_CREATED",
  "PATIENT_UPDATED",
  "PATIENT_DEACTIVATED",
  "PATIENT_REACTIVATED",
  "PATIENT_MEDICAL_SAFETY_UPDATED",
  "PATIENT_HEALTH_INTAKE_CAPTURED",
  "PATIENT_HEALTH_INTAKE_CONFIRMED",
];

type HistoryRow = {
  id: string;
  action: PatientAuditAction;
  created_at: Date;
  actor_user_id: string | null;
  actor_display_name: string | null;
  reason: string | null;
  metadata: unknown;
};

function metadataObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { return JSON.parse(value) as Record<string, unknown>; } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function historyItem(row: HistoryRow): PatientHistoryItem {
  const metadata = metadataObject(row.metadata);
  const rawChanges = metadata.changes && typeof metadata.changes === "object" && !Array.isArray(metadata.changes)
    ? metadata.changes as Record<string, unknown>
    : {};
  const changes = Object.entries(rawChanges).flatMap(([field, value]) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const change = value as Record<string, unknown>;
    return [{ field, from: change.before ?? null, to: change.after ?? null }];
  });
  return {
    id: row.id,
    type: row.action,
    occurredAt: row.created_at,
    actor: row.actor_user_id
      ? { id: row.actor_user_id, displayName: row.actor_display_name ?? "مستخدم غير متاح" }
      : null,
    changes,
    reason: row.reason,
  };
}

export class PostgresPatientHistoryReader implements PatientHistoryReader {
  constructor(private readonly knex: Knex = db) {}

  async list(clinicId: string, patientId: string, page: number, limit: number): Promise<PatientHistoryPage> {
    const base = this.knex("audit_logs as a")
      .leftJoin("users as u", function joinActor() {
        this.on("u.id", "=", "a.actor_user_id").andOn("u.clinic_id", "=", "a.clinic_id");
      })
      .where("a.clinic_id", clinicId)
      .where("a.entity_type", "PATIENT")
      .where("a.entity_id", patientId)
      .whereIn("a.action", PATIENT_ACTIONS);
    const countQuery = base.clone().clearSelect().clearOrder().count<{ count: string }[]>({ count: "a.id" }).first();
    const rowsQuery = base.clone().select<HistoryRow[]>(
      "a.id",
      "a.action",
      "a.created_at",
      "a.actor_user_id",
      "u.display_name as actor_display_name",
      "a.reason",
      "a.metadata",
    ).orderBy("a.created_at", "desc").offset((page - 1) * limit).limit(limit);
    const [countRow, rows] = await Promise.all([countQuery, rowsQuery]);
    const total = Number(countRow?.count ?? 0);
    return {
      items: rows.map(historyItem),
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    };
  }
}
