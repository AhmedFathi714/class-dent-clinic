import { InventoryService } from "./application/inventory.service";
import { KnexInventoryRepository } from "./infrastructure/knex-inventory.repository";
export const createInventoryModule = () => new InventoryService(new KnexInventoryRepository());

