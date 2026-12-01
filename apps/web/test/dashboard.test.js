import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationCounts, dashboardSummary, dueScraps, DASH_QUERY, pushRecent, recentJobs } from '../lib/dashboard.js';
import { initialState, sanitizeState } from '../lib/state.js';

const job = (id, extra = {}) => ({ id, deadline: null, closed: false, firstSeenAt: null, ...extra });
const jobs = [
  job('alio:1', { deadline: '2026-12-02', firstSeenAt: '2026-12-01T01:00:00Z' }),
  job('alio:2', { deadline: '2026-12-01' }),
  job('alio:3', { deadline: '2026-12-04' }),
  job('alio:4', { deadline: '2026-12-10' }),
  job('alio:5', { deadline: '2026-12-02', closed: true }),
  job('alio:6'),
];

test('대시보드는 1800px 이상에서만', () => assert.equal(DASH_QUERY, '(min-width: 1800px)'));

test('최근 본 공고: 앞으로 당기고 중복 없이 20개까지', () => {
  assert.deepEqual(pushRecent(['a', 'b', 'c'], 'b'), ['b', 'a', 'c']);
  const many = Array.from({ length: 20 }, (_, i) => `alio:${i}`);
  const next = pushRecent(many, 'alio:99');
  assert.equal(next.length, 20);
  assert.equal(next[0], 'alio:99');
  assert.equal(next.includes('alio:19'), false);
});

test('최근 본 공고는 사라진 공고를 건너뛰고 5개까지', () => {
  const recent = ['alio:6', 'alio:gone', 'alio:5', 'alio:4', 'alio:3', 'alio:2', 'alio:1'];
  assert.deepEqual(recentJobs(jobs, recent).map(j => j.id), ['alio:6', 'alio:5', 'alio:4', 'alio:3', 'alio:2']);
});

test('지원 현황은 목록에 있는 4개 상태만 센다', () => {
  const counts = applicationCounts({ 'alio:1': '지원 완료', 'alio:2': '지원 완료', 'alio:3': '합격', 'alio:4': '검토 중', 'alio:9': '불합격', 'alio:5': '지원 예정' }, jobs);
  assert.deepEqual(counts, { '지원 예정': 1, '지원 완료': 2, 합격: 1, 불합격: 0 });
});

test('마감 임박 스크랩은 D-3 이내만 마감 빠른 순, 5개 제한과 전체 건수', () => {
  const due = dueScraps(jobs, ['alio:1', 'alio:2', 'alio:3', 'alio:4', 'alio:5', 'alio:6'], '2026-12-01');
  assert.deepEqual(due.jobs.map(j => j.id), ['alio:2', 'alio:1', 'alio:3']);
  assert.equal(due.total, 3);
  const bulk = Array.from({ length: 7 }, (_, i) => job(`alio:${100 + i}`, { deadline: '2026-12-02' }));
  const limited = dueScraps(bulk, bulk.map(j => j.id), '2026-12-01');
  assert.equal(limited.jobs.length, 5);
  assert.equal(limited.total, 7);
});

test('요약: 새 공고·마감 임박·지원·최근을 한 번에', () => {
  const s = dashboardSummary({ jobs, lastVisit: '2026-11-30T00:00:00Z', bookmarks: ['alio:2'], applications: { 'alio:1': '합격' }, recent: ['alio:3'], today: '2026-12-01' });
  assert.equal(s.newCount, 1);
  assert.deepEqual(s.due.jobs.map(j => j.id), ['alio:2']);
  assert.equal(s.applications.합격, 1);
  assert.deepEqual(s.recent.map(j => j.id), ['alio:3']);
});

test('저장 상태의 recent는 정리해서 읽는다', () => {
  assert.deepEqual(initialState().recent, []);
  const dirty = ['alio:1', 'alio:1', '<script>', 5, 'sample-2', ...Array.from({ length: 30 }, (_, i) => `alio:${10 + i}`)];
  const clean = sanitizeState({ version: 1, recent: dirty }).recent;
  assert.equal(clean.length, 20);
  assert.deepEqual(clean.slice(0, 3), ['alio:1', 'sample-2', 'alio:10']);
  assert.deepEqual(sanitizeState({ version: 1, recent: 'x' }).recent, []);
});
