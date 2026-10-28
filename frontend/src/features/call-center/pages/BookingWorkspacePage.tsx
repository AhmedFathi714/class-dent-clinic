import { useLocation, useNavigate } from 'react-router-dom'
import { useRef } from 'react'
import type { FollowUpTask } from '../../journey/api/journeyApi'
import type { Appointment } from '../../journey/api/journeyApi'
import { AppointmentDialog } from '../../journey/components/AppointmentDialog'
import { useAuth } from '../../auth/hooks/useAuth'
import { crmApi } from '../api/crmApi'

export function BookingWorkspacePage() {
  const navigate = useNavigate()
  const { accessToken } = useAuth()
  const saved = useRef(false)
  const location = useLocation()
  const state = location.state as { slotException?:import('../../journey/api/journeyApi').SlotException; followUp?: FollowUpTask; waitlist?:{id:string;patientId:string;patientName:string;fileNumber:string|null;phone:string;branchId:string;purpose:import('../../journey/api/journeyApi').AppointmentPurpose;durationMinutes:number;requiredDoctorId:string|null}; patient?: {id:string;fullName:string;fileNumber:string|null;phone:string};lead?:{id:string;version:number;mode:'EXISTING'|'CREATE_NEW'};purpose?:import('../../journey/api/journeyApi').AppointmentPurpose;slot?:{doctorId:string;branchId:string;date:string;startTime:string} } | null
  const followUp = state?.followUp
  const patient = followUp ? { id: followUp.patientId, fullName: followUp.patientName, fileNumber: followUp.fileNumber, phone: followUp.phone } : state?.waitlist ? { id: state.waitlist.patientId, fullName: state.waitlist.patientName, fileNumber: state.waitlist.fileNumber, phone: state.waitlist.phone } : state?.patient
  const preferredTime=followUp?.preferredTimeMinutes==null?null:`${String(Math.floor(followUp.preferredTimeMinutes/60)).padStart(2,'0')}:${String(followUp.preferredTimeMinutes%60).padStart(2,'0')}`
  return (
    <AppointmentDialog
      open
      presentation="page"
      source="CALL_CENTER"
      initialPatient={patient}
      defaultDoctorId={state?.waitlist?.requiredDoctorId??(followUp?.specialization==='ORTHODONTICS'?followUp.preferredDoctorId??undefined:state?.slot?.doctorId ?? followUp?.preferredDoctorId ?? undefined)}
      initialBranchId={state?.slot?.branchId??followUp?.branchId}
      initialDate={state?.slot?.date??followUp?.dueDate}
      initialTime={state?.slot?.startTime}
      initialDuration={state?.slotException?.approved_duration??state?.waitlist?.durationMinutes??followUp?.suggestedDurationMinutes ?? undefined}
      initialPurpose={state?.waitlist?.purpose??followUp?.bookingPurpose??state?.purpose}
      skipPatientJourneyValidation={Boolean(state?.lead?.mode==='CREATE_NEW')}
      createAppointment={state?.lead && accessToken ? async input => {
        const result = await crmApi.bookLead(accessToken, state.lead!.id, {
          ...input,
          mode: state.lead!.mode,
          ...(state.lead!.mode === 'EXISTING' && state.patient ? { patientId: state.patient.id } : {}),
          allowPossibleDuplicate: state.lead!.mode === 'CREATE_NEW',
          expectedVersion: state.lead!.version,
          channel: 'CALL',
        })
        return result.appointment as unknown as Appointment
      } : undefined}
      followUpTaskId={followUp?.id} slotExceptionId={state?.slotException?.id}
      waitlistRequestId={state?.waitlist?.id}
      lockDoctor={Boolean(state?.waitlist?.requiredDoctorId)||(followUp?.specialization==='ORTHODONTICS'||followUp?.bookingPurpose==='TREATMENT_SESSION')}
      lockBranch={Boolean(followUp||state?.waitlist)}
      followUpContext={state?.waitlist?'عرض من قائمة انتظار موعد مناسب. الموعد الحالي لن يُلغى تلقائيًا؛ الحجز الجديد يحتاج موافقة المريض.':followUp?`${followUp.specialization==='ORTHODONTICS'?'متابعة تقويم':'التركيبات وباقي الخدمات'} · التاريخ المستهدف ${followUp.dueDate} · ${followUp.preferredDoctorName??'الطبيب يحدد عند الحجز'}${preferredTime?` · الوقت المفضل ${preferredTime}`:''}`:undefined}
      onChangeSlot={(state?.slot||followUp)&&!state?.slotException ? context => navigate('/call-center/schedule', { state: { ...state, ...context } }) : undefined}
      onClose={() => { if (!saved.current) navigate(state?.waitlist?'/call-center/waitlist':'/call-center') }}
      onSaved={async () => {
        saved.current = true
        navigate('/call-center/appointments')
      }}
    />
  )
}
