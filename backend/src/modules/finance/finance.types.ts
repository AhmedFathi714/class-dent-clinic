export const PAYMENT_METHODS = ["CASH", "CARD", "INSTAPAY", "BANK_TRANSFER", "ELECTRONIC_WALLET"] as const;
export const ADJUSTMENT_TYPES = ["DISCOUNT", "WRITE_OFF", "CHARGE_CORRECTION"] as const;

export type PaymentMethod = typeof PAYMENT_METHODS[number];
export type AdjustmentType = typeof ADJUSTMENT_TYPES[number];

export interface AllocationInput {
  chargeId: string;
  amount: string;
}

export interface RefundAllocationInput {
  paymentAllocationId: string;
  amount: string;
}

export interface CreditSourceInput {
  creditId: string;
  amount: string;
}

