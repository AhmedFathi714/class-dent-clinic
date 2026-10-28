import { CrmService } from "./application/crm.service";
import { KnexLeadRepository } from "./infrastructure/knex-lead.repository";
import { KnexCrmUnitOfWork } from "./infrastructure/knex-crm-unit-of-work";
import { KnexCrmDirectoryRepository } from "./infrastructure/knex-crm-directory.repository";

export const createCrmModule = () => new CrmService(
  new KnexLeadRepository(),
  new KnexCrmUnitOfWork(),
  new KnexCrmDirectoryRepository(),
);
