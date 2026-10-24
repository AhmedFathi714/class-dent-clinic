import { createApplicationClock } from '../../shared/time/application-clock'
import { PatientLinkService } from './application/patient-link.service'
import { KnexPatientLinkRepository } from './infrastructure/knex-patient-link.repository'

export const createPatientLinkModule = () => new PatientLinkService(new KnexPatientLinkRepository(), createApplicationClock())
