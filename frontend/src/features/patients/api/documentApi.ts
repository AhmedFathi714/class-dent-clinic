export type DocumentCategory = 'RADIOGRAPH'|'DIAGNOSTIC_IMAGE'|'PRESCRIPTION'|'CLINICAL_PHOTO'|'PATIENT_DOCUMENT'|'SIGNED_AGREEMENT'|'ADMINISTRATIVE_OTHER'
export type DocumentStatus = 'UPLOADING'|'VALIDATING'|'AVAILABLE'|'QUARANTINED'|'FAILED'

export interface PatientAttachment {
  id:string;patientId:string;branchId:string;visitId:string|null;relatedVisitAt:string|null;orthodonticCaseId:string|null;relatedCaseStage:string|null;agreementId:string|null;agreementVersionId:string|null;relatedAgreementNumber:string|null;relatedAgreementVersion:number|null;
  category:DocumentCategory;title:string;originalFilename:string;detectedMimeType:string|null;byteSize:number|null;checksum:string|null;documentDate:string|null;
  status:DocumentStatus;scanStatus:'NOT_CONFIGURED'|'PENDING'|'PASSED'|'FAILED';uploadedBy:string;uploadedByName:string|null;uploadedAt:string;availableAt:string|null;
  supersedesAttachmentId:string|null;supersessionReason:string|null;failureCode:string|null;
}

export interface PrintSnapshot { snapshotId:string;type:'CLINICAL_FILE'|'ORTHODONTIC_NOTEBOOK'|'ACCOUNT_STATEMENT'|'ORTHODONTIC_AGREEMENT';generatedAt:string;clinic:{id:string;name:string};content:unknown }
export interface AgreementVersionOption { agreementId:string;agreementNumber:string;branchId:string;versionId:string;version:number;status:string;createdAt:string }
export interface DocumentLinkOptions { visits:Array<{id:string;branchId:string;startedAt:string;status:string}>;orthodonticCases:Array<{id:string;branchId:string;clinicalStage:string|null;status:string}> }
interface Envelope<T>{success:boolean;data:T}
interface ErrorEnvelope{error?:{code?:string;message?:string}}
export class DocumentApiError extends Error{constructor(public status:number,public code:string,message:string){super(message)}}

const ERROR_MESSAGES:Record<string,string>={PATIENT_NOT_FOUND:'المريض غير متاح لعملية المستند المطلوبة أو لم تعد لديك صلاحية الوصول إليه.',DOCUMENT_NOT_FOUND:'المستند غير متاح لهذا الإجراء أو لم تعد لديك صلاحية الوصول إليه.',AUTH_FORBIDDEN:'ليست لديك صلاحية تنفيذ إجراء المستند المطلوب.',DOCUMENT_UPLOAD_NOT_CONFIGURED:'رفع المستندات متوقف لحد ما فحص الملفات الآمن يتجهز.',DOCUMENT_MALWARE_DETECTED:'الملف لم يجتز فحص الأمان وتم عزله بدون حفظه كمستند متاح.',DOCUMENT_MALWARE_SCAN_FAILED:'تعذر فحص الملف بأمان؛ لم يتم حفظه. حاول مرة أخرى بعد التأكد من خدمة الفحص.'}
async function responseError(response:Response){const body=await response.json().catch(()=>({})) as ErrorEnvelope;const code=body.error?.code??'DOCUMENT_REQUEST_FAILED';throw new DocumentApiError(response.status,code,ERROR_MESSAGES[code]??body.error?.message??'تعذر تنفيذ إجراء المستند')}
async function request<T>(token:string,path:string,init?:RequestInit):Promise<T>{const response=await fetch(`/api/documents${path}`,{...init,credentials:'include',headers:{Authorization:`Bearer ${token}`,...init?.headers}});if(!response.ok)await responseError(response);return((await response.json())as Envelope<T>).data}

export const documentApi={
  capabilities:(token:string)=>request<{uploadEnabled:boolean;malwareScanningConfigured:boolean}>(token,'/capabilities'),
  list:(token:string,patientId:string)=>request<PatientAttachment[]>(token,`/patients/${patientId}/attachments`),
  agreementVersions:(token:string,patientId:string)=>request<AgreementVersionOption[]>(token,`/patients/${patientId}/agreement-versions`),
  linkOptions:(token:string,patientId:string)=>request<DocumentLinkOptions>(token,`/patients/${patientId}/link-options`),
  uploadPolicy:(token:string,patientId:string)=>request<{categories:DocumentCategory[]}>(token,`/patients/${patientId}/upload-policy`),
  upload:(token:string,patientId:string,file:File,metadata:Record<string,unknown>)=>request<PatientAttachment>(token,`/patients/${patientId}/attachments`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Document-Metadata':toBase64Url(JSON.stringify({...metadata,originalFilename:file.name}))},body:file}),
  download:async(token:string,id:string,signal?:AbortSignal)=>{const response=await fetch(`/api/documents/attachments/${id}/content`,{credentials:'include',headers:{Authorization:`Bearer ${token}`},signal});if(!response.ok)await responseError(response);return{blob:await response.blob(),filename:contentFilename(response.headers.get('content-disposition'))}},
  quarantine:(token:string,id:string,reason:string)=>request<PatientAttachment>(token,`/attachments/${id}/quarantine`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})}),
  printSnapshot:(token:string,patientId:string,input:Record<string,unknown>)=>request<PrintSnapshot>(token,`/patients/${patientId}/print-snapshots`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}),
}

function toBase64Url(value:string){const bytes=new TextEncoder().encode(value);let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function contentFilename(value:string|null){if(!value)return'document';const match=value.match(/filename\*=UTF-8''([^;]+)/i);return match?decodeURIComponent(match[1]):'document'}
