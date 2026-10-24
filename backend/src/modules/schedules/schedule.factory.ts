import { ScheduleService } from "./application/schedule.service";
import { KnexScheduleRepository } from "./infrastructure/knex-schedule.repository";

export const createScheduleModule = () => new ScheduleService(new KnexScheduleRepository());
