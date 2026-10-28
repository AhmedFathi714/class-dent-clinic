export type RecognitionItem = {
  kind: "LEAD" | "PATIENT";
  id: string;
  fullName: string;
  phone: string;
  displayReference: string | null;
  dateOfBirth: string | null;
  branchId: string | null;
  status: string;
  contactRestricted: boolean;
};

export interface CrmDirectoryRepository {
  recognize(clinicId: string, branchIds: string[], query: string, normalizedPhone: string | null): Promise<RecognitionItem[]>;
}
