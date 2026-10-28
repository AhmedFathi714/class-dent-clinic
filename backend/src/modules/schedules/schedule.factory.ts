import type { Knex } from "knex";
import { ScheduleService } from "./application/schedule.service";
import { KnexScheduleRepository } from "./infrastructure/knex-schedule.repository";

export const createScheduleModule = (connection?: Knex | Knex.Transaction) => new ScheduleService(new KnexScheduleRepository(connection));
