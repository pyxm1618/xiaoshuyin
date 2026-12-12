import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Data request migration boundary', () => {
  it('declares one exact intake table with forced RLS and no raw source column', () => {
    const migration = readFileSync(new URL('../../db/migrations/089_data_rights_request_intake.sql', import.meta.url), 'utf8');
    expect([...migration.matchAll(/CREATE TABLE ([^(\s]+)\s*\(/g)].map(match => match[1]))
      .toEqual(['public.data_requests']);
    expect(migration).toContain('ALTER TABLE public.data_requests FORCE ROW LEVEL SECURITY');
    expect(migration.match(/CREATE TABLE public\.data_requests \([\s\S]*?\n\);/)?.[0]).not.toMatch(/(content|body|raw_text)\s+(text|jsonb)/i);
  });
});
