export type AgreementStatus = 'DRAFT'|'REVIEW'|'ACTIVE'|'SUPERSEDED'|'DISPUTED'
export type ObligationStatus = 'AWAITING_ATTENDANCE'|'UPCOMING'|'DUE_TODAY'|'OUTSTANDING'|'OVERDUE'|'PARTIALLY_PAID'|'PAID'

export interface AgreementObligation { id:string;chargeId:string|null;type:'DOWN_PAYMENT'|'MONTHLY_INSTALLMENT'|'FINAL_PAYMENT';label:string;amount:string;paid:string;remaining:string;dueType:'DATE'|'MILESTONE'|'ATTENDANCE';dueDate:string|null;originalDueDate:string|null;triggeredByAppointmentId:string|null;milestoneCode:string|null;status:ObligationStatus }
export interface ClinicalProposalSummary {id:string;version:number;proposedTreatment:string;expectedDurationMonths:number;followUpIntervalDays:number;followUpDurationMinutes:number}
export interface OrthodonticAgreement { id:string;agreementNumber:string;patientId:string;orthodonticCaseId:string;branchId:string;responsibleDoctorId:string;responsibleDoctorName:string;status:AgreementStatus;version:number;pricingMethod:'FIXED_MONTHLY'|'AGREED_TOTAL';paymentMode:'FULL_PAYMENT'|'DOWN_PAYMENT_INSTALLMENTS';dueBasis:'CALENDAR_DATE'|'QUALIFYING_ATTENDANCE';currency:'EGP';agreedTotal:string;netSettled:string;remaining:string;dueNow:string;overdue:string;futureRemaining:string;awaitingAttendance:string;acceptedAt:string|null;acceptanceMethod:string|null;acceptanceReference:string|null;approvedAt:string|null;acceptancePolicyStatus:'LEGACY_WORKFLOW'|'UNRESOLVED';clinicalProposal:ClinicalProposalSummary|null;scope:Array<{id:string;serviceId:string|null;serviceName:string|null;description:string;billingRelationship:'INCLUDED_IN_AGREEMENT'|'SEPARATE_BILLABLE_SERVICE'}>;obligations:AgreementObligation[];amendments:Array<{id:string;obligationId:string;originalDueDate:string;proposedDueDate:string;reason:string;status:'PENDING'|'APPROVED'|'REJECTED';requestedAt:string}> }
export interface AgreementCollection { activeCase:null|{id:string;patientId:string;branchId:string;responsibleDoctorId:string;responsibleDoctorName:string;estimatedDurationMonths:number|null;clinicalProgressStatus:string;currentProposal:ClinicalProposalSummary|null};agreements:OrthodonticAgreement[] }
export interface AgreementPreview { pricingMethod:'FIXED_MONTHLY'|'AGREED_TOTAL';paymentMode:'FULL_PAYMENT'|'DOWN_PAYMENT_INSTALLMENTS';dueBasis:'CALENDAR_DATE'|'QUALIFYING_ATTENDANCE';agreedTotal:string;downPaymentAmount:string;downPaymentPercentage:string|null;downPaymentDueDate:string|null;firstInstallmentDate:string|null;monthlyInstallmentCount:number;monthlyInstallmentAmount:string|null;monthlyAnchorDay:number|null;finalPaymentAmount:string;finalDueType:'NONE'|'FIXED_DATE';finalDueDate:string|null;rows:Array<{type:string;sequence:number;label:string;amount:string;dueType:string;dueDate:string|null;milestoneCode:string|null}> }

interface Envelope<T>{success:boolean;data:T}
interface ErrorEnvelope{error?:{code?:string;message?:string}}
export class AgreementApiError extends Error{constructor(public status:number,public code:string,message:string){super(message)}}
async function request<T>(token:string,path:string,init?:RequestInit):Promise<T>{const response=await fetch(`/api/orthodontic-agreements${path}`,{...init,credentials:'include',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...init?.headers}});if(!response.ok){const body=await response.json().catch(()=>({}))as ErrorEnvelope;throw new AgreementApiError(response.status,body.error?.code??'ORTHODONTIC_AGREEMENT_ERROR',body.error?.message??'تعذر تنفيذ إجراء اتفاق التقويم')}return((await response.json())as Envelope<T>).data}
const post=<T>(token:string,path:string,body:Record<string,unknown>)=>request<T>(token,path,{method:'POST',body:JSON.stringify(body)})

export const orthodonticAgreementApi={
  list:(token:string,patientId:string)=>request<AgreementCollection>(token,`/patients/${patientId}`),
  preview:(token:string,input:Record<string,unknown>)=>post<AgreementPreview>(token,'/preview',input),
  create:(token:string,input:Record<string,unknown>)=>post<OrthodonticAgreement>(token,'',input),
  update:(token:string,id:string,input:Record<string,unknown>)=>request(token,`/${id}`,{method:'PATCH',body:JSON.stringify(input)}),
  submitReview:(token:string,id:string,expectedVersion:number)=>post(token,`/${id}/submit-review`,{expectedVersion}),
  recordAcceptance:(token:string,id:string,input:Record<string,unknown>)=>post(token,`/${id}/acceptance`,input),
  activate:(token:string,id:string,expectedVersion:number,idempotencyKey:string)=>post(token,`/${id}/activate`,{expectedVersion,idempotencyKey}),
  requestDueDateAmendment:(token:string,obligationId:string,input:Record<string,unknown>)=>post(token,`/obligations/${obligationId}/due-date-amendments`,input),
  approveDueDateAmendment:(token:string,id:string,note?:string)=>post(token,`/due-date-amendments/${id}/approve`,{note}),
}
