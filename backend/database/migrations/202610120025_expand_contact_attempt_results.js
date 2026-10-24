/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE contact_attempts DROP CONSTRAINT contact_attempts_result_check;
    ALTER TABLE contact_attempts ADD CONSTRAINT contact_attempts_result_check
      CHECK (result IN (
        'CONTACTED', 'NO_ANSWER', 'BUSY', 'CALL_BACK_LATER', 'DECLINED', 'BOOKED',
        'CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCEL_REQUESTED'
      ));
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const unsupported = await knex('contact_attempts')
    .whereIn('result', ['CONFIRMED', 'RESCHEDULE_REQUESTED', 'CANCEL_REQUESTED'])
    .first('id');
  if (unsupported) throw new Error('Cannot restore the old contact-attempt result constraint while newer results exist');
  await knex.raw(`
    ALTER TABLE contact_attempts DROP CONSTRAINT contact_attempts_result_check;
    ALTER TABLE contact_attempts ADD CONSTRAINT contact_attempts_result_check
      CHECK (result IN ('CONTACTED','NO_ANSWER','BUSY','CALL_BACK_LATER','DECLINED','BOOKED'));
  `);
};
