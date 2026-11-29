import { readdirSync } from 'node:fs';

// Independently enumerate the inputs. Tests compare these with runner reports
// and PostgreSQL's ledger, without using the runner's migration discovery.
export const repoMigrationFiles = readdirSync(new URL('../../db/migrations/', import.meta.url))
  .filter((filename) => filename.endsWith('.sql'))
  .sort();
