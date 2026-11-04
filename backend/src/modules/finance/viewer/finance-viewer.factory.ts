import { FinanceViewerService } from "./finance-viewer.service";
import { KnexFinanceViewerRepository } from "./knex-finance-viewer.repository";

export function createFinanceViewerModule() {
  return new FinanceViewerService(new KnexFinanceViewerRepository());
}
