// The one guarantee the deploy depends on: a bad private batch never changes the ALIO snapshot or another source.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeFiles, mergeLive } from './merge-live.mjs';

const base = {
  version: 1, collectedAt: '2026-11-16T21:20:00.000Z', today: '2026-11-17',
  sources: [{ name: 'alio', label: '잡알리오', total: 1, skipped: 0 }],
  jobs: [{ id: 'alio:1', source: 'alio', company: '기관', title: '전산직', url: null, applyUrl: null,
    raw: { location: '서울', experience: '신입', deadline: '2026-11-30' }, kind: 'development', role: '백엔드',
    employment: '정규직', tags: [], description: '', details: null }],
};
const field = value => ({ value, status: 'extracted', evidence: value });
const observation = (id, observedAt = '2026-11-16T21:25:00+00:00') => ({
  externalId: id, url: `https://www.jobkorea.co.kr/Recruit/GI_Read/${id}`, observedAt, extractorVersion: 'jobkorea-detail/1',
  fields: { company: field('회사'), title: field('개발자'), location: field('서울'), experience: field('신입'), deadline: field('~11/30') },
  warnings: [],
});
const batch = jobs => ({ version: 1, source: 'jobkorea', jobs });

test('merges a same-day batch and keeps per-source collection times', async () => {
  const { snapshot } = await mergeLive(base, batch([observation('7')]));
  assert.deepEqual(snapshot.jobs.map(job => job.id), ['alio:1', 'jobkorea:7']);
  assert.equal(snapshot.collectedAt, base.collectedAt);
  assert.deepEqual(snapshot.sources.map(s => [s.name, s.collectedAt]),
    [['alio', base.collectedAt], ['jobkorea', '2026-11-16T21:25:00.000Z']]);
});

test('keeps ALIO alone for empty, invalid, stale or already merged batches', async () => {
  for (const input of [batch([]), { version: 2 }, batch([observation('7', '2026-11-15T21:25:00+00:00')])]) {
    assert.ok((await mergeLive(base, input)).reason);
  }
  const { snapshot } = await mergeLive(base, batch([observation('7')]));
  assert.ok((await mergeLive(snapshot, batch([observation('8')]))).reason);
});

test('CLI exits 0 and leaves the file untouched when the batch is missing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-live-'));
  const file = path.join(dir, 'snapshot.json');
  writeFileSync(file, JSON.stringify(base));
  const before = readFileSync(file, 'utf8');
  execFileSync(process.execPath, [path.join(import.meta.dirname, 'merge-live.mjs'), '--base', file, '--batch', path.join(dir, 'none.json')]);
  assert.equal(readFileSync(file, 'utf8'), before);
});

const saraminItem = (id, observedAt = '2026-11-16T21:30:00+00:00') => ({
  externalId: id, url: `https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=${id}`, observedAt,
  extractorVersion: 'saramin-list/1', query: '백엔드', page: 1, tags: ['백엔드/서버개발'], tagsTruncated: false, warnings: [],
  fields: { company: field('회사'), title: field('백엔드 개발자'), location: field('서울 강남구'), experience: field('신입'),
    deadline: field('~ 11/30(월)'), education: field('학력무관'), employment: field('정규직') },
});

test('merges several sources in order; a bad or stale one is skipped without dropping the others', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-files-'));
  const write = (name, value) => { const file = path.join(dir, name); writeFileSync(file, JSON.stringify(value)); return file; };
  const files = [write('jk.json', batch([observation('7')])), path.join(dir, 'missing.json'),
    write('stale.json', { version: 1, source: 'saramin', jobs: [saraminItem('9', '2026-11-15T21:30:00+00:00')] }),
    write('sr.json', { version: 1, source: 'saramin', jobs: [saraminItem('9')] }), write('other.json', { ...batch([]), source: 'wanted' })];
  const { snapshot, lines } = await mergeFiles(base, files);
  assert.deepEqual(snapshot.jobs.map(job => [job.id, job.role]), [['alio:1', '백엔드'], ['jobkorea:7', ''], ['saramin:9', '백엔드']]);
  assert.deepEqual(snapshot.sources.map(s => s.name), ['alio', 'jobkorea', 'saramin']);
  assert.equal(lines.filter(line => line.includes('skipped')).length, 3, lines.join('\n'));
  assert.equal((await mergeFiles(base, [files[1]])).snapshot, null);
});

test('carries recent private jobs from the previous deploy; drops old, closed and re-seen ones', async () => {
  const { carryOver } = await import('./merge-live.mjs');
  const now = new Date('2026-11-17T06:00:00Z');
  const job = (id, seenAt, deadline = '2026-11-30') => ({ ...base.jobs[0], id, source: id.split(':')[0], seenAt, raw: { ...base.jobs[0].raw, deadline } });
  const current = { ...base, jobs: [...base.jobs, job('jobkorea:1', '2026-11-17T05:00:00Z')], sources: [...base.sources, { name: 'jobkorea', label: '잡코리아', total: 1, skipped: 0, collectedAt: '2026-11-17T05:00:00Z' }] };
  const previous = { ...base, sources: [...current.sources, { name: 'saramin', label: '사람인', total: 3, skipped: 0, collectedAt: '2026-11-16T09:00:00Z' }], jobs: [
    job('jobkorea:1', '2026-11-16T05:00:00Z'), // 이번에 다시 봄 → 새 관측 유지
    job('jobkorea:2', '2026-11-16T05:00:00Z'), // 이월
    job('jobkorea:3', '2026-11-13T05:00:00Z'), // 72시간 초과 → 버림
    job('saramin:4', '2026-11-16T09:00:00Z'), // 이번에 실패한 출처 → 이월, 예전 수집 시각 유지
    job('saramin:5', '2026-11-16T09:00:00Z', '2026-11-10'), // 마감 → 버림
  ] };
  const { snapshot, carried } = carryOver(current, previous, { carryHours: 72, now });
  assert.deepEqual(snapshot.jobs.map(j => [j.id, j.seenAt]), [['alio:1', undefined], ['jobkorea:1', '2026-11-17T05:00:00Z'], ['jobkorea:2', '2026-11-16T05:00:00Z'], ['saramin:4', '2026-11-16T09:00:00Z']]);
  assert.deepEqual(carried, { jobkorea: 1, saramin: 1 });
  assert.deepEqual(snapshot.sources.find(s => s.name === 'saramin'), { name: 'saramin', label: '사람인', total: 0, skipped: 0, collectedAt: '2026-11-16T09:00:00Z', carried: 1 });
  assert.equal(carryOver(current, null).snapshot, current);
});

test('carried unclassified jobs get the model estimate; confirmed ones stay as they were', async () => {
  const { carryOver } = await import('./merge-live.mjs');
  const now = new Date('2026-11-17T06:00:00Z');
  const none = { method: 'none', version: 'saramin-tags/4', evidence: [] };
  const job = (id, title, tags, extra = {}) => ({ ...base.jobs[0], id, source: id.split(':')[0], title, tags, seenAt: '2026-11-17T01:00:00Z', kind: 'other', role: '', families: [], classification: none, ...extra });
  const previous = { ...base, jobs: [
    job('saramin:1', '영어회화 강사 모집', ['영어']),
    job('saramin:2', '백엔드 개발자', ['Java'], { kind: 'development', families: ['it'], classification: { method: 'source-tag', version: 'saramin-tags/4', evidence: ['tag:Java'] } }),
    job('jobkorea:3', '교육생 모집', [], { classification: { ...none, nonHiring: true } }),
  ] };
  const { snapshot } = carryOver(base, previous, { carryHours: 72, now });
  const [tutor, backend, training] = snapshot.jobs.slice(1);
  assert.equal(tutor.classification.method, 'model');
  assert.deepEqual(tutor.families, ['education']);
  assert.equal(backend.classification.method, 'source-tag');
  assert.equal(training.classification.method, 'none');
});

test('collection plan gives the focus families their share of search slots', async () => {
  const { readPlan, schedule } = await import('./collection-plan.mjs');
  const plan = readPlan({ focus: ['it', 'bad'], focusShare: 0.7, queries: { it: ['백엔드', '프론트엔드', '데이터', 'AI', 'DevOps', '보안', '게임', '임베디드'] } });
  const list = schedule(plan, { slots: 10, defaults: ['사무', '금융', '마케팅', '영업'], hour: 0 });
  assert.equal(list.length, 10);
  assert.deepEqual(list.slice(7), ['사무', '금융', '마케팅']);
  assert.equal(new Set(list).size, 10);
  assert.deepEqual(schedule(readPlan(null), { slots: 2, defaults: ['사무', '금융', '마케팅'], hour: 1 }), ['금융', '마케팅']);
});

test('firstSeenAt: 이전 값을 이어받고(없으면 seenAt, 출처 수집 시각 순), 새 공고는 이번 수집 시각을 받는다', async () => {
  const { stampFirstSeen } = await import('./merge-live.mjs');
  const job = (id, extra = {}) => ({ ...base.jobs[0], id, source: id.split(':')[0], ...extra });
  const current = { ...base, sources: [...base.sources, { name: 'jobkorea', label: '잡코리아', total: 1, skipped: 0, collectedAt: '2026-11-17T05:00:00Z' }],
    jobs: [job('alio:1'), job('alio:2'), job('jobkorea:1'), job('jobkorea:2'), job('jobkorea:3'), job('alio:4', { firstSeenAt: '2026-11-17T09:00:00Z' })] };
  const previous = { ...base, sources: [{ name: 'alio', collectedAt: '2026-11-10T00:00:00Z' }, { name: 'jobkorea', collectedAt: '2026-11-12T00:00:00+09:00' }],
    jobs: [job('alio:1', { firstSeenAt: '2026-11-01T00:00:00Z' }), job('alio:2'), job('jobkorea:1', { seenAt: '2026-11-14T00:00:00Z' }), job('jobkorea:2'), job('alio:4', { firstSeenAt: 'bad' }), { id: 5 }] };
  const got = stampFirstSeen(current, previous).jobs.map(j => [j.id, j.firstSeenAt]);
  assert.deepEqual(got, [
    ['alio:1', '2026-11-01T00:00:00.000Z'], // 이어받음
    ['alio:2', '2026-11-10T00:00:00.000Z'], // 값 없음 → ALIO 이전 수집 시각
    ['jobkorea:1', '2026-11-14T00:00:00.000Z'], // seenAt
    ['jobkorea:2', '2026-11-11T15:00:00.000Z'], // 이전 출처 수집 시각
    ['jobkorea:3', '2026-11-17T05:00:00.000Z'], // 처음 봄 → 이번 출처 수집 시각
    ['alio:4', '2026-11-10T00:00:00.000Z'], // 이전 값이 잘못됨 → 폴백
  ]);
  // 이전 스냅샷의 출처·수집 시각이 모두 없으면 붙이지 않는다.
  const bare = { version: 1, jobs: [job('alio:1')] };
  assert.equal(stampFirstSeen({ ...base, jobs: [job('alio:1')] }, bare).jobs[0].firstSeenAt, undefined);
  // 이전 스냅샷을 못 읽으면 같은 객체 그대로.
  for (const bad of [null, { version: 2 }, { version: 1, jobs: 'x' }]) assert.equal(stampFirstSeen(current, bad), current);
});

test('CLI: 배치가 하나도 합쳐지지 않아도(ALIO만) 이전 스냅샷이 있으면 firstSeenAt이 붙고, 없으면 그대로다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-first-'));
  const run = args => execFileSync(process.execPath, [path.join(import.meta.dirname, 'merge-live.mjs'), '--batch', path.join(dir, 'none.json'), ...args]);
  const prevFile = path.join(dir, 'previous.json');
  writeFileSync(prevFile, JSON.stringify({ ...base, jobs: [{ ...base.jobs[0], firstSeenAt: '2026-11-01T00:00:00.000Z' }, { ...base.jobs[0], id: 'alio:2' }] }));
  const file = path.join(dir, 'snapshot.json');
  writeFileSync(file, JSON.stringify({ ...base, jobs: [base.jobs[0], { ...base.jobs[0], id: 'alio:3' }] }));
  run(['--base', file, '--previous', prevFile]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).jobs.map(j => [j.id, j.firstSeenAt]),
    [['alio:1', '2026-11-01T00:00:00.000Z'], ['alio:3', base.collectedAt]]);
  const plain = path.join(dir, 'plain.json');
  writeFileSync(plain, JSON.stringify(base));
  const before = readFileSync(plain, 'utf8');
  run(['--base', plain, '--previous', path.join(dir, 'missing.json')]);
  assert.equal(readFileSync(plain, 'utf8'), before);
});

test('feedback: 직무 수정은 확정 분류(user)로, 원래 분류는 previous에, 이슈·투표는 표시로만 남긴다', async () => {
  const { applyFeedback } = await import('./merge-live.mjs');
  const rule = { method: 'rule', version: 'kw/1', evidence: ['개발'] };
  const job = (id, extra = {}) => ({ ...base.jobs[0], id, source: id.split(':')[0], families: ['it'], classification: rule, ...extra });
  const at = '2026-11-30T00:00:00.000Z';
  const snapshot = { ...base, jobs: [job('alio:1'), job('saramin:2'), job('saramin:3', { userVote: 'down', userFlags: ['closed'] }), job('jobkorea:4'), job('alio:5', { classification: undefined }),
    job('saramin:6', { classification: { method: 'user', version: 'feedback/1', evidence: ['사용자 수정'], previous: rule } }), job('saramin:7')] };
  const items = [
    { id: 'alio:1', vote: 'up', family: 'office', issue: null, at },
    { id: 'saramin:2', vote: null, family: null, issue: 'not-hiring', at },
    { id: 'saramin:3', vote: null, family: null, issue: 'duplicate', at },
    { id: 'jobkorea:4', vote: 'down', family: null, issue: 'closed', at },
    { id: 'alio:5', vote: null, family: null, issue: 'not-hiring', at },
    { id: 'saramin:6', vote: null, family: 'design', issue: null, at },
    { id: 'saramin:99', vote: 'up', family: null, issue: null, at },
  ];
  const { snapshot: out, applied, touched } = applyFeedback(snapshot, items);
  const [a, b, c, d, e, f, g] = out.jobs;
  assert.deepEqual([a.families, a.classification, a.userVote], [['office'], { method: 'user', version: 'feedback/1', evidence: ['사용자 수정'], previous: rule }, 'up']);
  assert.deepEqual([b.families, b.classification], [['it'], { ...rule, nonHiring: true }]);
  assert.deepEqual([c.userFlags, 'userVote' in c], [['duplicate'], false]);
  assert.deepEqual([d.userFlags, d.userVote, d.classification], [['closed'], 'down', rule]);
  assert.equal(e.classification.nonHiring, true);
  assert.equal(e.classification.method, 'user');
  assert.deepEqual([f.families, f.classification.previous], [['design'], rule]); // 다시 적용해도 previous가 겹치지 않는다
  assert.equal(g, snapshot.jobs[6]);
  assert.equal(touched, 6);
  assert.deepEqual(applied, { family: 2, nonHiring: 2, flags: 2, votes: 2 });
  assert.equal(applyFeedback(snapshot, []).snapshot, snapshot);
});

test('CLI --feedback: 적용하고, 파일이 없거나 틀려도 배포용 스냅샷은 그대로 만든다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'merge-feedback-'));
  const run = args => execFileSync(process.execPath, [path.join(import.meta.dirname, 'merge-live.mjs'), '--batch', path.join(dir, 'none.json'), ...args], { encoding: 'utf8' });
  const file = path.join(dir, 'snapshot.json');
  writeFileSync(file, JSON.stringify(base));
  const feedback = path.join(dir, 'feedback.json');
  writeFileSync(feedback, JSON.stringify({ version: 1, kind: 'job-alert-feedback-aggregate', items: [
    { id: 'alio:1', vote: null, family: 'office', issue: null, at: '2026-11-16T00:00:00.000Z' }, { id: 'alio:1', family: '__proto__', at: 'x' }] }));
  assert.match(run(['--base', file, '--feedback', feedback]), /feedback: 1 items, 1 jobs/);
  const job = JSON.parse(readFileSync(file, 'utf8')).jobs[0];
  assert.deepEqual([job.families, job.classification.method], [['office'], 'user']);
  const plain = path.join(dir, 'plain.json');
  writeFileSync(plain, JSON.stringify(base));
  const before = readFileSync(plain, 'utf8');
  assert.match(run(['--base', plain, '--feedback', path.join(dir, 'missing.json')]), /feedback skipped \(ENOENT\)/);
  writeFileSync(feedback, '{not json');
  assert.match(run(['--base', plain, '--feedback', feedback]), /feedback skipped/);
  assert.equal(readFileSync(plain, 'utf8'), before);
});
