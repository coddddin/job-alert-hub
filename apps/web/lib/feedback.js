import { matchJob } from './matching.js';
import { FAMILY_IDS } from './taxonomy.js';
import { isNewJob } from './new-jobs.js';

/**
 * 공고 피드백(👍👎·직무 정정·문제 신고). 브라우저 저장 형식과 내보내기 형식의 검증을 한곳에 둔다.
 * 서버 쪽 검증도 같은 규칙을 쓴다: `validateExport`.
 *
 * 저장: `{ [jobId]: { vote?, family?, issue?, at } }` · 내보내기: `{ version: 1, kind: 'job-alert-feedback', exportedAt, items }`
 */
export const FEEDBACK_ID = /^(?:alio|jobkorea|saramin):\d+$/;
export const VOTES = Object.freeze(['up', 'down']);
export const ISSUES = Object.freeze(['not-hiring', 'duplicate', 'closed']);
export const ISSUE_LABELS = Object.freeze({ 'not-hiring': '채용 아님', duplicate: '중복', closed: '마감됨' });
export const MAX_FEEDBACK = 2000;
export const MAX_ITEMS = 500;
export const ISSUE_URL = 'https://github.com/coddddin/job-alert-hub/issues/new';
export const MAX_URL = 6000;

const iso = value => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};

/** 공고 하나의 피드백. 알 수 있는 값만 남기고, 시각이 없으면 버린다(null). 값이 하나도 없는 항목은 취소 기록으로 남긴다. */
export function sanitizeEntry(value) {
  const at = iso(value?.at);
  if (!at) return null;
  const entry = { at };
  if (VOTES.includes(value.vote)) entry.vote = value.vote;
  if (FAMILY_IDS.includes(value.family)) entry.family = value.family;
  if (ISSUES.includes(value.issue)) entry.issue = value.issue;
  return entry;
}

/** 저장된 피드백 전체. 잘못된 공고 ID·값은 버리고, 2000개를 넘으면 오래된 것부터 버린다. */
export function sanitizeFeedback(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = [];
  for (const [id, raw] of Object.entries(value)) {
    const entry = FEEDBACK_ID.test(id) ? sanitizeEntry(raw) : null;
    if (entry) entries.push([id, entry]);
  }
  entries.sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at));
  return Object.fromEntries(entries.slice(0, MAX_FEEDBACK));
}

/** 피드백 하나를 바꾼다. 같은 값을 다시 고르면 취소. 새 객체를 돌려준다(원본 불변). */
export function setFeedback(feedback, id, field, value, now = new Date()) {
  const allowed = { vote: VOTES, family: FAMILY_IDS, issue: ISSUES }[field];
  if (!FEEDBACK_ID.test(id) || !allowed) return feedback;
  const entry = { ...feedback[id] };
  if (value === null || entry[field] === value) delete entry[field];
  else if (allowed.includes(value)) entry[field] = value;
  else return feedback;
  entry.at = now.toISOString();
  return sanitizeFeedback({ ...feedback, [id]: entry });
}

/** 보내지 않은 항목: 마지막으로 보낸 시각 뒤에 바뀐 것. */
export function pendingItems(feedback, sentAt = null) {
  const since = Date.parse(sentAt ?? '');
  return Object.entries(feedback)
    .filter(([, entry]) => !Number.isFinite(since) || Date.parse(entry.at) > since)
    .sort((a, b) => Date.parse(a[1].at) - Date.parse(b[1].at))
    .map(([id, entry]) => ({ id, vote: entry.vote ?? null, family: entry.family ?? null, issue: entry.issue ?? null, at: entry.at }));
}

/**
 * 내보내기 JSON. 한 번에 500개까지(오래된 것부터)이고, 남은 것은 다음에 보낸다.
 * `sentAt`은 이번에 담은 마지막 항목의 시각이다. 공고 제목·회사 같은 내용은 넣지 않는다.
 */
export function buildExport(feedback, sentAt = null, now = new Date()) {
  const all = pendingItems(feedback, sentAt);
  const items = all.slice(0, MAX_ITEMS);
  return {
    payload: { version: 1, kind: 'job-alert-feedback', exportedAt: now.toISOString(), items },
    count: items.length,
    remaining: all.length - items.length,
    sentAt: items.length ? items[items.length - 1].at : null,
  };
}

/** 내보내기 JSON 검증(서버와 같은 규칙). 맞으면 `{ ok: true, items }`, 아니면 `{ ok: false, error }`. */
export function validateExport(value) {
  const fail = error => ({ ok: false, error });
  if (!value || typeof value !== 'object') return fail('not-object');
  if (value.version !== 1) return fail('version');
  if (value.kind !== 'job-alert-feedback') return fail('kind');
  if (!iso(value.exportedAt)) return fail('exportedAt');
  if (!Array.isArray(value.items) || value.items.length > MAX_ITEMS) return fail('items');
  const items = [];
  for (const item of value.items) {
    if (!item || typeof item !== 'object' || !FEEDBACK_ID.test(item.id)) return fail('id');
    if (item.vote !== null && !VOTES.includes(item.vote)) return fail('vote');
    if (item.family !== null && !FAMILY_IDS.includes(item.family)) return fail('family');
    if (item.issue !== null && !ISSUES.includes(item.issue)) return fail('issue');
    if (!iso(item.at)) return fail('at');
    items.push({ id: item.id, vote: item.vote, family: item.family, issue: item.issue, at: iso(item.at) });
  }
  return { ok: true, items };
}

/** 새 이슈 주소. 전체 주소가 6000자를 넘으면 본문을 빼고 `tooLong`으로 알린다(JSON은 클립보드로 보낸다). */
export function issueUrl(payload) {
  const day = payload.exportedAt.slice(0, 10);
  const title = `공고 피드백 ${payload.items.length}건 (${day})`;
  const base = `${ISSUE_URL}?labels=feedback&title=${encodeURIComponent(title)}`;
  const json = JSON.stringify(payload);
  const full = `${base}&body=${encodeURIComponent('```json\n' + json + '\n```')}`;
  return full.length <= MAX_URL ? { url: full, tooLong: false, json } : { url: base, tooLong: true, json };
}

/** 이슈 본문에서 내보내기 JSON을 꺼낸다(```json 코드 블록 하나). 없거나 깨졌으면 null. */
export function extractExport(body) {
  const match = /```json\n([\s\S]*?)\n```/.exec(body ?? '');
  try { return match ? JSON.parse(match[1]) : null; } catch { return null; }
}

/** 사용자가 직무를 고친 공고는 그 직무로, 분류 근거는 '사용자'로 본다(후보·모델 추정 표시를 걷어 낸다). */
export function effectiveJob(job, entry) {
  if (!entry?.family) return job;
  return { ...job, families: [entry.family], classification: { method: 'user', evidence: [], candidates: [] } };
}

/** 맞춤 판정에 피드백을 더한다. "채용 아님" 신고는 제외, 직무 정정은 정정한 직무로 판정한다. */
export function judge(job, filters, entry) {
  if (entry?.issue === 'not-hiring') return { status: 'exclude', reason: '내가 채용 아님 표시' };
  return matchJob(effectiveJob(job, entry), filters);
}

/** 👎로 관심 없음 표시한 공고. */
export const isDisliked = entry => entry?.vote === 'down';

const DAY_MS = 86_400_000;

/**
 * 훑어보기 대상: 지난 방문 이후 새 공고(NEW). 없으면 최근 24시간에 처음 본 공고.
 * 이미 👍/👎를 남긴 공고는 뺀다. `basis`는 어느 기준이었는지.
 */
export function reviewQueue(jobs, feedback, lastVisit, now = Date.now()) {
  const fresh = jobs.filter(job => isNewJob(job, lastVisit));
  const basis = fresh.length ? 'new' : 'recent';
  const pool = fresh.length ? fresh : jobs.filter(job => {
    const seen = Date.parse(job.firstSeenAt ?? '');
    return Number.isFinite(seen) && seen <= now && now - seen < DAY_MS;
  });
  return { basis, jobs: pool.filter(job => !feedback[job.id]?.vote) };
}
