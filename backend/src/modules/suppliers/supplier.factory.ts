import{SupplierService}from"./application/supplier.service";import{KnexSupplierRepository}from"./infrastructure/knex-supplier.repository";export const createSupplierModule=()=>new SupplierService(new KnexSupplierRepository());

