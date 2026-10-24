exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE appointment_history
      DROP CONSTRAINT appointment_history_event_check;

    ALTER TABLE appointment_history
      ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN (
        'CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING',
        'LEFT_BEFORE_SEEN','VISIT_STARTED','VISIT_SENT_TO_CASHIER',
        'CASHIER_PAYMENT_CONFIRMED','VISIT_RETURNED_FROM_CASHIER',
        'VISIT_COMPLETED','VISIT_INTERRUPTED','OUTCOME_CORRECTED','CHECKOUT_COMPLETED'
      ));
  `);
};

exports.down = async function down(knex) {
  await knex.raw(`
    ALTER TABLE appointment_history
      DROP CONSTRAINT appointment_history_event_check;

    ALTER TABLE appointment_history
      ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN (
        'CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING',
        'LEFT_BEFORE_SEEN','VISIT_STARTED','VISIT_COMPLETED','VISIT_INTERRUPTED',
        'OUTCOME_CORRECTED','CHECKOUT_COMPLETED'
      ));
  `);
};
