import type {
  FinanceViewerOverviewRead,
  FinanceViewerScope,
  FinanceViewerTransaction,
} from "./finance-viewer.types";

export interface FinanceViewerRepository {
  clinicTimezone(clinicId: string): Promise<string | null>;
  overview(scope: FinanceViewerScope): Promise<FinanceViewerOverviewRead>;
  transactions(
    scope: FinanceViewerScope & { page: number; limit: number },
  ): Promise<{ items: FinanceViewerTransaction[]; total: number }>;
}
