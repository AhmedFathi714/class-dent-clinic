import { FinanceService } from "./application/finance.service";
import { KnexFinanceRepository } from "./infrastructure/knex-finance.repository";
import { AgreementRepository } from './agreements/agreement.repository'
import { AgreementService } from './agreements/agreement.service'
import { createApplicationClock } from '../../shared/time/application-clock'

export const createFinanceModule = () => new FinanceService(new KnexFinanceRepository(), createApplicationClock());
export const createAgreementModule = () => new AgreementService(new AgreementRepository(), createApplicationClock())
