import type { Knex } from "knex";
import { db } from "../../../shared/database/knex";
import { createPatientModule } from "../../patients/patient.factory";
import { KnexPatientRepository } from "../../patients/infrastructure/knex-patient.repository";
import type { CrmTransaction, CrmUnitOfWork } from "../contracts/crm-unit-of-work";
import { KnexLeadRepository } from "./knex-lead.repository";
import { PatientRegistrationAdapter } from "./patient-registration.adapter";
import { JourneyLeadBookingAdapter } from "./journey-lead-booking.adapter";

type Connection = Knex | Knex.Transaction;

export class KnexCrmUnitOfWork implements CrmUnitOfWork {
  constructor(private readonly connection: Connection = db) {}

  execute<T>(work: (transaction: CrmTransaction) => Promise<T>): Promise<T> {
    if ("isTransaction" in this.connection && this.connection.isTransaction) {
      return work(this.bind(this.connection));
    }
    return (this.connection as Knex).transaction((trx) => work(this.bind(trx)));
  }

  private bind(connection: Connection): CrmTransaction {
    return {
      leads: new KnexLeadRepository(connection),
      patients: new PatientRegistrationAdapter(
        createPatientModule(connection),
        new KnexPatientRepository(connection),
      ),
      bookings: new JourneyLeadBookingAdapter(connection),
    };
  }
}
