import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Knex } from "knex";

export interface SchemaCompatibility {
  appliedCount: number;
  latestMigration: string;
}

export function compareMigrationState(tracked: string[], applied: string[]): SchemaCompatibility {
  const trackedNames = [...tracked].sort();
  const appliedNames = [...applied].sort();
  const appliedSet = new Set(appliedNames);
  const trackedSet = new Set(trackedNames);
  const pending = trackedNames.filter((name) => !appliedSet.has(name));
  const unknown = appliedNames.filter((name) => !trackedSet.has(name));

  if (pending.length || unknown.length) {
    const details = [
      pending.length ? `${pending.length} pending tracked migration(s)` : null,
      unknown.length ? `${unknown.length} applied migration(s) missing from the repository` : null,
    ].filter(Boolean).join("; ");
    throw new Error(`Database schema is incompatible with this code: ${details}. Apply reviewed migrations explicitly before startup.`);
  }
  if (!trackedNames.length) throw new Error("No tracked database migrations were found for schema compatibility verification");
  return { appliedCount: appliedNames.length, latestMigration: trackedNames.at(-1)! };
}

export async function assertSchemaCompatibility(connection: Knex, migrationsDirectory = path.resolve(process.cwd(), "database/migrations")): Promise<SchemaCompatibility> {
  const tracked = (await readdir(migrationsDirectory)).filter((name) => name.endsWith(".js"));
  let applied: Array<{ name: string }>;
  try {
    applied = await connection("knex_migrations").select("name").orderBy("id");
  } catch {
    throw new Error("Database schema is incompatible with this code: knex_migrations is unavailable. Run the reviewed bootstrap/migration procedure explicitly.");
  }
  return compareMigrationState(tracked, applied.map((row) => row.name));
}
