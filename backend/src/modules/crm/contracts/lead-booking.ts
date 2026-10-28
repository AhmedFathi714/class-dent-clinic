import type { AuthContext } from "../../auth/auth.types";

export interface LeadBooking {
  create(context: AuthContext, input: Record<string, unknown>): Promise<Record<string, unknown> & { id: string }>;
}
