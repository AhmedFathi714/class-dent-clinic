export const STOCK_MOVEMENT_TYPES = ["PURCHASE_RECEIPT", "USAGE", "ADJUSTMENT_IN", "ADJUSTMENT_OUT"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];
export type StockStatus = "OUT_OF_STOCK" | "LOW_STOCK" | "NEAR_MINIMUM" | "OK";

