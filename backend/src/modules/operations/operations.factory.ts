import { createApplicationClock } from '../../shared/time/application-clock'
import { OperationsService } from './application/operations.service'
import { KnexOperationsRepository } from './infrastructure/knex-operations.repository'

export const createOperationsModule=()=>new OperationsService(new KnexOperationsRepository(),createApplicationClock())
