import { DoctorService } from "./application/doctor.service";
import { KnexDoctorRepository } from "./infrastructure/knex-doctor.repository";
export const createDoctorModule = () => new DoctorService(new KnexDoctorRepository());
