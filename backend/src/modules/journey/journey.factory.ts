import { createScheduleModule } from "../schedules/schedule.factory";
import { JourneyService } from "./application/journey.service";
import { KnexJourneyRepository } from "./infrastructure/knex-journey.repository";
import { createApplicationClock } from "../../shared/time/application-clock";

export const createJourneyModule = () => new JourneyService(new KnexJourneyRepository(), createScheduleModule(), createApplicationClock());
