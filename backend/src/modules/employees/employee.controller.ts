import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import {
  EmployeeService,
  parseEmployeeSearch,
  type CreateEmployeeWithAccountInput,
  type UpdateEmployeeInput,
} from "./application/employee.service";

const CREATE_FIELDS = [
  "fullName", "phone", "dateOfBirth", "hireDate", "jobTitle", "department",
  "workBranchIds", "email", "username", "roleIds", "accessBranchIds", "onboardingMethod",
];
const UPDATE_FIELDS = [
  "fullName", "phone", "dateOfBirth", "hireDate", "jobTitle", "department", "workBranchIds", "expectedVersion",
];

export class EmployeeController {
  constructor(private readonly service: EmployeeService) {}

  search = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await this.service.search(this.context(req), parseEmployeeSearch(req.query)) });
    } catch (error) { next(error); }
  };

  get = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await this.service.get(this.context(req), String(req.params.id)) });
    } catch (error) { next(error); }
  };

  create = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const input = this.body(req.body, CREATE_FIELDS) as CreateEmployeeWithAccountInput;
      res.status(201).json({ success: true, data: await this.service.createWithAccount(this.context(req), input) });
    } catch (error) { next(error); }
  };

  update = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const input = this.body(req.body, UPDATE_FIELDS) as UpdateEmployeeInput;
      res.status(200).json({ success: true, data: await this.service.update(this.context(req), String(req.params.id), input) });
    } catch (error) { next(error); }
  };

  deactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      this.emptyBody(req.body);
      res.status(200).json({ success: true, data: await this.service.deactivate(this.context(req), String(req.params.id)) });
    } catch (error) { next(error); }
  };

  reactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      this.emptyBody(req.body);
      res.status(200).json({ success: true, data: await this.service.reactivate(this.context(req), String(req.params.id)) });
    } catch (error) { next(error); }
  };

  private context(req: AuthenticatedRequest) {
    if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return req.auth;
  }

  private body(value: unknown, allowed: string[]): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw this.invalid();
    const input = value as Record<string, unknown>;
    const unexpected = Object.keys(input).filter((field) => !allowed.includes(field));
    if (unexpected.length > 0) throw new AppError("Request contains unsupported employee fields", 400, "EMPLOYEE_INVALID_INPUT", { fields: unexpected });
    return input;
  }

  private emptyBody(value: unknown): void {
    if (value !== undefined && value !== null && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0)) throw this.invalid();
  }

  private invalid() {
    return new AppError("Request body is invalid", 400, "EMPLOYEE_INVALID_INPUT");
  }
}
