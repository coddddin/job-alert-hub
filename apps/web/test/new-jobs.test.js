import assert from 'node:assert/strict';
import test from 'node:test';
import { countNew, isNewJob } from '../lib/new-jobs.js';
import { initialState, sanitizeState, sanitizeVisit } from '../lib/state.js';

const visit = '2026-11-20T00:00:00.000Z';

test('firstSeenAt이 지난 방문보다 늦은 공고만 새 공고다', () => {
  assert.equal(isNewJob({ firstSeenAt: '2026-11-20T00:00:01Z' }, visit), true);
  assert.equal(isNewJob({ firstSeenAt: visit }, visit), false);
  assert.equal(isNewJob({ firstSeenAt: '2026-11-19T00:00:00Z' }, visit), false);
});

test('첫 방문이거나 firstSeenAt이 없거나 잘못되면 새 공고가 아니다', () => {
  assert.equal(isNewJob({ firstSeenAt: '2026-11-21T00:00:00Z' }, null), false);
  assert.equal(isNewJob({ firstSeenAt: '2026-11-21T00:00:00Z' }, 'bad'), false);
  assert.equal(isNewJob({}, visit), false);
  assert.equal(isNewJob({ firstSeenAt: 'bad' }, visit), false);
  assert.equal(isNewJob(undefined, visit), false);
});

test('새 공고 개수', () => {
  const jobs = [{ firstSeenAt: '2026-11-21T00:00:00Z' }, { firstSeenAt: '2026-11-10T00:00:00Z' }, {}];
  assert.equal(countNew(jobs, visit), 1);
  assert.equal(countNew(jobs, null), 0);
});

test('저장된 지난 방문 시각은 읽을 수 있을 때만 ISO로 남긴다', () => {
  assert.equal(initialState().lastVisit, null);
  assert.equal(sanitizeVisit('2026-11-20T09:00:00+09:00'), '2026-11-20T00:00:00.000Z');
  for (const bad of [undefined, null, 5, 'x', {}]) assert.equal(sanitizeVisit(bad), null);
  assert.equal(sanitizeState({ version: 1, lastVisit: visit }).lastVisit, visit);
  assert.equal(sanitizeState({ version: 1, lastVisit: 'zzz' }).lastVisit, null);
});
