import type { NextFunction, Response } from "express";
import { AppError } from "../../shared/errors/appError";
import type { AuthenticatedRequest } from "../../shared/middleware/auth.middleware";
import {
  parsePatientHistoryPagination,
  parsePatientSearch,
  type PatientInput,
  PatientService,
} from "./application/patient.service";

const PATIENT_FIELDS = [
  "fullName",
  "phone",
  "secondaryPhone",
  "email",
  "dateOfBirth",
  "gender",
  "address",
  "emergencyContactName",
  "emergencyContactPhone",
  "emergencyContactRelationship",
  "occupation",
  "referralSource",
  "referralSourceNote",
];
const CREATE_PATIENT_FIELDS = [...PATIENT_FIELDS, "allowPossibleDuplicate", "registrationBranchId", "idempotencyKey"];

export class PatientController {
  constructor(private readonly service: PatientService) {}

  create = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const context = this.context(req);
      const input = this.body(req.body, CREATE_PATIENT_FIELDS);
      res.status(201).json({ success: true, data: await this.service.create(context, input) });
    } catch (error) { next(error); }
  };

  search = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const context = this.context(req);
      res.status(200).json({ success: true, data: await this.service.search(context, parsePatientSearch(req.query)) });
    } catch (error) { next(error); }
  };

  get = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await this.service.get(this.context(req), String(req.params.id)) });
    } catch (error) { next(error); }
  };

  history = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const { page, limit } = parsePatientHistoryPagination(req.query);
      res.status(200).json({
        success: true,
        data: await this.service.history(this.context(req), String(req.params.id), page, limit),
      });
    } catch (error) { next(error); }
  };

  medicalSafety = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(200).json({ success: true, data: await this.service.medicalSafety(this.context(req), String(req.params.id)) }); } catch (error) { next(error); }
  };

  saveMedicalSafety = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["allergies", "chronicConditions", "currentMedications", "importantMedicalNotes", "questionnaire", "expectedVersion"]);
      res.status(200).json({ success: true, data: await this.service.saveMedicalSafety(this.context(req), String(req.params.id), body) });
    } catch (error) { next(error); }
  };

  healthIntakes = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(200).json({ success: true, data: await this.service.healthIntakes(this.context(req), String(req.params.id)) }); } catch (error) { next(error); } };
  createHealthIntake = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(201).json({ success: true, data: await this.service.createHealthIntake(this.context(req), String(req.params.id), this.body(req.body, ["appointmentId", "complaint", "changeStatus", "questionnaire"])) }); } catch (error) { next(error); } };
  confirmHealthIntake = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => { try { res.status(200).json({ success: true, data: await this.service.confirmHealthIntake(this.context(req), String(req.params.id), String(req.params.intakeId), this.body(req.body, ["expectedMedicalVersion", "allergies", "chronicConditions", "currentMedications", "importantMedicalNotes", "questionnaire"])) }); } catch (error) { next(error); } };

  dentalChart = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(200).json({ success: true, data: await this.service.dentalChart(this.context(req), String(req.params.id)) }); } catch (error) { next(error); }
  };

  addDentalChartEvent = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try { res.status(201).json({ success: true, data: await this.service.addDentalChartEvent(this.context(req), String(req.params.id), this.body(req.body, ["toothNumber", "eventType", "condition", "surfaces", "notes", "visitId", "treatmentPlanItemId"])) }); } catch (error) { next(error); }
  };

  update = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const input = this.body(req.body, PATIENT_FIELDS);
      res.status(200).json({
        success: true,
        data: await this.service.update(this.context(req), String(req.params.id), input),
      });
    } catch (error) { next(error); }
  };

  deactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["reason"]);
      res.status(200).json({
        success: true,
        data: await this.service.deactivate(this.context(req), String(req.params.id), body.reason as string | undefined),
      });
    } catch (error) { next(error); }
  };

  reactivate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const body = this.body(req.body, ["reason"]);
      res.status(200).json({
        success: true,
        data: await this.service.reactivate(this.context(req), String(req.params.id), body.reason as string | undefined),
      });
    } catch (error) { next(error); }
  };

  private context(req: AuthenticatedRequest) {
    if (!req.auth) throw new AppError("Authentication is required", 401, "AUTH_UNAUTHENTICATED");
    return req.auth;
  }

  private body(value: unknown, allowed: string[]): PatientInput & Record<string, unknown> {
    if (value === undefined && allowed.length === 1 && allowed[0] === "reason") return {};
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new AppError("Request body is invalid", 400, "PATIENT_INVALID_INPUT");
    }
    const input = value as Record<string, unknown>;
    const unexpected = Object.keys(input).filter((field) => !allowed.includes(field));
    if (unexpected.length > 0) {
      throw new AppError("Request contains unsupported patient fields", 400, "PATIENT_INVALID_INPUT", { fields: unexpected });
    }
    return input;
  }
}
