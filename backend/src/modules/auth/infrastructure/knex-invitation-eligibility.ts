import type { Knex } from "knex";

/** Read-only eligibility shared by administration projections and explicit dispatch.
 * Historical invitation evidence permits a legacy resend without guessing or rewriting intent on reads.
 */
export async function canResendInvitation(connection: Knex | Knex.Transaction, user: {
  id: string;
  status: string;
  must_change_password: boolean;
  onboarding_method: "INVITATION" | "TEMPORARY_PASSWORD" | null;
}): Promise<boolean> {
  if (user.status !== "INVITED" || user.must_change_password) return false;
  if (user.onboarding_method === "INVITATION") return true;
  if (user.onboarding_method !== null) return false;
  return Boolean(await connection("auth_invitations").where({ user_id: user.id }).first("user_id"));
}
