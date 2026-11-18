import { JourneyApiError, type DoctorSchedule } from '../../journey/api/journeyApi'
export interface ScheduleExceptionRecord { id:string; branchId:string|null;exceptionType:'UNAVAILABLE'|'AVAILABLE_OVERRIDE';startsAt:string;endsAt:string;reason:string|null;status:'ACTIVE'|'CANCELLED';version:number }
export interface ScheduleVersionRecord {id:string;effectiveFrom:string;revision:number;cancelledAt:string|null;manageable:boolean;intervals:DoctorSchedule['intervals']}
export type ManagedDoctorSchedule=DoctorSchedule & {management?:{versions:ScheduleVersionRecord[];exceptions:ScheduleExceptionRecord[]}}
async function request<T>(token:string,path:string,method='GET',body?:unknown):Promise<T>{
 const response=await fetch(`/api${path}`,{method,credentials:'include',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},...(body===undefined?{}:{body:JSON.stringify(body)})})
 if(response.status===401){window.dispatchEvent(new CustomEvent('classdent:session-expired'));throw new JourneyApiError(401,'AUTH_UNAUTHENTICATED','انتهت جلستك، سجّل الدخول مرة أخرى.')}
 if(!response.ok){const payload=await response.json().catch(()=>({}));throw new JourneyApiError(response.status,payload.error?.code??'SCHEDULE_REQUEST_FAILED','تعذر تعديل الإتاحة. حدّث القائمة وراجع التاريخ والصلاحيات ثم حاول مرة أخرى.',payload.error?.details)}
 return(await response.json()).data
}
export const operationalRecoveryApi={
 schedule:(token:string,doctorId:string,date:string)=>request<ManagedDoctorSchedule>(token,`/doctors/${doctorId}/schedule?date=${date}`),
 updateException:(token:string,doctorId:string,id:string,body:Record<string,unknown>)=>request(token,`/doctors/${doctorId}/schedule/exceptions/${id}`,'PATCH',body),
 cancelException:(token:string,doctorId:string,id:string,expectedVersion:number)=>request(token,`/doctors/${doctorId}/schedule/exceptions/${id}/cancel`,'POST',{expectedVersion}),
 cancelVersion:(token:string,doctorId:string,id:string,expectedCurrentRevision:number)=>request(token,`/doctors/${doctorId}/schedule/versions/${id}/cancel`,'POST',{expectedCurrentRevision}),
}
