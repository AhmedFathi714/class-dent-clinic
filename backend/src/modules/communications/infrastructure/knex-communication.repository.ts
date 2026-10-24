import type { Knex } from 'knex'
import { db } from '../../../shared/database/knex'

type Connection=Knex|Knex.Transaction
type Row=Record<string,any>

export class KnexCommunicationRepository {
  constructor(private readonly connection:Connection=db){}
  transaction<T>(work:(repository:KnexCommunicationRepository)=>Promise<T>):Promise<T>{if('isTransaction'in this.connection&&this.connection.isTransaction)return work(this);return(this.connection as Knex).transaction((trx)=>work(new KnexCommunicationRepository(trx)))}
  preference(clinicId:string,patientId:string,channel:string){return this.connection('patient_communication_preferences').where({clinic_id:clinicId,patient_id:patientId,channel}).first()}
  async setPreference(input:Row){const[row]=await this.connection('patient_communication_preferences').insert(input).onConflict(['clinic_id','patient_id','channel']).merge({consent_status:input.consent_status,consent_source:input.consent_source,reason:input.reason,updated_by:input.updated_by,updated_at:input.updated_at}).returning('*');return row}
  async source(clinicId:string,type:string,id:string){
    if(type==='APPOINTMENT')return this.connection('appointments as source').select('source.id','source.branch_id','source.patient_id','source.version','source.journey_state as status','source.outcome','patient.phone').join('patients as patient',function(){this.on('patient.id','=','source.patient_id').andOn('patient.clinic_id','=','source.clinic_id')}).where({'source.clinic_id':clinicId,'source.id':id}).first()
    if(type==='FOLLOW_UP')return this.connection('follow_up_tasks as source').select('source.id','source.branch_id','source.patient_id','source.updated_at','source.status','patient.phone').join('patients as patient',function(){this.on('patient.id','=','source.patient_id').andOn('patient.clinic_id','=','source.clinic_id')}).where({'source.clinic_id':clinicId,'source.id':id}).first()
    if(type==='REVIEW_INVITATION')return this.connection('review_invitation_jobs as source').select('source.id','source.branch_id','source.patient_id','source.updated_at','source.status','patient.phone').join('patients as patient',function(){this.on('patient.id','=','source.patient_id').andOn('patient.clinic_id','=','source.clinic_id')}).where({'source.clinic_id':clinicId,'source.id':id}).first()
    return null
  }
  jobByKey(clinicId:string,key:string){return this.connection('outbound_message_jobs').where({clinic_id:clinicId,idempotency_key:key}).first()}
  lockJob(clinicId:string,id:string){return this.connection('outbound_message_jobs').where({clinic_id:clinicId,id}).forUpdate().first()}
  async createJob(input:Row){const[row]=await this.connection('outbound_message_jobs').insert(input).returning('*');await this.event({clinic_id:input.clinic_id,job_id:row.id,event_type:row.status,recorded_by:input.created_by});await this.audit(input.clinic_id,input.created_by,'OUTBOUND_MESSAGE_JOB_CREATED',row.id,{sourceType:row.source_type,sourceId:row.source_id,sourceVersion:row.source_version,channel:row.channel,templateCode:row.template_code,status:row.status});return row}
  async updateJob(clinicId:string,id:string,fields:Row,eventType:string,actor:string|null,safeReason?:string){const[row]=await this.connection('outbound_message_jobs').where({clinic_id:clinicId,id}).update(fields).returning('*');if(row)await this.event({clinic_id:clinicId,job_id:id,event_type:eventType,provider_event_id:fields.provider_event_id??null,safe_reason:safeReason??null,recorded_by:actor});return row}
  async event(input:Row){await this.connection('outbound_message_events').insert(input)}
  list(clinicId:string,branchIds:string[]){return this.connection('outbound_message_jobs as job').select('job.*','patient.full_name as patient_name','patient.file_number').join('patients as patient',function(){this.on('patient.id','=','job.patient_id').andOn('patient.clinic_id','=','job.clinic_id')}).where('job.clinic_id',clinicId).whereIn('job.branch_id',branchIds).orderBy('job.created_at','desc').limit(100)}
  async audit(clinicId:string,actor:string,action:string,id:string,metadata:Row){await this.connection('audit_logs').insert({clinic_id:clinicId,actor_user_id:actor,action,entity_type:'OUTBOUND_MESSAGE_JOB',entity_id:id,metadata:JSON.stringify(metadata)})}
}
