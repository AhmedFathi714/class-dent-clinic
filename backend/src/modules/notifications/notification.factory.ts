import { NotificationService } from "./application/notification.service";
import { KnexNotificationRepository } from "./infrastructure/knex-notification.repository";

export function createNotificationModule() { return new NotificationService(new KnexNotificationRepository()); }
