import test from 'node:test';
import assert from 'node:assert/strict';
import { dedupeJobs, dedupeKey } from '../lib/dedupe.js';

const job = (id, extra = {}) => ({
  id, source: id.split(':')[0], company: '(주)앰진', title: '(주)앰진 백엔드 신입·경력 채용공고',
  locations: ['서울'], deadline: '2026-12-28', closed: false, url: `https://example.com/${id}`, firstSeenAt: '2026-12-20T00:00:00.000Z', ...extra,
});

test('법인 표기·공백·괄호가 달라도 같은 회사·제목·시도면 같은 열쇠다', () => {
  assert.equal(dedupeKey(job('saramin:1')), dedupeKey(job('jobkorea:2', { company: '㈜앰진', title: '(주)앰진  백엔드 신입 경력 채용공고' })));
  assert.notEqual(dedupeKey(job('saramin:1')), dedupeKey(job('saramin:2', { title: '(주)앰진 프론트엔드 신입·경력 채용공고' })));
});

test('근무 시도가 다르면 묶지 않는다', () => {
  assert.notEqual(dedupeKey(job('saramin:1')), dedupeKey(job('saramin:2', { locations: ['부산'] })));
});

test('회사나 제목이 비면 묶지 않는다', () => {
  assert.equal(dedupeKey(job('saramin:1', { company: '' })), null);
  assert.equal(dedupeKey(job('saramin:1', { title: '   ' })), null);
  const jobs = [job('saramin:1', { company: '' }), job('saramin:2', { company: '' })];
  assert.equal(dedupeJobs(jobs).length, 2);
});

test('다른 출처의 같은 공고는 한 줄로 묶고 나머지는 duplicates에 남긴다', () => {
  const result = dedupeJobs([job('saramin:1'), job('alio:9', { company: '다른 회사' }), job('jobkorea:2', { company: '㈜앰진', url: 'https://example.com/jk' })]);
  assert.equal(result.length, 2);
  assert.equal(result[0].id, 'saramin:1');
  assert.deepEqual(result[0].duplicates, [{ id: 'jobkorea:2', source: 'jobkorea', sourceKey: 'jobkorea', url: 'https://example.com/jk', deadline: '2026-12-28' }]);
  assert.equal(result[1].duplicates, undefined);
});

test('다시 올린 공고는 마감일이 늦은 쪽을 남긴다', () => {
  const [kept] = dedupeJobs([job('saramin:1', { deadline: '2026-12-22' }), job('saramin:2', { deadline: '2026-12-28' })]);
  assert.equal(kept.id, 'saramin:2');
  assert.equal(kept.duplicates[0].deadline, '2026-12-22');
});

test('마감되지 않은 공고가 마감된 공고보다 앞선다', () => {
  const [kept] = dedupeJobs([job('saramin:1', { deadline: '2026-12-30', closed: true }), job('saramin:2', { deadline: '2026-12-25' })]);
  assert.equal(kept.id, 'saramin:2');
});

test('스크랩하거나 지원 상태를 적은 공고를 남긴다', () => {
  const [kept] = dedupeJobs([job('saramin:1', { deadline: '2026-12-22' }), job('saramin:2')], { prefer: ['saramin:1'] });
  assert.equal(kept.id, 'saramin:1');
});

test('처음 본 시각은 묶음에서 가장 이른 값을 쓴다', () => {
  const [kept] = dedupeJobs([job('saramin:1', { firstSeenAt: '2026-12-21T00:00:00.000Z', deadline: '2026-12-22' }), job('saramin:2', { firstSeenAt: '2026-12-22T00:00:00.000Z' })]);
  assert.equal(kept.id, 'saramin:2');
  assert.equal(kept.firstSeenAt, '2026-12-21T00:00:00.000Z');
});

test('원본 공고 객체를 바꾸지 않는다', () => {
  const a = job('saramin:1');
  const b = job('jobkorea:2');
  dedupeJobs([a, b]);
  assert.equal(a.duplicates, undefined);
  assert.equal(b.duplicates, undefined);
});
