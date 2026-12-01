import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExport, effectiveJob, extractExport, isDisliked, issueUrl, judge, MAX_FEEDBACK, MAX_ITEMS, MAX_URL, pendingItems, reviewQueue, sanitizeEntry, sanitizeFeedback, setFeedback, validateExport } from '../lib/feedback.js';
import { defaults, matchJob } from '../lib/matching.js';
import { initialState, sanitizeState } from '../lib/state.js';

const T0 = '2026-12-01T00:00:00.000Z';
const at = n => new Date(Date.parse(T0) + n * 1000).toISOString();
const job = { id: 'saramin:1', title: 't', company: 'c', skills: [], kind: 'development', families: ['it'], role: '백엔드', experience: 'any', location: { places: [{ sido: '서울' }], others: 0, nationwide: false, remote: 'none' } };
const filters = { ...defaults, family: 'it', region: 'all', career: 'any' };

test('항목 정리: 알 수 없는 값은 버리고 시각이 없으면 항목을 버린다', () => {
  assert.deepEqual(sanitizeEntry({ vote: 'up', family: 'it', issue: 'closed', at: '2026-12-01T09:00:00+09:00' }), { at: T0, vote: 'up', family: 'it', issue: 'closed' });
  assert.deepEqual(sanitizeEntry({ vote: 'meh', family: 'x', issue: 'y', at: T0 }), { at: T0 });
  assert.equal(sanitizeEntry({ vote: 'up' }), null);
  assert.equal(sanitizeEntry({ vote: 'up', at: 'bad' }), null);
  assert.equal(sanitizeEntry(null), null);
});

test('피드백 정리: 공고 ID 형식만, 2000개까지 최신 우선', () => {
  assert.deepEqual(sanitizeFeedback(null), {});
  assert.deepEqual(sanitizeFeedback([]), {});
  assert.deepEqual(sanitizeFeedback('x'), {});
  const clean = sanitizeFeedback({ 'saramin:1': { vote: 'up', at: T0 }, 'sample-1': { vote: 'up', at: T0 }, 'wanted:1': { vote: 'up', at: T0 }, 'alio:x': { vote: 'up', at: T0 }, 'alio:2': { vote: 'up' } });
  assert.deepEqual(Object.keys(clean), ['saramin:1']);
  const many = Object.fromEntries(Array.from({ length: MAX_FEEDBACK + 5 }, (_, i) => [`alio:${i}`, { vote: 'up', at: at(i) }]));
  const kept = sanitizeFeedback(many);
  assert.equal(Object.keys(kept).length, MAX_FEEDBACK);
  assert.ok(kept[`alio:${MAX_FEEDBACK + 4}`] && !kept['alio:0']);
});

test('저장 상태는 피드백과 보낸 시각을 정리해 읽는다', () => {
  assert.deepEqual(initialState().feedback, {});
  assert.equal(initialState().feedbackSentAt, null);
  assert.equal(initialState().showDisliked, false);
  const clean = sanitizeState({ version: 1, feedback: { 'alio:1': { vote: 'down', at: T0 }, bad: {} }, feedbackSentAt: T0, showDisliked: true });
  assert.deepEqual(clean.feedback, { 'alio:1': { vote: 'down', at: T0 } });
  assert.equal(clean.feedbackSentAt, T0);
  assert.equal(clean.showDisliked, true);
  const bad = sanitizeState({ version: 1, feedback: 5, feedbackSentAt: 'x', showDisliked: 'yes' });
  assert.deepEqual([bad.feedback, bad.feedbackSentAt, bad.showDisliked], [{}, null, false]);
});

test('값 바꾸기: 같은 값을 다시 고르면 취소, 잘못된 값은 무시', () => {
  const now = new Date(T0);
  let fb = setFeedback({}, 'saramin:1', 'vote', 'up', now);
  assert.deepEqual(fb, { 'saramin:1': { at: T0, vote: 'up' } });
  fb = setFeedback(fb, 'saramin:1', 'vote', 'down', new Date(at(1)));
  assert.equal(fb['saramin:1'].vote, 'down');
  assert.equal(isDisliked(fb['saramin:1']), true);
  fb = setFeedback(fb, 'saramin:1', 'family', 'office', new Date(at(2)));
  fb = setFeedback(fb, 'saramin:1', 'issue', 'duplicate', new Date(at(3)));
  assert.deepEqual(fb['saramin:1'], { at: at(3), vote: 'down', family: 'office', issue: 'duplicate' });
  fb = setFeedback(fb, 'saramin:1', 'vote', 'down', new Date(at(4)));
  fb = setFeedback(fb, 'saramin:1', 'family', null, new Date(at(5)));
  fb = setFeedback(fb, 'saramin:1', 'issue', 'duplicate', new Date(at(6)));
  assert.deepEqual(fb['saramin:1'], { at: at(6) }); // 취소 기록은 남는다(이미 보낸 값을 취소했음을 알리려고)
  assert.equal(setFeedback(fb, 'saramin:1', 'vote', 'maybe'), fb);
  assert.equal(setFeedback(fb, 'sample-1', 'vote', 'up'), fb);
  assert.equal(setFeedback(fb, 'saramin:1', 'color', 'red'), fb);
  assert.equal(isDisliked(undefined), false);
});

test('보낼 항목: 보낸 시각 뒤에 바뀐 것만, 오래된 순', () => {
  const fb = sanitizeFeedback({ 'alio:2': { vote: 'up', at: at(2) }, 'alio:1': { family: 'it', at: at(1) }, 'alio:3': { issue: 'closed', at: at(3) } });
  assert.deepEqual(pendingItems(fb).map(item => item.id), ['alio:1', 'alio:2', 'alio:3']);
  assert.deepEqual(pendingItems(fb, 'bad').length, 3);
  assert.deepEqual(pendingItems(fb, at(2)), [{ id: 'alio:3', vote: null, family: null, issue: 'closed', at: at(3) }]);
});

test('내보내기: 형식·500개 상한·남은 개수·보낸 시각', () => {
  const now = new Date(at(100));
  const fb = sanitizeFeedback({ 'alio:1': { vote: 'up', at: at(1) } });
  const out = buildExport(fb, null, now);
  assert.deepEqual(out.payload, { version: 1, kind: 'job-alert-feedback', exportedAt: now.toISOString(), items: [{ id: 'alio:1', vote: 'up', family: null, issue: null, at: at(1) }] });
  assert.deepEqual([out.count, out.remaining, out.sentAt], [1, 0, at(1)]);
  assert.equal(buildExport(fb, at(1), now).sentAt, null);
  const many = Object.fromEntries(Array.from({ length: MAX_ITEMS + 3 }, (_, i) => [`alio:${i}`, { vote: 'up', at: at(i) }]));
  const big = buildExport(sanitizeFeedback(many), null, now);
  assert.deepEqual([big.count, big.remaining, big.sentAt], [MAX_ITEMS, 3, at(MAX_ITEMS - 1)]);
  assert.deepEqual(validateExport(out.payload), { ok: true, items: out.payload.items });
});

test('내보내기 검증: 모든 필드의 잘못된 값을 거른다', () => {
  const good = { version: 1, kind: 'job-alert-feedback', exportedAt: T0, items: [{ id: 'alio:1', vote: null, family: 'it', issue: null, at: T0 }] };
  assert.equal(validateExport(good).ok, true);
  const check = (patch, error) => assert.deepEqual(validateExport({ ...good, ...patch }), { ok: false, error });
  assert.deepEqual(validateExport(null), { ok: false, error: 'not-object' });
  check({ version: 2 }, 'version');
  check({ kind: 'x' }, 'kind');
  check({ exportedAt: 'x' }, 'exportedAt');
  check({ items: 'x' }, 'items');
  check({ items: Array.from({ length: MAX_ITEMS + 1 }, () => good.items[0]) }, 'items');
  const item = patch => ({ items: [{ ...good.items[0], ...patch }] });
  check({ items: [null] }, 'id');
  check(item({ id: 'wanted:1' }), 'id');
  check(item({ vote: 'x' }), 'vote');
  check(item({ vote: undefined }), 'vote');
  check(item({ family: 'x' }), 'family');
  check(item({ issue: 'x' }), 'issue');
  check(item({ at: 'x' }), 'at');
});

test('이슈 주소: 본문에 JSON 코드 블록 하나, 너무 길면 본문 없이', () => {
  const { payload } = buildExport(sanitizeFeedback({ 'alio:1': { vote: 'up', at: at(1) } }), null, new Date(T0));
  const short = issueUrl(payload);
  assert.equal(short.tooLong, false);
  const url = new URL(short.url);
  assert.equal(`${url.origin}${url.pathname}`, 'https://github.com/coddddin/job-alert-hub/issues/new');
  assert.equal(url.searchParams.get('labels'), 'feedback');
  assert.equal(url.searchParams.get('title'), '공고 피드백 1건 (2026-12-01)');
  assert.deepEqual(extractExport(url.searchParams.get('body')), payload);
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`alio:${i}`, { vote: 'up', at: at(i) }]));
  const long = issueUrl(buildExport(sanitizeFeedback(many), null, new Date(T0)).payload);
  assert.equal(long.tooLong, true);
  assert.ok(long.url.length < MAX_URL && !long.url.includes('body='));
  assert.equal(validateExport(JSON.parse(long.json)).ok, true);
  assert.equal(extractExport('없음'), null);
  assert.equal(extractExport(null), null);
  assert.equal(extractExport('```json\n{깨짐\n```'), null);
});

test('판정: 채용 아님은 제외, 직무 정정은 정정한 직무로 판정', () => {
  assert.equal(effectiveJob(job, undefined), job);
  assert.equal(effectiveJob(job, { at: T0, vote: 'up' }), job);
  assert.deepEqual(judge(job, filters, { at: T0, issue: 'not-hiring' }), { status: 'exclude', reason: '내가 채용 아님 표시' });
  assert.equal(judge(job, filters, { at: T0, issue: 'duplicate' }).status, 'match');
  assert.deepEqual(judge(job, filters, undefined), matchJob(job, filters));
  const moved = judge(job, filters, { at: T0, family: 'office' });
  assert.deepEqual(moved, { status: 'exclude', reason: '관심 직무 아님' });
  // 모델 추정·후보로 '확인 필요'이던 공고도 사용자가 고르면 확정으로 본다.
  const guess = { ...job, families: ['office'], classification: { method: 'model', evidence: [], candidates: ['it'] } };
  assert.equal(matchJob(guess, filters).status, 'review');
  assert.equal(judge(guess, filters, { at: T0, family: 'it' }).status, 'match');
});

test('훑어보기 대상: NEW 우선, 없으면 24시간, 투표한 공고는 뺀다', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const seen = (id, t) => ({ id, firstSeenAt: t });
  const jobs = [seen('alio:1', '2026-11-30T20:00:00Z'), seen('alio:2', '2026-11-25T00:00:00Z'), seen('alio:3', '2026-12-01T13:00:00Z'), { id: 'alio:4' }, seen('alio:5', '2026-11-30T05:00:00Z')];
  const withVisit = reviewQueue(jobs, { 'alio:1': { at: T0, family: 'it' } }, '2026-11-30T00:00:00Z', now);
  assert.deepEqual([withVisit.basis, withVisit.jobs.map(j => j.id)], ['new', ['alio:1', 'alio:3', 'alio:5']]);
  const voted = reviewQueue(jobs, { 'alio:1': { at: T0, vote: 'up' } }, '2026-11-30T00:00:00Z', now);
  assert.deepEqual(voted.jobs.map(j => j.id), ['alio:3', 'alio:5']);
  const recent = reviewQueue(jobs, {}, null, now);
  assert.deepEqual([recent.basis, recent.jobs.map(j => j.id)], ['recent', ['alio:1']]);
});
