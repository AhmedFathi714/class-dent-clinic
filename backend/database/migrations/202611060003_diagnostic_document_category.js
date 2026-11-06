exports.up = async function up(knex) {
  await knex.raw('alter table patient_attachments drop constraint patient_attachments_category_check')
  await knex.raw("alter table patient_attachments add constraint patient_attachments_category_check check (category in ('RADIOGRAPH','DIAGNOSTIC_IMAGE','PRESCRIPTION','CLINICAL_PHOTO','PATIENT_DOCUMENT','SIGNED_AGREEMENT','ADMINISTRATIVE_OTHER'))")
}

exports.down = async function down(knex) {
  await knex.raw('alter table patient_attachments drop constraint patient_attachments_category_check')
  await knex.raw("alter table patient_attachments add constraint patient_attachments_category_check check (category in ('RADIOGRAPH','PRESCRIPTION','CLINICAL_PHOTO','PATIENT_DOCUMENT','SIGNED_AGREEMENT','ADMINISTRATIVE_OTHER'))")
}
