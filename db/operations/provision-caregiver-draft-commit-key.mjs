import pg from 'pg';

const url = process.env.CAREGIVER_DRAFT_COMMIT_PROVISIONING_DATABASE_URL;
const action = process.argv[2];
const keyId = process.env.CAREGIVER_DRAFT_COMMIT_KEY_ID;
const secret = process.env.CAREGIVER_DRAFT_COMMIT_KEY;
const acceptUntil = process.env.CAREGIVER_DRAFT_COMMIT_ACCEPT_UNTIL;

if (!url || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId ?? '') ||
    !['install', 'retire'].includes(action) ||
    (action === 'install' && !/^[a-f0-9]{64}$/.test(secret ?? '')) ||
    (action === 'retire' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(acceptUntil ?? '') ||
      !Number.isFinite(Date.parse(acceptUntil))))) {
  console.error('Invalid caregiver draft commit provisioning configuration.');
  process.exitCode = 1;
} else {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    await client.query('BEGIN');
    // Do not expose secret bind values in PostgreSQL statement or error logs.
    const { rows: [logging] } = await client.query(`
      SELECT current_setting('log_parameter_max_length') AS statement_limit,
             current_setting('log_parameter_max_length_on_error') AS error_limit
    `);
    if (logging.statement_limit !== '0') await client.query('SET LOCAL log_parameter_max_length = 0');
    if (logging.error_limit !== '0') await client.query('SET LOCAL log_parameter_max_length_on_error = 0');
    await client.query("SET LOCAL ROLE xiaoshuyin_migrator");
    const { rowCount } = action === 'install'
      ? await client.query(
          'INSERT INTO app.caregiver_draft_commit_keys (key_id, secret) VALUES ($1, $2)',
          [keyId, Buffer.from(secret, 'hex')]
        )
      : await client.query(
          `UPDATE app.caregiver_draft_commit_keys
              SET accept_until = $2::timestamptz
            WHERE key_id = $1
              AND (accept_until IS NULL OR $2::timestamptz <= accept_until)`,
          [keyId, acceptUntil]
        );
    if (rowCount !== 1) throw new Error('Unexpected key provisioning row count');
    await client.query('COMMIT');
    console.log('Caregiver draft commit key configuration applied.');
  } catch {
    console.error('Caregiver draft commit key configuration failed.');
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
