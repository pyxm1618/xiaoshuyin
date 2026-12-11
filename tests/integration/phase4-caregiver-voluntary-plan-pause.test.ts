import { registerCaregiverReviewCompleteFixture } from '../support/caregiver-review-complete-fixture.js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { auth, createFamily, login } from '../setup/api.js';
import { createCase } from '../setup/participation.js';

const fixture = registerCaregiverReviewCompleteFixture();

it('reports no voluntary-pause target for an authenticated Case without a confirmed Plan', async () => {
  const label = randomUUID();
  const caregiver = await login(fixture.api, label);
  const family = await createFamily(fixture.api, caregiver.token, label);
  expect(family.statusCode, family.body).toBe(201);
  const created = await createCase(fixture.api, caregiver.token, label);
  expect(created.statusCode, created.body).toBe(201);
  const path = '/api/v1/cases/' + created.json().id + '/reviews';
  const response = await fixture.request({ url: path + '?view=VOLUNTARY_PAUSE', headers: auth(caregiver.token) });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ view: 'VOLUNTARY_PAUSE', state: 'UNAVAILABLE' });
  expect(response.headers['cache-control']).toBe('private, no-store');
  const legacy = await fixture.request({ url: path, headers: auth(caregiver.token) });
  expect(legacy.statusCode).toBe(422);
});

it('pauses only the confirmed Plan and resumes that same version with a new node and exact replay', async () => {
  const { activeFixture, effects, history, headers, mutate, open, request } = fixture;
  const family = await activeFixture();
  const opened = await open(family);
  const path = `/api/v1/cases/${family.caseId}/reviews?view=VOLUNTARY_PAUSE`;
  const read = () => request({ url: path, headers: auth(family.manager.token) });
  const old = await effects(family);
  const before = await read();
  expect(before.statusCode, before.body).toBe(200);
  expect(before.json()).toMatchObject({ state: 'AVAILABLE', history: [], planStatus: 'ACTIVE',
    target: { operation: 'PAUSE_PLAN', review: { id: opened.review.id, version: 1 } } });
  expect(await effects(family)).toEqual(old);
  const pauseBody = { operation: 'PAUSE_PLAN', planVersionId: family.plan.id, review: { id: opened.review.id, version: 1 } };
  const pauseHeaders = headers(family, opened.review.caseVersion);
  const paused = await mutate(family, pauseBody, pauseHeaders);
  expect(paused.statusCode, paused.body).toBe(200);
  const pause = paused.json();
  expect(pause).toMatchObject({ operation: 'PAUSE_PLAN', planStatus: 'PAUSED', nextAction: 'PAUSE', basis: 'CAREGIVER_CHOICE',
    review: { id: opened.review.id, version: 2 }, caseVersion: opened.review.caseVersion + 1 });
  const afterPause = await effects(family);
  expect(afterPause.kase).toMatchObject({ status: 'OPEN', phase: 'REVIEW', version: pause.caseVersion });
  expect(afterPause.plans).toEqual([{ ...old.plans[0], status: 'PAUSED' }]);
  expect(afterPause.tasks).toEqual(old.tasks.map((task: object) => ({ ...task, state: 'PAUSED' })));
  expect(afterPause.schedules).toEqual(old.schedules);
  expect(afterPause.jobs).toEqual(old.jobs);
  expect((await history(family, true)).json().items).toEqual([opened.review]);
  expect((await read()).json()).toMatchObject({ state: 'AVAILABLE', planStatus: 'PAUSED',
    target: { operation: 'RESUME_PLAN', review: pause.review }, history: [{ pause, resume: null }] });
  expect(await effects(family)).toEqual(afterPause);
  const dueAt = new Date(Date.now() + 8 * 86400000).toISOString();
  const resumeBody = { operation: 'RESUME_PLAN', planVersionId: family.plan.id, review: pause.review, nextReview: { dueAt, timezone: 'Asia/Shanghai' } };
  family.authority.protectiveAvailable = false;
  const noProof = await read();
  expect(noProof.statusCode, noProof.body).toBe(200);
  expect(noProof.json()).toMatchObject({ history: [{ pause, resume: null }], target: null });
  const blocked = await mutate(family, resumeBody, headers(family, pause.caseVersion));
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect(await effects(family)).toEqual(afterPause);
  family.authority.protectiveAvailable = true;
  const resumeHeaders = headers(family, pause.caseVersion);
  const resumed = await mutate(family, resumeBody, resumeHeaders);
  expect(resumed.statusCode, resumed.body).toBe(200);
  const receipt = resumed.json();
  expect(receipt).toMatchObject({ operation: 'RESUME_PLAN', plan: pause.plan, review: pause.review, planStatus: 'ACTIVE',
    caseVersion: pause.caseVersion + 1, nextReview: { revision: 2, timezone: 'Asia/Shanghai' } });
  expect(new Date(receipt.nextReview.dueAt).toISOString()).toBe(dueAt);
  const afterResume = await effects(family);
  expect(afterResume.kase).toMatchObject({ status: 'OPEN', phase: 'EXECUTION', version: receipt.caseVersion });
  expect(afterResume.plans).toEqual(old.plans);
  expect(afterResume.tasks).toEqual(old.tasks);
  expect(afterResume.schedules[0]).toEqual(old.schedules[0]);
  expect(afterResume.jobs).toContainEqual(old.jobs[0]);
  expect(afterResume.jobs).toContainEqual(expect.objectContaining({
    state: 'created', data: { scheduleId: receipt.nextReview.id, scheduleRevision: 2 },
  }));
  expect((await mutate(family, pauseBody, pauseHeaders)).json()).toEqual(pause);
  expect((await mutate(family, resumeBody, resumeHeaders)).json()).toEqual(receipt);
  expect((await read()).json()).toMatchObject({ planStatus: 'ACTIVE', target: null, history: [{ pause, resume: receipt }] });
  expect(await effects(family)).toEqual(afterResume);
  const next = await open(family, receipt.caseVersion);
  expect(next.review.id).not.toBe(opened.review.id);
});
