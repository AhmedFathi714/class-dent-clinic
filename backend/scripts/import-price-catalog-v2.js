const fs = require("node:fs");
const path = require("node:path");
const knex = require("knex");
const config = require("../knexfile");

const catalogPath = path.resolve(__dirname, "../catalog/price-catalog-source-v2.json");

function assertSafeTarget() {
  const host = String(config.connection.host || "").toLowerCase();
  const database = String(config.connection.database || "");
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error("Catalog import requires a localhost database");
  if (process.env.ALLOW_CATALOG_IMPORT !== "true") throw new Error("Set ALLOW_CATALOG_IMPORT=true for this explicit import");
  if (!process.env.CATALOG_IMPORT_DATABASE_NAME || database !== process.env.CATALOG_IMPORT_DATABASE_NAME) throw new Error("CATALOG_IMPORT_DATABASE_NAME must exactly match DB_NAME");
  if (/prod|production|shared/i.test(database)) throw new Error("Catalog import refuses production/shared-looking database names");
}

function snapshot(row) {
  return {
    kind: row.kind,
    businessCode: row.businessCode || null,
    defaultCode: row.defaultCode || null,
    name: row.name,
    referencePrice: row.referencePrice,
    pricingMode: row.pricingMode || null,
    pricingUnit: row.pricingUnit || null,
    sourcePriceNote: row.sourcePriceNote || null,
    restoration: row.restoration || null,
  };
}

async function importCatalog(connection, clinicCode, actorUserId) {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  if (!Array.isArray(catalog.sourceRows) || catalog.sourceRows.length !== 37) throw new Error("Catalog V2 must preserve exactly 37 source rows");

  return connection.transaction(async (trx) => {
    const supportsPricingUnit = await trx.schema.hasColumn("services", "pricing_unit");
    const clinic = await trx("clinics").where({ code: clinicCode }).first();
    if (!clinic) throw new Error(`Clinic code ${clinicCode} was not found`);
    const actor = await trx("users").where({ clinic_id: clinic.id, id: actorUserId, status: "ACTIVE" }).first();
    if (!actor) throw new Error("Active actor user was not found in the target clinic");

    let created = 0;
    let mapped = 0;
    for (const row of catalog.sourceRows) {
      const imported = await trx("catalog_import_items").where({ clinic_id: clinic.id, source_version: catalog.sourceVersion, source_key: row.sourceKey }).first();
      if (imported) continue;

      if (row.kind === "AGREEMENT_DEFAULT") {
        const existing = await trx("clinic_pricing_defaults").where({ clinic_id: clinic.id, default_code: row.defaultCode }).first();
        const target = existing || (await trx("clinic_pricing_defaults").insert({ clinic_id: clinic.id, default_code: row.defaultCode, amount: row.referencePrice, source_version: catalog.sourceVersion, source_key: row.sourceKey }).returning("*"))[0];
        await trx("catalog_import_items").insert({ clinic_id: clinic.id, source_version: catalog.sourceVersion, source_key: row.sourceKey, target_kind: "AGREEMENT_DEFAULT", target_id: target.id, imported_snapshot: snapshot(row) });
        if (!existing) created += 1;
        else mapped += 1;
        continue;
      }

      let service = await trx("services").where({ clinic_id: clinic.id, business_code: row.businessCode }).first();
      if (!service && row.sourceKey === "EXAM_GENERAL") {
        service = await trx("services").where({ clinic_id: clinic.id, name: "كشف", category: "GENERAL", reference_price: "200.00" }).whereNull("business_code").first();
      }
      if (!service) {
        [service] = await trx("services").insert({
          clinic_id: clinic.id,
          name: row.name,
          category: row.category,
          reference_price: row.referencePrice,
          pricing_mode: row.pricingMode,
          ...(supportsPricingUnit ? { pricing_unit: row.pricingUnit || null } : {}),
          default_duration_minutes: null,
          status: "ACTIVE",
          business_code: row.businessCode,
          source_version: catalog.sourceVersion,
          source_key: row.sourceKey,
          source_price_note: row.sourcePriceNote || null,
        }).returning("*");
        created += 1;
      } else {
        // Only the explicit legacy examination match is upgraded once. A rerun never overwrites Owner changes.
        if (!service.business_code) {
          [service] = await trx("services").where({ clinic_id: clinic.id, id: service.id }).update({ name: row.name, category: row.category, reference_price: row.referencePrice, pricing_mode: row.pricingMode, business_code: row.businessCode, source_version: catalog.sourceVersion, source_key: row.sourceKey, source_price_note: row.sourcePriceNote || null }).returning("*");
        }
        mapped += 1;
      }

      if (row.restoration) {
        let rate = await trx("restoration_material_rate_versions").where({ clinic_id: clinic.id, material_code: row.restoration.materialCode }).orderBy("revision", "desc").first();
        if (!rate) {
          [rate] = await trx("restoration_material_rate_versions").insert({ clinic_id: clinic.id, material_code: row.restoration.materialCode, material_name: row.restoration.materialName, revision: 1, unit_price: row.referencePrice, supported_modes: row.restoration.supportedModes, source_version: catalog.sourceVersion, source_key: `MATERIAL_${row.restoration.materialCode}`, created_by: actorUserId }).returning("*");
        }
        if (!row.restoration.supportedModes.includes(row.restoration.mode)) throw new Error(`Unsupported restoration mapping ${row.sourceKey}`);
        await trx("service_restoration_configs").insert({ clinic_id: clinic.id, service_id: service.id, material_code: row.restoration.materialCode, restoration_mode: row.restoration.mode }).onConflict(["clinic_id", "service_id"]).ignore();
        if (String(rate.unit_price) !== String(Number(row.referencePrice).toFixed(2))) throw new Error(`Shared material rate conflict for ${row.restoration.materialCode}`);
      }

      await trx("catalog_import_items").insert({ clinic_id: clinic.id, source_version: catalog.sourceVersion, source_key: row.sourceKey, target_kind: "SERVICE", target_id: service.id, imported_snapshot: snapshot(row) });
      await trx("audit_logs").insert({ clinic_id: clinic.id, actor_user_id: actorUserId, action: "SERVICE_CATALOG_SOURCE_IMPORTED", entity_type: "SERVICE", entity_id: service.id, metadata: JSON.stringify({ sourceVersion: catalog.sourceVersion, sourceKey: row.sourceKey }) });
    }
    return { clinicId: clinic.id, sourceVersion: catalog.sourceVersion, sourceRows: catalog.sourceRows.length, created, mapped };
  });
}

async function main() {
  assertSafeTarget();
  const clinicCode = process.env.CATALOG_IMPORT_CLINIC_CODE;
  const actorUserId = process.env.CATALOG_IMPORT_ACTOR_USER_ID;
  if (!clinicCode || !actorUserId) throw new Error("CATALOG_IMPORT_CLINIC_CODE and CATALOG_IMPORT_ACTOR_USER_ID are required");
  const connection = knex(config);
  try {
    const result = await importCatalog(connection, clinicCode, actorUserId);
    console.log(`CATALOG_IMPORT_OK sourceRows=${result.sourceRows} created=${result.created} mapped=${result.mapped}`);
  } finally {
    await connection.destroy();
  }
}

module.exports = { importCatalog, assertSafeTarget };
if (require.main === module) main().catch((error) => { console.error(`CATALOG_IMPORT_FAILED: ${error.message}`); process.exitCode = 1; });
