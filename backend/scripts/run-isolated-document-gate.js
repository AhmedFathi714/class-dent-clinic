require('dotenv').config()

const { randomBytes, randomUUID, createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const knexFactory = require('knex')
const { Client } = require('pg')
const baseConfig = require('../knexfile')
const { assertSafeTestDatabase } = require('./test-database-guard')
const { prepareTestMalwareScanner } = require('./test-malware-scanner-fixture')

const backendRoot = path.resolve(__dirname, '..')
const projectRoot = path.resolve(backendRoot, '..')
const frontendRoot = path.resolve(projectRoot, 'frontend')
const outputDir = path.resolve(projectRoot, 'output/pdf')
const apiPort = 3323
const webPort = 4175
const expectedPdfs = ['00-short-clinical-file.pdf','01-clinical-file-with-attachment.pdf','02-orthodontic-notebook-20-plus.pdf','03-account-statement-financial-events.pdf','04-active-agreement-multipage.pdf','05-draft-agreement-watermark.pdf','06-owner-authorized-clinical-file.pdf']

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"` }
function start(command, args, options) { const child=spawn(command,args,{...options,stdio:'inherit'});child.once('error',(error)=>{throw error});return child }
async function stop(child) { if(!child||child.exitCode!==null)return;child.kill('SIGTERM');await new Promise((resolve)=>{child.once('exit',resolve);setTimeout(resolve,3000)});if(child.exitCode===null)child.kill('SIGKILL') }
async function waitFor(url) { for(let attempt=0;attempt<80;attempt+=1){try{const response=await fetch(url);if(response.ok)return}catch{}await new Promise((resolve)=>setTimeout(resolve,250))}throw new Error(`Timed out waiting for ${url}`) }
function runPlaywright(environment){return new Promise((resolve,reject)=>{const child=spawn('npm',['exec','--','playwright','test','--config=playwright.documents.config.ts'],{cwd:frontendRoot,env:environment,stdio:'inherit'});child.once('error',reject);child.once('exit',(code)=>code===0?resolve():reject(new Error(`Document Playwright exited with code ${code}`)))})}

async function seedFixture(db,databaseName){
  const clinic=await db('clinics').where({code:'CLASS_DENT'}).first(),branch=await db('branches').where({clinic_id:clinic.id,code:'MAIN'}).first(),owner=await db('users').where({clinic_id:clinic.id,username:'owner'}).first(),reception=await db('users').where({clinic_id:clinic.id,username:'reception'}).first()
  const safeBranchId=randomUUID();await db('branches').insert({id:safeBranchId,clinic_id:clinic.id,code:`AUTH-${safeBranchId.slice(0,6)}`,name:'فرع اختبار الصلاحيات الآمن',is_active:true});await db('user_branches').insert({clinic_id:clinic.id,user_id:owner.id,branch_id:safeBranchId})
  const recoveryOwnerId=randomUUID(),recoveryOwnerUsername=`qa.recovery.${recoveryOwnerId.slice(0,8)}`,ownerRole=await db('roles').where({clinic_id:clinic.id,code:'OWNER'}).first()
  await db('users').insert({...owner,id:recoveryOwnerId,username:recoveryOwnerUsername,email:`${recoveryOwnerUsername}@example.invalid`,display_name:'Synthetic document-gate recovery Owner',last_login_at:null,created_at:new Date(),updated_at:new Date()})
  await db('user_roles').insert({clinic_id:clinic.id,user_id:recoveryOwnerId,role_id:ownerRole.id})
  await db('user_branches').insert([{clinic_id:clinic.id,user_id:recoveryOwnerId,branch_id:branch.id},{clinic_id:clinic.id,user_id:recoveryOwnerId,branch_id:safeBranchId}])
  const doctor=await db('doctor_profiles as doctor').select('doctor.id','employee.user_id').join('employees as employee',function(){this.on('employee.id','=','doctor.employee_id').andOn('employee.clinic_id','=','doctor.clinic_id')}).join('users as user',function(){this.on('user.id','=','employee.user_id').andOn('user.clinic_id','=','employee.clinic_id')}).where({'doctor.clinic_id':clinic.id,'user.username':'dr.belal'}).first()
  const services=await db('services').where({clinic_id:clinic.id,status:'ACTIVE'}).limit(2);if(services.length<2)throw new Error('Document gate requires services')
  const patientId=randomUUID(),draftPatientId=randomUUID()
  await db('patients').insert([
    {id:patientId,clinic_id:clinic.id,file_number:`DOC-${randomBytes(4).toString('hex')}`,full_name:'مريض تجريبي للمستندات',phone:'01000000861',normalized_phone:'201000000861',date_of_birth:'1991-04-17',status:'ACTIVE',created_by:owner.id,updated_by:owner.id},
    {id:draftPatientId,clinic_id:clinic.id,file_number:`DRF-${randomBytes(4).toString('hex')}`,full_name:'مريض تجريبي لمسودة الاتفاق',phone:'01000000862',normalized_phone:'201000000862',status:'ACTIVE',created_by:owner.id,updated_by:owner.id},
  ])
  await db('patient_medical_safety').insert({clinic_id:clinic.id,patient_id:patientId,allergies:'حساسية تجريبية من البنسلين',chronic_conditions:'لا توجد أمراض مزمنة مؤكدة',current_medications:'دواء تجريبي مسجل للمراجعة',important_medical_notes:'يجب مراجعة الحساسية قبل وصف الدواء',questionnaire:JSON.stringify({bleeding:false,pregnancy:false}),version:1,updated_by:owner.id,reviewed_by:owner.id,reviewed_at:'2026-10-01T09:00:00Z'})
  await db('patient_medical_safety_history').insert({clinic_id:clinic.id,patient_id:patientId,version:1,allergies:'حساسية تجريبية من البنسلين',chronic_conditions:'لا توجد أمراض مزمنة مؤكدة',current_medications:'دواء تجريبي مسجل للمراجعة',important_medical_notes:'يجب مراجعة الحساسية قبل وصف الدواء',questionnaire:JSON.stringify({bleeding:false,pregnancy:false}),reviewed_by:owner.id,reviewed_at:'2026-10-01T09:00:00Z'})
  const caseId=randomUUID(),draftCaseId=randomUUID()
  await db('orthodontic_cases').insert([
    {id:caseId,clinic_id:clinic.id,patient_id:patientId,origin_branch_id:branch.id,responsible_doctor_id:doctor.id,diagnosis_summary:'حالة تقويم تجريبية لاختبار الطباعة',actual_start_date:'2025-01-15',clinical_stage:'مرحلة المحاذاة',estimated_duration_months:24,status:'ACTIVE',created_by:owner.id},
    {id:draftCaseId,clinic_id:clinic.id,patient_id:draftPatientId,origin_branch_id:branch.id,responsible_doctor_id:doctor.id,diagnosis_summary:'حالة تجريبية لمسودة مالية',estimated_duration_months:12,status:'ACTIVE',created_by:owner.id},
  ])
  const agreementId=randomUUID(),agreementVersionOneId=randomUUID(),agreementVersionTwoId=randomUUID(),draftAgreementId=randomUUID(),draftAgreementVersionId=randomUUID()
  await db('orthodontic_financial_agreements').insert([
    {id:agreementId,clinic_id:clinic.id,branch_id:branch.id,patient_id:patientId,orthodontic_case_id:caseId,responsible_doctor_id:doctor.id,agreement_number:`LEGACY-DOC-${randomBytes(4).toString('hex')}`,status:'REVIEW',current_version:2,created_by:reception.id},
    {id:draftAgreementId,clinic_id:clinic.id,branch_id:branch.id,patient_id:draftPatientId,orthodontic_case_id:draftCaseId,responsible_doctor_id:doctor.id,agreement_number:`LEGACY-DRF-${randomBytes(4).toString('hex')}`,status:'DRAFT',current_version:1,created_by:reception.id},
  ])
  const versionBase={clinic_id:clinic.id,currency:'EGP',estimated_duration_months:24,pricing_method:'FIXED_MONTHLY',payment_mode:'DOWN_PAYMENT_INSTALLMENTS',due_basis:'CALENDAR_DATE',agreed_total:'15000.00',down_payment_amount:'3000.00',down_payment_due_date:'2026-10-15',first_installment_date:'2026-11-15',monthly_installment_count:24,monthly_installment_amount:'500.00',final_payment_amount:'0.00',final_due_type:'NONE',acceptance_policy_status:'LEGACY_WORKFLOW',created_by:reception.id}
  await db('orthodontic_agreement_versions').insert([
    {...versionBase,id:agreementVersionOneId,agreement_id:agreementId,version:1,status:'SUPERSEDED',administrative_notes:'Synthetic document gate version one'},
    {...versionBase,id:agreementVersionTwoId,agreement_id:agreementId,version:2,status:'REVIEW',administrative_notes:'Synthetic document gate revised version two',submitted_for_review_by:reception.id,submitted_for_review_at:'2026-10-15T08:30:00Z',acceptance_method:'IN_PERSON_ADMINISTRATIVE_RECORD',acceptance_reference:'SYNTHETIC-DOC-GATE',acceptance_recorded_by:reception.id,accepted_at:'2026-10-15T08:45:00Z'},
    {id:draftAgreementVersionId,clinic_id:clinic.id,agreement_id:draftAgreementId,version:1,status:'DRAFT',currency:'EGP',estimated_duration_months:12,pricing_method:'AGREED_TOTAL',payment_mode:'DOWN_PAYMENT_INSTALLMENTS',due_basis:'CALENDAR_DATE',agreed_total:'12000.00',down_payment_amount:'2000.00',down_payment_due_date:'2026-10-15',first_installment_date:'2026-11-15',monthly_installment_count:10,monthly_installment_amount:'1000.00',final_payment_amount:'0.00',final_due_type:'NONE',administrative_notes:'Synthetic unapproved legacy draft',acceptance_policy_status:'LEGACY_WORKFLOW',created_by:reception.id},
  ])
  await db('orthodontic_agreement_scope_items').insert([
    {clinic_id:clinic.id,agreement_version_id:agreementVersionOneId,service_id:services[0].id,description:'تقويم شامل تجريبي',billing_relationship:'INCLUDED_IN_AGREEMENT'},
    {clinic_id:clinic.id,agreement_version_id:agreementVersionTwoId,service_id:services[0].id,description:'تقويم شامل تجريبي',billing_relationship:'INCLUDED_IN_AGREEMENT'},
    {clinic_id:clinic.id,agreement_version_id:draftAgreementVersionId,service_id:services[0].id,description:'خطة تقويم تجريبية غير معتمدة',billing_relationship:'INCLUDED_IN_AGREEMENT'},
  ])
  const visits=[]
  for(let index=0;index<21;index+=1){
    const appointmentId=randomUUID(),visitId=randomUUID(),started=new Date(Date.UTC(2025,0,15+index*12,9,0,0)),ended=new Date(started.getTime()+45*60000)
    await db('appointments').insert({id:appointmentId,clinic_id:clinic.id,branch_id:branch.id,patient_id:patientId,doctor_id:doctor.id,planned_start_at:started,planned_end_at:ended,planned_duration_minutes:45,source:'RECEPTION',purpose:'TREATMENT_SESSION',journey_state:'COMPLETED',idempotency_key:`documents-gate-appointment-${index}`,created_by:owner.id})
    await db('visits').insert({id:visitId,clinic_id:clinic.id,branch_id:branch.id,appointment_id:appointmentId,patient_id:patientId,doctor_id:doctor.id,status:'COMPLETED',version:1,started_at:started,ended_at:ended,diagnosis:index===0?'تشخيص تجريبي موثق':'متابعة تقويم دورية',doctor_notes:index===3?'ملاحظة طويلة: '.concat('متابعة دقيقة للأسلاك والإطباق وتعليمات النظافة. '.repeat(90)):`ملاحظة متابعة تجريبية رقم ${index+1}`})
    const noteId=randomUUID();await db('orthodontic_follow_up_notes').insert({id:noteId,clinic_id:clinic.id,case_id:caseId,visit_id:visitId,author_doctor_id:doctor.id,main_note:index===7?'متابعة مطولة: '.concat('تم تقييم الحركة والإطباق والأنسجة مع توثيق الاستجابة وخطة الزيارة التالية. '.repeat(110)):`متابعة تقويم تجريبية ${index+1}`,upper_arch_note:`مراجعة الفك العلوي ${index+1}`,lower_arch_note:`مراجعة الفك السفلي ${index+1}`,patient_instructions:'تعليمات نظافة وتجربة الالتزام بالمطاط',next_step_note:'إعادة تقييم الحركة في المتابعة القادمة',status:'FINALIZED',version:1,finalized_at:ended,created_at:started})
    if(index===5)await db('orthodontic_note_addenda').insert({clinic_id:clinic.id,note_id:noteId,clarification:'إضافة لاحقة تجريبية توضح المقاس المستخدم دون استبدال الملاحظة الأصلية.',reason:'تصحيح توثيقي تجريبي',author_user_id:doctor.user_id,author_doctor_id:doctor.id,created_at:new Date(ended.getTime()+86400000)})
    visits.push({appointmentId,visitId})
  }
  await db('patient_health_intakes').insert({clinic_id:clinic.id,patient_id:patientId,appointment_id:visits[0].appointmentId,visit_id:visits[0].visitId,complaint:'إفادة مريض تجريبية عن ألم متقطع',change_status:'FIRST_VISIT',questionnaire:JSON.stringify({allergyReported:true}),source:'PATIENT_REPORTED',review_state:'DOCTOR_CONFIRMED',captured_by:owner.id,captured_at:'2025-01-15T08:30:00Z',reviewed_by:doctor.user_id,reviewed_at:'2025-01-15T09:00:00Z',official_medical_history_version:1})
  await db('dental_chart_events').insert({clinic_id:clinic.id,patient_id:patientId,tooth_number:32,event_type:'FINDING',condition:'IMPLANT',surfaces:[],notes:'ملاحظة تجريبية على السن 32',visit_id:visits[0].visitId,recorded_by:doctor.user_id,recorded_at:'2025-01-15T09:15:00Z'})
  const planNote='خطة علاج تجريبية خاصة بفرع المستندات';const[plan]=await db('treatment_plans').insert({clinic_id:clinic.id,patient_id:patientId,doctor_id:doctor.id,source_visit_id:visits[0].visitId,status:'IN_PROGRESS',notes:planNote,version:1,created_by:doctor.user_id}).returning('*');await db('treatment_plan_items').insert({clinic_id:clinic.id,treatment_plan_id:plan.id,service_id:services[0].id,description:'علاج تجريبي مخطط للسن 32',sequence:1,status:'PROPOSED',tooth_number:32,surfaces:[],priority:'NORMAL',estimated_cost:'2000.00',approval_status:'APPROVED',execution_status:'PLANNED'})
  const lineId=randomUUID();await db('visit_service_lines').insert({id:lineId,clinic_id:clinic.id,visit_id:visits[0].visitId,service_id:services[0].id,service_name_snapshot:'خدمة تجريبية موثقة',reference_price:'2000.00',actual_charge:'2000.00',tooth_numbers:[32],surfaces:[]})
  await db('charges').insert({clinic_id:clinic.id,patient_id:patientId,visit_id:visits[0].visitId,service_line_id:lineId,doctor_id:doctor.id,service_id:services[0].id,service_name_snapshot:'خدمة تجريبية موثقة',amount:'2000.00',finalized_at:'2026-10-15T09:00:00Z',source:'PERFORMED_SERVICE'})
  await db('cash_days').insert({clinic_id:clinic.id,branch_id:branch.id,business_date:'2026-10-15',opening_cash:'0.00',status:'OPEN',version:1,opened_by:owner.id,opened_at:'2026-10-15T08:00:00Z'})
  return{databaseName,clinicId:clinic.id,branchId:branch.id,safeBranchId,ownerUserId:owner.id,recoveryOwnerUsername,receptionUserId:reception.id,patientId,draftPatientId,caseId,draftCaseId,agreementId,agreementVersionOneId,draftAgreementId,planNote,serviceIds:services.map((row)=>row.id)}
}

async function financialCounts(db,patientId){const tables=['charges','payments','payment_reversals','refunds','patient_credits','patient_credit_applications','orthodontic_agreement_obligations','orthodontic_due_date_amendments'];const result={};for(const table of tables){let query=db(table);if(['payment_reversals'].includes(table))query=query.whereIn('payment_id',db('payments').select('id').where({patient_id:patientId}));else if(table==='patient_credit_applications')query=query.where({patient_id:patientId});else if(table==='orthodontic_agreement_obligations')query=query.whereIn('agreement_id',db('orthodontic_financial_agreements').select('id').where({patient_id:patientId}));else if(table==='orthodontic_due_date_amendments')query=query.whereIn('obligation_id',db('orthodontic_agreement_obligations').select('id').whereIn('agreement_id',db('orthodontic_financial_agreements').select('id').where({patient_id:patientId})));else query=query.where({patient_id:patientId});result[table]=Number((await query.count({count:'*'}).first()).count)}return result}
function dateOnly(value){return value instanceof Date?`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`:String(value).slice(0,10)}
function moneyMinor(value){const match=String(value).match(/^(\d+)(?:\.(\d{1,2}))?$/);if(!match)throw new Error('Document gate received invalid canonical money');return BigInt(match[1])*100n+BigInt((match[2]??'').padEnd(2,'0'))}
async function assertDateAmendmentPersistence(db,patientId){
  const amendment=await db('orthodontic_due_date_amendments').where({idempotency_key:'documents-gate-date-amendment'}).first()
  if(!amendment||amendment.status!=='APPROVED'||dateOnly(amendment.original_due_date)!=='2027-01-15'||dateOnly(amendment.proposed_due_date)!=='2027-03-20')throw new Error('Document gate due-date amendment persistence mismatch')
  const obligation=await db('orthodontic_agreement_obligations as obligation').select('obligation.amount','obligation.due_date','charge.id as charge_id','balance.net_paid','balance.outstanding_amount','agreement.current_version').join('orthodontic_financial_agreements as agreement','agreement.id','obligation.agreement_id').join('charges as charge','charge.agreement_obligation_id','obligation.id').join('charge_financial_balances as balance','balance.id','charge.id').where({'obligation.id':amendment.obligation_id,'obligation.patient_id':patientId}).first()
  if(!obligation||moneyMinor(obligation.amount)!==50000n||dateOnly(obligation.due_date)!=='2027-01-15'||moneyMinor(obligation.net_paid)!==0n||moneyMinor(obligation.outstanding_amount)!==50000n||Number(obligation.current_version)!==2)throw new Error('Document gate obligation history or balance changed unexpectedly')
  const [paymentAllocations,creditAllocations]=await Promise.all([db('payment_allocations').where({charge_id:obligation.charge_id}).count({count:'*'}).first(),db('patient_credit_application_allocations').where({charge_id:obligation.charge_id}).count({count:'*'}).first()])
  if(Number(paymentAllocations.count)!==0||Number(creditAllocations.count)!==0)throw new Error('Document gate amendment target received an unexpected allocation')
}

async function main(){
  if(process.env.NODE_ENV==='production')throw new Error('Document gate cannot run in production')
  if(process.env.ALLOW_TEST_DB_RESET!=='true')throw new Error('Set ALLOW_TEST_DB_RESET=true to run the isolated document gate')
  const databaseName=`class_dent_documents_${Date.now()}_${randomBytes(4).toString('hex')}_test`,tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'class-dent-documents-')),storageRoot=path.join(tempRoot,'private-storage'),backupRoot=path.join(tempRoot,'private-storage-backup')
  const requireRealClamAv=process.env.REQUIRE_REAL_CLAMAV==='true'
  if(requireRealClamAv&&(!process.env.CLAMAV_BINARY||!process.env.CLAMAV_DATABASE_DIRECTORY))throw new Error('Real ClamAV gate requires CLAMAV_BINARY and CLAMAV_DATABASE_DIRECTORY')
  const scannerFixture=requireRealClamAv?null:prepareTestMalwareScanner(tempRoot)
  await fs.mkdir(outputDir,{recursive:true});for(const filename of expectedPdfs)await fs.unlink(path.join(outputDir,filename)).catch(()=>undefined)
  const baseEnvironment={...process.env,NODE_ENV:'test',RUN_DB_INTEGRATION:'true',ALLOW_TEST_DB_RESET:'true',DB_NAME:databaseName,TEST_DATABASE_NAME:databaseName,PORT:String(apiPort),JWT_ACCESS_SECRET:'synthetic-document-access-secret-32-characters',JWT_REFRESH_SECRET:'synthetic-document-refresh-secret-32-characters',JWT_ACCESS_TTL:'15m',JWT_REFRESH_TTL_DAYS:'7',DEV_OWNER_PASSWORD:'SyntheticOwnerPassword1!',DEV_RECEPTION_PASSWORD:'SyntheticReceptionPassword1!',DEV_TEAM_PASSWORD:'SyntheticTeamPassword1!',PRIVATE_STORAGE_ROOT:storageRoot,PRIVATE_UPLOAD_MAX_BYTES:String(20*1024*1024),ALLOW_UNSCANNED_DOCUMENT_UPLOADS:'false',CLAMAV_BINARY:requireRealClamAv?process.env.CLAMAV_BINARY:scannerFixture.binary,CLAMAV_DATABASE_DIRECTORY:requireRealClamAv?process.env.CLAMAV_DATABASE_DIRECTORY:scannerFixture.signatures}
  assertSafeTestDatabase(baseEnvironment)
  const admin=new Client({...baseConfig.connection,database:process.env.DB_MAINTENANCE_NAME||'postgres'});let db,backend,frontend,created=false
  try{
    await admin.connect();await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);created=true
    db=knexFactory({...baseConfig,connection:{...baseConfig.connection,database:databaseName},pool:{min:0,max:4}});await db.migrate.latest();Object.assign(process.env,baseEnvironment);await db.seed.run()
    const fixture=await seedFixture(db,databaseName),environment={...baseEnvironment,FULLSTACK_BASE_URL:`http://127.0.0.1:${webPort}`,FULLSTACK_FIXTURE:JSON.stringify(fixture),DOCUMENT_PDF_OUTPUT:outputDir}
    frontend=start('npm',['exec','--','vite','--host','127.0.0.1','--port',String(webPort)],{cwd:frontendRoot,env:{...environment,VITE_API_PROXY_TARGET:`http://127.0.0.1:${apiPort}`}})
    backend=start('npm',['exec','--','tsx','src/server.ts'],{cwd:backendRoot,env:{...environment,TEST_NOW_ISO:'2026-10-15T09:00:00.000Z'}});await Promise.all([waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`),waitFor(`http://127.0.0.1:${webPort}/login`)])
    await runPlaywright({...environment,FULLSTACK_PHASE:'INITIAL'});await assertDateAmendmentPersistence(db,fixture.patientId);await stop(backend);backend=undefined
    const availableBefore=await db('patient_attachments').where({patient_id:fixture.patientId,availability_status:'AVAILABLE'});if(availableBefore.length!==3)throw new Error('Expected exactly three available private attachments')
    if(requireRealClamAv){const quarantined=await db('patient_attachments').where({patient_id:fixture.patientId,availability_status:'QUARANTINED',failure_code:'DOCUMENT_MALWARE_DETECTED'});if(quarantined.length!==1)throw new Error('Real ClamAV gate expected exactly one EICAR quarantine')}
    for(const attachment of availableBefore){const bytes=await fs.readFile(path.join(storageRoot,'objects',attachment.storage_key));if(createHash('sha256').update(bytes).digest('hex')!==attachment.sha256_checksum)throw new Error(`Private object failed before backup: ${attachment.category}`)}
    await fs.cp(storageRoot,backupRoot,{recursive:true});await fs.rm(storageRoot,{recursive:true});await fs.cp(backupRoot,storageRoot,{recursive:true})
    for(const attachment of availableBefore){const bytes=await fs.readFile(path.join(storageRoot,'objects',attachment.storage_key));if(createHash('sha256').update(bytes).digest('hex')!==attachment.sha256_checksum)throw new Error(`Private object failed after restore: ${attachment.category}`)}
    const financialBefore=await financialCounts(db,fixture.patientId)
    backend=start('npm',['exec','--','tsx','src/server.ts'],{cwd:backendRoot,env:{...environment,TEST_NOW_ISO:'2026-10-15T09:00:00.000Z'}});await waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`);await runPlaywright({...environment,FULLSTACK_PHASE:'VERIFY'})
    const financialAfter=await financialCounts(db,fixture.patientId);if(JSON.stringify(financialAfter)!==JSON.stringify(financialBefore))throw new Error('Printing changed canonical financial rows');await assertDateAmendmentPersistence(db,fixture.patientId)
    const signed=await db('patient_attachments').where({patient_id:fixture.patientId,category:'SIGNED_AGREEMENT',availability_status:'AVAILABLE'}).first(),version=await db('orthodontic_agreement_versions').where({id:signed.agreement_version_id}).first();if(Number(version.version)!==1)throw new Error('Signed file lost its exact agreement-version binding')
    for(const filename of expectedPdfs){const bytes=await fs.readFile(path.join(outputDir,filename));if(bytes.subarray(0,5).toString()!=='%PDF-'||bytes.length<10000)throw new Error(`Invalid rendered PDF: ${filename}`)}
    for(const attachment of availableBefore){const stored=await fs.readFile(path.join(storageRoot,'objects',attachment.storage_key));if(createHash('sha256').update(stored).digest('hex')!==attachment.sha256_checksum)throw new Error(`Restored private object checksum mismatch: ${attachment.category}`)}
    console.log(`Document full-stack gate passed: privateFiles=${availableBefore.length}, pdfs=${expectedPdfs.length}, financialRowsUnchanged=true, signedAgreementVersion=1`)
  }finally{
    await stop(backend);await stop(frontend);if(db)await db.destroy();if(created){await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',[databaseName]);await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`)}await admin.end().catch(()=>undefined);await fs.rm(tempRoot,{recursive:true,force:true})
  }
}

main().catch((error)=>{console.error(error instanceof Error?error.message:'Document gate failed');process.exitCode=1})
