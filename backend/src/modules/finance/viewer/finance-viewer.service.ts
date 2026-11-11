import { AppError } from "../../../shared/errors/appError";
import { centsToMoney, moneyToCents } from "../../../shared/money";
import type { AuthContext } from "../../auth/auth.types";
import { assertAllowedAuthorizationScope } from "../../auth/domain/role-combination-policy";
import {
  addLocalDays,
  assertLocalDate,
  zonedLocalDateTimeToUtc,
} from "../../schedules/domain/clinic-time";
import type { FinanceViewerRepository } from "./finance-viewer.repository";
import type { FinanceViewerScope } from "./finance-viewer.types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RANGE_DAYS = 366;

export class FinanceViewerService {
  constructor(private readonly repository: FinanceViewerRepository) {}

  async overview(context: AuthContext, input: Record<string, unknown>) {
    const scope = await this.scope(context, input);
    const result = await this.repository.overview(scope);
    const moneyReceived = centsToMoney(
      moneyToCents(result.eventTotals.PAYMENT_RECEIPT ?? "0.00")
        + moneyToCents(result.eventTotals.PREPAYMENT_RECEIPT ?? "0.00"),
    );
    return { ...result, moneyReceived };
  }

  async transactions(context: AuthContext, input: Record<string, unknown>) {
    const scope = await this.scope(context, input);
    const page = this.integer(input.page ?? 1, "page", 1, Number.MAX_SAFE_INTEGER);
    const limit = this.integer(input.limit ?? 50, "limit", 1, 100);
    if (!Number.isSafeInteger((page - 1) * limit)) throw this.invalid("page");
    const result = await this.repository.transactions({ ...scope, page, limit });
    return { ...result, page, limit, totalPages: result.total ? Math.ceil(result.total / limit) : 0 };
  }

  private async scope(context: AuthContext, input: Record<string, unknown>): Promise<FinanceViewerScope> {
    if (!context.permissions.includes("finance.viewer.read")) {
      throw new AppError("Permission is required", 403, "AUTH_FORBIDDEN");
    }
    assertAllowedAuthorizationScope(context.roles, context.permissions, 403);

    const from = this.date(input.from, "from");
    const to = this.date(input.to, "to");
    if (to < from) throw this.invalid("dateRange");
    const days = Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
    if (days > MAX_RANGE_DAYS) {
      throw new AppError("Date range is too large", 400, "FINANCE_VIEWER_DATE_RANGE_TOO_LARGE");
    }

    const requestedBranchId = input.branchId === undefined || input.branchId === ""
      ? null
      : this.uuid(input.branchId, "branchId");
    if (requestedBranchId && !context.branches.some((branch) => branch.id === requestedBranchId)) {
      throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");
    }
    const branchIds = requestedBranchId
      ? [requestedBranchId]
      : context.branches.map((branch) => branch.id);
    if (!branchIds.length) throw new AppError("Branch access is forbidden", 403, "AUTH_FORBIDDEN");

    const timezone = await this.repository.clinicTimezone(context.clinic.id);
    if (!timezone) throw new AppError("Clinic configuration is unavailable", 503, "CLINIC_CONFIGURATION_UNAVAILABLE");
    return {
      clinicId: context.clinic.id,
      branchIds,
      from,
      to,
      start: zonedLocalDateTimeToUtc(`${from}T00:00`, timezone),
      end: zonedLocalDateTimeToUtc(`${addLocalDays(to, 1)}T00:00`, timezone),
      canReviewFinanceRequests: context.permissions.includes("finance_requests.review"),
    };
  }

  private date(value: unknown, field: string): string {
    try {
      return assertLocalDate(String(value ?? ""));
    } catch {
      throw this.invalid(field);
    }
  }

  private uuid(value: unknown, field: string): string {
    const text = String(value ?? "");
    if (!UUID.test(text)) throw this.invalid(field);
    return text;
  }

  private integer(value: unknown, field: string, minimum: number, maximum: number): number {
    const number = Number(value);
    if (!Number.isInteger(number) || number < minimum || number > maximum) throw this.invalid(field);
    return number;
  }

  private invalid(field: string) {
    return new AppError("Invalid Finance Viewer input", 400, "FINANCE_VIEWER_INVALID_INPUT", { field });
  }
}
