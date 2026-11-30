import pg from 'pg';

const url = process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_PROVISIONING_DATABASE_URL;
const action = process.argv[2];
const keyId = process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID;
const secret = process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_KEY;
const acceptUntil = process.env.PROFESSIONAL_KNOWLEDGE_COMMIT_ACCEPT_UNTIL;

if (!url || !/^[a-zA-Z0-9_-]{1,64}$/.test(keyId ?? '') ||
    !['install', 'retire'].includes(action) ||
    (action === 'install' && !/^[a-f0-9]{64}$/.test(secret ?? '')) ||
    (action === 'retire' && (!acceptUntil || !Number.isFinite(Date.parse(acceptUntil))))) {
  console.error('Invalid professional knowledge commit provisioning configuration.');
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
          'INSERT INTO app.professional_knowledge_commit_keys (key_id, secret) VALUES ($1, $2)',
          [keyId, Buffer.from(secret, 'hex')]
        )
      : await client.query(
          `UPDATE app.professional_knowledge_commit_keys
              SET accept_until = $2::timestamptz
            WHERE key_id = $1
              AND (accept_until IS NULL OR $2::timestamptz <= accept_until)`,
          [keyId, acceptUntil]
        );
    if (rowCount !== 1) throw new Error('Unexpected key provisioning row count');
    await client.query('COMMIT');
    console.log('Professional knowledge commit key configuration applied.');
  } catch {
    console.error('Professional knowledge commit key configuration failed.');
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
