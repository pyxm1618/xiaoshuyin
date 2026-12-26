import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { signToken } from '../../apps/server/api/src/auth/session-token.js';
import { buildApp } from '../../apps/server/api/src/app.js';
import { hashProfessionalKnowledgeContent, hashProfessionalKnowledgeSourceSet } from '../../packages/domain/src/index.js';
import { createKnowledgeCandidate, editKnowledgeCandidate } from '../../apps/server/api/src/services/professional-knowledge.js';
import { createAdminPool } from '../setup/db.js';
import { createGoalResponsibilityTestDatabase } from '../setup/goal-responsibility-database.js';
const path = '/api/v1/staff/professional-knowledge/candidates';
// The authorized list sees all candidates, including deliberately inconsistent
// legacy fixtures in other suites. Give this integrity contract its own
// migrated database; do not filter or alter those fixtures or product rows.
let closeDatabase: (() => Promise<void>) | undefined;
let admin: pg.Pool, pool: pg.Pool;
const scope = { product: 'V1' as const, sceneCode: 'DIGITAL_USE', scenePackageVersion: 'v-test', stages: ['ASSESSMENT'], ageBands: ['MINOR_14_17'] as const, applicability: ['test'], exclusions: [], riskLevels: ['LOW'] as const, locale: 'zh-CN' };
const sent = 'PRIVATE-NOT-FOR-DISCLOSURE';
const source = (i: number) => ({ sourceRef: sent + i, sourceVersion: '1', sourceHash: '1'.repeat(64), locator: sent, metadata: { test: sent } });
const content = { body: sent };
let app: Awaited<ReturnType<typeof buildApp>>, base: string;
async function login() {
    const r = await fetch(base + '/api/v1/auth/wechat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'ops17_' + randomUUID() }) });
    expect(r.status).toBe(200);
    const b = await r.json() as {
        sessionToken: string;
        accountId: string;
        person: {
            id: string;
        };
    };
    return { token: b.sessionToken, accountId: b.accountId, personId: b.person.id };
}
type Actor = Awaited<ReturnType<typeof login>>;
type Item = {
    knowledgeId: string;
    versionId: string;
    semanticVersion: string;
    revision: number;
    reviewState: 'PENDING' | 'NEEDS_REVIEW';
    updatedAt: string;
    sourceCount: number;
};
type Page = {
    reviewEligibility: 'NOT_ASSESSED';
    items: Item[];
    nextAfter: string | null;
};
const readPage = async (t: string, q = '') => { const r = await get(t, q); expect(r.status).toBe(200); return await r.json() as Page; };
async function all(t: string) {
    const items: Item[] = [];
    let cursor: string | null = null;
    do {
        const page: Page = await readPage(t, cursor ? '?after=' + cursor : '');
        expect(page.items.length).toBeLessThanOrEqual(20);
        if (page.nextAfter) {
            expect(page.items.length).toBe(20);
            expect(page.nextAfter).toBe(page.items.at(-1)?.versionId);
            expect(page.nextAfter > (cursor ?? '')).toBe(true);
        }
        items.push(...page.items);
        cursor = page.nextAfter;
    } while (cursor !== null);
    expect(items.map(i => i.versionId)).toEqual([...new Set(items.map(i => i.versionId))].sort());
    return items;
}
async function waitForBlocked(blocker: number) {
    for (let i = 0; i < 180; i++) {
        const r = await admin.query('select pid from pg_stat_activity where $1=ANY(pg_blocking_pids(pid))', [blocker]);
        if (r.rows.length)
            return Number(r.rows[0].pid);
        await new Promise(r => setTimeout(r, 15));
    }
    throw new Error('Expected a real database wait before proceeding');
}
async function revoke(id: string, by: string) {
    await admin.query('update staff_assignments set revoked_at=clock_timestamp(),revoked_by_account_id=$2 where id=$1', [id, by]);
}
async function rejected(code: number, t?: string, q = '') {
    const r = await get(t, q);
    expect(r.status).toBe(code);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const json = await r.json();
    expect(json).not.toHaveProperty('items');
    expect(JSON.stringify(json)).not.toContain(sent);
}
async function grant(a: Actor, cap = 'PROFESSIONAL_REVIEW', until: Date | null = null) {
    const r = await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_until) values($1,$2,$3,'GLOBAL',$1,$4) returning id", [a.accountId, a.personId, cap, until]);
    return r.rows[0].id as string;
}
const get = (token?: string, q = '') => fetch(base + path + q, { headers: token ? { authorization: 'Bearer ' + token } : {} });
// Select a cursor immediately preceding the synthetic fixture, so it is on
// the requested page even when the existing test database has many candidates.
async function beforeCandidate(id: string) {
    const { rows } = await admin.query("select id from professional_knowledge_versions where lifecycle_status='CANDIDATE' and review_state in ('PENDING','NEEDS_REVIEW') and id<$1::uuid order by id desc limit 1", [id]);
    return rows[0] ? '?after=' + rows[0].id : '';
}
let a: Actor, g: string, v: {
    knowledgeId: string;
    versionId: string;
    revision: number;
};
const newCandidate = (a: Actor, g: string, sources = [source(1), source(2)]) => createKnowledgeCandidate({ pool, accountId: a.accountId, personId: a.personId, assignmentId: g, idempotencyKey: randomUUID(), candidate: { knowledgeKey: 'ops17-' + randomUUID(), semanticVersion: '1.0.1', content, contentHash: hashProfessionalKnowledgeContent(content), sources, sourceSetHash: hashProfessionalKnowledgeSourceSet(sources), scope } });
beforeAll(async () => {
    closeDatabase = await createGoalResponsibilityTestDatabase();
    admin = createAdminPool();
    pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    app = await buildApp();
    base = await app.listen({ host: '127.0.0.1', port: 0 });
    a = await login();
    g = await grant(a);
    v = await newCandidate(a, g);
});
afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.end();
    await closeDatabase?.();
});
describe('Staff professional knowledge candidate administrative list', () => {
    it('reads actual stored metadata using an authenticated HTTP session, without qualification or source disclosure', async () => {
        const r = await get(a.token);
        expect(r.status).toBe(200);
        const b = await r.json() as Page;
        expect(Object.keys(b).sort()).toEqual(['items', 'nextAfter', 'reviewEligibility']);
        const item = (await all(a.token)).find(x => x.versionId === v.versionId);
        expect(item).toEqual({ knowledgeId: v.knowledgeId, versionId: v.versionId, semanticVersion: '1.0.1', revision: 1, reviewState: 'PENDING', sourceCount: 2, updatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) });
        expect(b.reviewEligibility).toBe('NOT_ASSESSED');
        expect(JSON.stringify(b)).not.toContain(sent);
    });
    it('uses the current effective 017 snapshot, not the latest ever or cumulative source count', async () => {
        await admin.query("update professional_knowledge_versions set revision=2,review_state='NEEDS_REVIEW' where id=$1", [v.versionId]);
        // A higher (not current) snapshot must not alter the row at revision 2.
        await admin.query("insert into professional_knowledge_sources(knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash) values($1,20,1,$2,'1',$3)", [v.versionId, sent + 'future', 'a'.repeat(64)]);
        const find = async () => (await all(a.token)).find(i => i.versionId === v.versionId);
        expect(await find()).toMatchObject({ revision: 2, reviewState: 'NEEDS_REVIEW', sourceCount: 2 });
        const changed = [source(9)];
        await editKnowledgeCandidate({ pool, accountId: a.accountId, personId: a.personId, assignmentId: g, idempotencyKey: randomUUID(), versionId: v.versionId, expectedRevision: 2, content, contentHash: hashProfessionalKnowledgeContent(content), sources: changed, sourceSetHash: hashProfessionalKnowledgeSourceSet(changed), scope });
        expect(await find()).toMatchObject({ revision: 3, sourceCount: 1 });
    });
    it('returns an empty authorized upper page, exact twenty plus real lookahead, and no content, even across same-version ties', async () => {
        const expected = new Set<string>();
        for (let i = 0; i < 21; i++)
            expected.add((await newCandidate(a, g)).versionId);
        // A legitimately empty source snapshot must be created through the original 017 command.
        const empty = await newCandidate(a, g, []);
        const got = await all(a.token);
        expect(got.filter(x => expected.has(x.versionId))).toHaveLength(21);
        for (const count of [1, 20]) {
            const anchor = got[got.length - count - 1]!;
            const tail = await readPage(a.token, '?after=' + anchor.versionId);
            expect(tail.items.map(x => x.versionId)).toEqual(got.slice(-count).map(x => x.versionId));
            expect(tail.nextAfter).toBeNull();
        }
        expect(JSON.stringify(got)).not.toContain(sent);
        for (const field of ['content', 'knowledgeKey', 'sourceRef', 'accountId', 'personId', 'qualification', 'approval']) {
            expect(got.some(row => field in row)).toBe(false);
        }
        expect(got.find(x => x.versionId === empty.versionId)?.sourceCount).toBe(0);
        expect(await readPage(a.token, '?after=' + got.at(-1)!.versionId)).toEqual({ reviewEligibility: 'NOT_ASSESSED', items: [], nextAfter: null });
        // Changing real lifecycle/review status takes a synthetic candidate off the list.
        await admin.query("update professional_knowledge_versions set review_state='CURRENT',revision=revision+1 where id=$1", [empty.versionId]);
        const [published] = expected;
        await admin.query("update professional_knowledge_versions set lifecycle_status='PUBLISHED',review_state='PENDING',released_at=clock_timestamp(),effective_from=clock_timestamp(),revision=revision+1 where id=$1", [published]);
        const ids = (await all(a.token)).map(x => x.versionId);
        expect(ids).not.toContain(empty.versionId);
        expect(ids).not.toContain(published);
    });
    it('reports a contradictory nonempty source digest without effective registrations as a generic error', async () => {
        const contradictory = await newCandidate(a, g, []);
        // Synthetic-only inconsistent fixture: original 017 writer cannot commit this pair.
        // A future source still cannot count as the current effective snapshot.
        await admin.query("insert into professional_knowledge_sources(knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash) values($1,20,1,$2,'1',$3)", [contradictory.versionId, sent + 'future', 'a'.repeat(64)]);
        const digest = hashProfessionalKnowledgeSourceSet([source(1), source(2)]);
        await admin.query('update professional_knowledge_versions set source_set_hash=$2,revision=revision+1 where id=$1', [contradictory.versionId, digest]);
        try {
            const r = await get(a.token, await beforeCandidate(contradictory.versionId));
            expect(r.status).toBe(500);
            expect(r.headers.get('cache-control')).toBe('private, no-store');
            const b = await r.json();
            expect(b).not.toHaveProperty('items');
            expect(JSON.stringify(b)).not.toContain(digest);
            expect(JSON.stringify(b)).not.toContain(sent);
        } finally {
            // Preserve the original synthetic history while excluding the bad fixture from later cases.
            await admin.query("update professional_knowledge_versions set review_state='CURRENT',revision=revision+1 where id=$1", [contradictory.versionId]);
        }
    });
    it('reports an empty source digest with actual effective registrations as a generic error', async () => {
        for (const inherited of [false, true]) {
            const contradictory = await newCandidate(a, g, []);
            const digest = hashProfessionalKnowledgeSourceSet([]);
            await admin.query("insert into professional_knowledge_sources(knowledge_version_id,knowledge_revision,ordinal,source_ref,source_version,source_hash) values($1,1,1,$2,'1',$3)", [contradictory.versionId, sent + 'inconsistent', 'a'.repeat(64)]);
            if (inherited) await admin.query("update professional_knowledge_versions set revision=revision+1 where id=$1", [contradictory.versionId]);
            try {
                const r = await get(a.token, await beforeCandidate(contradictory.versionId));
                expect(r.status).toBe(500);
                expect(r.headers.get('cache-control')).toBe('private, no-store');
                const b = await r.json();
                expect(b).not.toHaveProperty('items');
                expect(JSON.stringify(b)).not.toContain(digest);
                expect(JSON.stringify(b)).not.toContain(sent);
            } finally {
                await admin.query("update professional_knowledge_versions set review_state='CURRENT',revision=revision+1 where id=$1", [contradictory.versionId]);
            }
        }
    });
    it('preserves native domain behavior when editing a previously nonempty candidate to an empty source set', async () => {
        const candidate = await newCandidate(a, g);
        const input = { pool, accountId: a.accountId, personId: a.personId, assignmentId: g, idempotencyKey: randomUUID(), versionId: candidate.versionId, expectedRevision: 1, content, contentHash: hashProfessionalKnowledgeContent(content), sources: [], sourceSetHash: hashProfessionalKnowledgeSourceSet([]), scope };
        // 017 writes and reads back in one transaction. Under the current max <= revision
        // semantics the prior nonempty source snapshot conflicts with a new empty digest,
        // so the real domain command rejects the edit and preserves the old row.
        await expect(editKnowledgeCandidate(input)).rejects.toMatchObject({ code: 'PROFESSIONAL_KNOWLEDGE_CONTRACT_INVALID', issues: ['SOURCE_SET_HASH_INVALID'] });
        expect((await all(a.token)).find(i => i.versionId === candidate.versionId)).toMatchObject({ revision: 1, sourceCount: 2 });
        // The empty snapshot itself is allowed through the real writer and remains a valid
        // empty snapshot after an otherwise legitimate status-only revision.
        const empty = await newCandidate(a, g, []);
        await admin.query("update professional_knowledge_versions set revision=2,review_state='NEEDS_REVIEW' where id=$1", [empty.versionId]);
        expect((await all(a.token)).find(i => i.versionId === empty.versionId)).toMatchObject({ revision: 2, reviewState: 'NEEDS_REVIEW', sourceCount: 0 });
    });
    it('strictly rejects malformed, repeated and unrecognized query parameters', async () => {
        for (const q of ['?after=', '?after=no', '?after=' + g + '&after=' + g, '?limit=1', '?actor=' + a.accountId, '?scope=GLOBAL', '?assignment=' + g])
            await rejected(422, a.token, q);
    });
    it('separates authentication, global staff capability and family membership; every next page rechecks grants', async () => {
        await rejected(401);
        const ordinary = await login();
        await rejected(403, ordinary.token);
        const family = await fetch(base + '/api/v1/families', { method: 'POST', headers: { authorization: 'Bearer ' + ordinary.token, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify({ displayName: 'synthetic family', creator: { ageBand: 'ADULT', ageBandSource: 'SELF_STATEMENT' } }) });
        expect(family.status).toBe(201);
        await rejected(403, ordinary.token);
        const familyId = (await family.json()).id, caseCreation = await fetch(base + '/api/v1/cases', { method: 'POST', headers: { authorization: 'Bearer ' + ordinary.token, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: '{}' });
        expect(caseCreation.status).toBe(201);
        const caseId = (await caseCreation.json()).id;
        const scoped = await login(), parentGrant = await grant(scoped);
        await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,family_id,case_id,capability_grant_id) values($1,$2,'PROFESSIONAL_REVIEW','CASE',$1,$3,$4,$5)", [scoped.accountId, scoped.personId, familyId, caseId, parentGrant]);
        await revoke(parentGrant, a.accountId);
        await rejected(403, scoped.token);
        const wrong = await login();
        await grant(wrong, 'SERVICE_CONTROL');
        await rejected(403, wrong.token);
        const later = await login();
        await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from) values($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,clock_timestamp()+interval '1 hour')", [later.accountId, later.personId]);
        await rejected(403, later.token);
        const old = await login();
        const clock = await admin.query("select now()-interval '2 hours' as start,now()-interval '1 hour' as stop");
        await admin.query("insert into staff_assignments(account_id,person_id,capability,scope_type,granted_by_account_id,valid_from,valid_until) values($1,$2,'PROFESSIONAL_REVIEW','GLOBAL',$1,$3,$4)", [old.accountId, old.personId, clock.rows[0].start, clock.rows[0].stop]);
        await rejected(403, old.token);
        const other = await login();
        const otherGrant = await grant(other);
        expect((await all(other.token)).some(x => x.versionId === v.versionId)).toBe(true);
        await revoke(otherGrant, a.accountId);
        await rejected(403, other.token, '?after=' + v.versionId);
        const disabled = await login();
        await grant(disabled);
        await admin.query("update accounts set status='DISABLED' where id=$1", [disabled.accountId]);
        await rejected(401, disabled.token);
        const stale = await login();
        await grant(stale);
        await admin.query("update accounts set session_epoch=session_epoch+1 where id=$1", [stale.accountId]);
        await rejected(401, stale.token);
    });
    it('uses real locks: revocation already holding the authority lock wins before disclosure', async () => {
        const reader = await login();
        const id = await grant(reader), block = await admin.connect();
        try {
            await block.query('begin');
            const { rows } = await block.query("select pg_backend_pid() as pid");
            await block.query('update staff_assignments set revoked_at=clock_timestamp(),revoked_by_account_id=$2 where id=$1', [id, a.accountId]);
            const pending = get(reader.token);
            await waitForBlocked(rows[0].pid);
            await block.query('commit');
            expect((await pending).status).toBe(403);
        }
        finally {
            await block.query('rollback');
            block.release();
        }
    });
    it('checks session and grant clocks again after a blocked read, and holds authority during the accepted read', async () => {
        // The table lock is a synthetic scheduling barrier only, not a change to grants or rows.
        for (const expiry of ['grant', 'session', 'neither']) {
            const reader = await login();
            const expiryMs = Date.now() + 1500;
            const id = await grant(reader, 'PROFESSIONAL_REVIEW', expiry === 'grant' ? new Date(expiryMs) : null);
            const token = expiry === 'session' ? signToken({ accountId: reader.accountId, epoch: (await admin.query('select session_epoch from accounts where id=$1', [reader.accountId])).rows[0].session_epoch, exp: expiryMs / 1000 }, process.env['SESSION_SECRET']!) : reader.token;
            const block = await admin.connect();
            try {
                await block.query('begin');
                const { rows } = await block.query('select pg_backend_pid() as pid');
                await block.query('lock table professional_knowledge_sources in access exclusive mode');
                const pending = get(token);
                const readerPid = await waitForBlocked(rows[0].pid);
                const revocation = expiry === 'neither' ? revoke(id, a.accountId) : null;
                if (revocation)
                    await waitForBlocked(readerPid);
                else
                    await new Promise(r => setTimeout(r, Math.max(0, expiryMs - Date.now() + 15)));
                await block.query('commit');
                expect((await pending).status).toBe(expiry === 'grant' ? 403 : expiry === 'session' ? 401 : 200);
                if (revocation) {
                    await revocation;
                    await rejected(403, token);
                }
            }
            finally {
                await block.query('rollback');
                block.release();
            }
        }
    });
    it('reports a real database timeout as an error, never an authorized empty page', async () => {
        // Same ordinary DB role and app: only this additional loopback test pool has a short lock timeout.
        const db = new URL(process.env['DATABASE_URL']!);
        db.searchParams.set('options', '-c lock_timeout=150ms');
        const short = await buildApp({ env: { ...process.env, DATABASE_URL: db.href } }), other = await short.listen({ host: '127.0.0.1', port: 0 });
        const blocker = await admin.connect();
        try {
            await blocker.query('begin');
            await blocker.query('lock table professional_knowledge_sources in access exclusive mode');
            const r = await fetch(other + path, { headers: { authorization: 'Bearer ' + a.token } });
            expect(r.status).toBe(500);
            expect(r.headers.get('cache-control')).toBe('private, no-store');
            const b = await r.json();
            expect(b).not.toHaveProperty('items');
            expect(JSON.stringify(b)).not.toMatch(/lock_timeout|professional_knowledge|PRIVATE-NOT-FOR-DISCLOSURE/);
        }
        finally {
            await blocker.query('rollback');
            blocker.release();
            await short.close();
        }
    });
    it('does not write source, candidate, evidence, assignment, audit, or idempotency records', async () => {
        const tables = ['professional_knowledge_versions', 'professional_knowledge_sources', 'professional_knowledge_items', 'professional_knowledge_review_evidence', 'professional_knowledge_approval_evidence', 'staff_assignments', 'business_audit_events', 'idempotency_keys'];
        const snapshot = () => Promise.all(tables.map(async (table) => (await admin.query(`select count(*)::text as n, md5(coalesce(string_agg(md5(to_jsonb(t)::text),',' order by md5(to_jsonb(t)::text)),'')) as fingerprint from ${table} t`)).rows[0]));
        const before = await snapshot();
        await all(a.token);
        expect(await snapshot()).toEqual(before);
    });
});
