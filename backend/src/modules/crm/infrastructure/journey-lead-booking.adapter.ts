import type { Knex } from "knex";
import type { AuthContext } from "../../auth/auth.types";
import { createJourneyModule } from "../../journey/journey.factory";
import type { LeadBooking } from "../contracts/lead-booking";

export class JourneyLeadBookingAdapter implements LeadBooking {
  constructor(private readonly connection: Knex | Knex.Transaction) {}

  create(context: AuthContext, input: Record<string, unknown>) {
    return createJourneyModule(this.connection).createAppointment(context, input) as Promise<Record<string, unknown> & { id: string }>;
  }
}
