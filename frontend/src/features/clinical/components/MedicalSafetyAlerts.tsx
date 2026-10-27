import { medicalSafetySummary } from '../model/medicalSafetySummary'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi } from '../../patients/api/patientApi'
import { MedicalSafetyCard } from '../../patients/components/MedicalSafetyCard'

export function MedicalSafetyAlerts({patientId}:{patientId:string}){
  const{accessToken,authorizationScopeKey,can}=useAuth();const[editing,setEditing]=useState(false)
  const query=useQuery({queryKey:['patient-medical-safety',patientId,authorizationScopeKey],queryFn:()=>patientApi.medicalSafety(accessToken!,patientId),enabled:Boolean(accessToken&&can('patients.view_clinical'))})
  if(query.isLoading)return <p role="status" className="mt-5 text-sm">جاري مراجعة التنبيهات الصحية…</p>
  if(query.isError)return <p role="alert" className="mt-5 text-sm text-danger">تعذر تحميل التنبيهات الصحية. أعد مراجعة التاريخ الصحي قبل العلاج.</p>
  if(!query.data)return null
  const rows=medicalSafetySummary(query.data)
  const needsReview=rows.some(row=>row.answer!=='NO')
  return <section className={`mt-5 rounded-xl border p-4 ${needsReview?'border-warning/20 bg-warning/[0.06]':'border-black/[0.07] bg-white'}`}><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="flex items-center gap-2 font-bold">{needsReview&&<AlertTriangle className="size-4 text-warning"/>}ملخص صحي</h2>{rows.length?<ul className="mt-2 space-y-1 text-sm">{rows.map(row=><li key={row.code}><b>{row.label}:</b> {row.text}</li>)}</ul>:<p className="mt-2 text-sm text-ink-500">لا توجد بيانات صحية مسجلة</p>}<p className="mt-2 text-xs text-ink-500">آخر مراجعة: {query.data.lastReviewedAt?new Date(query.data.lastReviewedAt).toLocaleString('ar-EG'):'غير مسجلة'}</p></div>{can('clinical.visit.edit')&&<Button size="sm" variant="secondary" onClick={()=>setEditing(value=>!value)}>{editing?'إغلاق التحديث':'تعديل التاريخ الصحي'}</Button>}</div>{editing&&<div className="mt-4"><MedicalSafetyCard patientId={patientId}/></div>}</section>
}
