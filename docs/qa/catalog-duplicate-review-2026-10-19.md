# Catalog V2 duplicate review — 2026-10-19

Source: read-only inspection of the local Human UAT catalog and its foreign-key references. No service was changed or deactivated.

| serviceId | businessCode | Arabic name | category | clinical meaning | pricing policy | active | historical references | recommended action |
|---|---|---|---|---|---|---|---|---|
| `35e35ae7-7d8b-4fb8-b7ed-8bd98d7c5069` | `WHITENING` | تبييض | `COSMETIC` | Catalog V2 whitening procedure | `APPROVED_DEFAULT`, reference `3000.00` | yes | `visit_service_lines=1`, `charges=1`, `charge_financial_balances=1` | Keep canonical candidate; it already owns immutable clinical/financial history. |
| `01af1ee6-d50f-436d-a169-b4b438f1bf79` | — | تبييض | `GENERAL` | Legacy record; exact medical variant is not encoded | `MANUAL_REQUIRED`, reference `200.00` | yes | none found | Do not deactivate until the clinic confirms it is semantically the same procedure. If equivalent, retire it for new selection without altering history. If different, provide the clinical variant name. |
| `b188d0f6-28dd-4f6f-8528-541ac6322c00` | `EXTRACTION_SURGICAL` | خلع جراحي | `SURGERY` | Catalog V2 surgical extraction | `MANUAL_REQUIRED`, reference `550.00` | yes | none found | Canonical candidate if the legacy row is confirmed equivalent. |
| `f5a7e349-a9af-4b35-a643-ef5c081a4be7` | — | خلع جراحي | `GENERAL` | Legacy record; exact medical variant is not encoded | `MANUAL_REQUIRED`, reference `200.00` | yes | none found | Do not deactivate until semantic equivalence is confirmed. If different, provide the clinical variant name and category. |

## Doctor selector correction

The Doctor selector now searches Arabic name and category, groups results by the doctor-facing clinical category, and identifies legacy versus Catalog V2 rows without displaying `businessCode` on every option. The selected DOM record retains the exact `serviceId`; price mode remains visible as `سعر معتمد` or `تسعير يدوي مطلوب`. Backend validation remains responsible for service identity, catalog snapshot, allowed price mode, restoration units, and actual charge.

## Required clinic decision

For each pair, confirm one of:

1. Same clinical service: keep the named Catalog V2 row selectable and deactivate only the legacy row for future selection. Existing visits, charges, and snapshots remain unchanged.
2. Different clinical variants: supply a distinct doctor-facing Arabic name and the relevant category/price policy for each row.

Until that decision, both active rows remain available and visibly distinguished. This avoids a destructive or medically speculative catalog merge.
