import { ServiceCatalogService } from "./application/service-catalog.service";
import { KnexServiceRepository } from "./infrastructure/knex-service.repository";
export const createServiceModule = () => new ServiceCatalogService(new KnexServiceRepository());
