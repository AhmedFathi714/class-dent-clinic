import type { AdminUserSummary, CreateInvitedUserInput } from "../auth.types";

export interface AccountProvisioner {
  createInvitedAccount(input: CreateInvitedUserInput): Promise<AdminUserSummary>;
}
