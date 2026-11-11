export const FINANCE_VIEWER_EVENT_KINDS = [
  "PAYMENT_RECEIPT",
  "PREPAYMENT_RECEIPT",
  "PAYMENT_REVERSAL",
  "PAYMENT_REFUND",
  "CREDIT_REFUND",
  "CREDIT_APPLICATION",
  "FINANCIAL_ADJUSTMENT",
  "EXPENSE",
  "EXPENSE_REVERSAL",
  "CASH_MOVEMENT_IN",
  "CASH_MOVEMENT_OUT",
  "CASH_MOVEMENT_REVERSAL_IN",
  "CASH_MOVEMENT_REVERSAL_OUT",
  "SUPPLIER_PAYMENT",
  "SUPPLIER_PAYMENT_REVERSAL",
  "SUPPLIER_REFUND",
] as const;

export type FinanceViewerEventKind = (typeof FINANCE_VIEWER_EVENT_KINDS)[number];
export type FinanceViewerDirection = "INFLOW" | "OUTFLOW" | "NON_CASH";

export interface FinanceViewerScope {
  clinicId: string;
  branchIds: string[];
  from: string;
  to: string;
  start: Date;
  end: Date;
  canReviewFinanceRequests: boolean;
}

export interface FinanceViewerTransaction {
  id: string;
  eventKind: FinanceViewerEventKind;
  reference: string;
  amount: string;
  direction: FinanceViewerDirection;
  method: string | null;
  status: string;
  occurredAt: Date | string;
  branchName: string;
  actorName: string;
  patientName: string | null;
  fileNumber: string | null;
}

export interface FinanceViewerOverviewRead {
  eventTotals: Partial<Record<FinanceViewerEventKind, string>>;
  pendingApprovals: Array<{ status: string; count: number }>;
  cashDays: Array<{
    branchName: string;
    businessDate: string;
    status: string;
    openingCash: string;
    expectedCash: string | null;
    actualCash: string | null;
    variance: string | null;
  }>;
}
