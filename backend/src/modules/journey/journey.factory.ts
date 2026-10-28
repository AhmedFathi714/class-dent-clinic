import { createScheduleModule } from "../schedules/schedule.factory";
import { JourneyService } from "./application/journey.service";
import { KnexJourneyRepository } from "./infrastructure/knex-journey.repository";
import { createApplicationClock } from "../../shared/time/application-clock";

export const createJourneyModule = (connection?: Knex | Knex.Transaction) => new JourneyService(new KnexJourneyRepository(connection), createScheduleModule(connection), createApplicationClock());
import type { Knex } from "knex";
