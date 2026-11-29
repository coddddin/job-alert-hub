import assert from 'node:assert/strict';
import test from 'node:test';
import { countNew, isNewJob, nextVisit, SAME_VISIT_MS } from '../lib/new-jobs.js';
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

test('새로고침(30분 안)은 같은 방문이라 NEW 기준을 유지하고, 30분 넘게 비웠다 오면 마지막으로 연 시각이 기준이 된다', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  // 첫 방문: 기준 없음, 연 시각만 저장
  assert.deepEqual(nextVisit({}, now), { lastVisit: null, lastActive: '2026-11-29T12:00:00.000Z' });
  // 10분 뒤 새로고침: 기준 그대로
  const reload = nextVisit({ lastVisit: visit, lastActive: '2026-11-29T11:50:00.000Z' }, now);
  assert.equal(reload.lastVisit, visit);
  // 2시간 만에 다시 옴: 그때 연 시각이 기준
  assert.equal(nextVisit({ lastVisit: visit, lastActive: '2026-11-29T10:00:00.000Z' }, now).lastVisit, '2026-11-29T10:00:00.000Z');
  // 예전 저장값(연 시각 없음)은 저장된 기준을 쓴다
  assert.equal(nextVisit({ lastVisit: visit }, now).lastVisit, visit);
  assert.equal(nextVisit({ lastActive: new Date(now - SAME_VISIT_MS).toISOString() }, now).lastVisit, new Date(now - SAME_VISIT_MS).toISOString());
  assert.equal(sanitizeState({ version: 1, lastActive: 'bad' }).lastActive, null);
  assert.ok(typeof nextVisit().lastActive === 'string');
});

