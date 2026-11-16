import { createApplicationClock } from "../../shared/time/application-clock";
import { SupplierService } from "./application/supplier.service";
import { KnexSupplierRepository } from "./infrastructure/knex-supplier.repository";

export const createSupplierModule = () =>
  new SupplierService(new KnexSupplierRepository(), createApplicationClock());

