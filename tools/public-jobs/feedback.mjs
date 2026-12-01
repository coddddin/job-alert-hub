/**
 * 사용자 공고 피드백(GitHub 이슈, 라벨 `feedback`)을 읽어 검증·집계한다. 수집 워크플로가 merge-live 앞에서 실행한다.
 *
 *   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node tools/public-jobs/feedback.mjs --out feedback.json [--days 30]
 *
 * 공개 저장소라 이슈는 누구나 쓸 수 있다 = 신뢰할 수 없는 입력. 그래서
 * - 저장소 소유자가 쓴 이슈만 쓴다(작성자 login == owner, author_association == OWNER). 나머지는 개수만 남긴다.
 * - 본문에서 ```json 코드 블록 정확히 하나만 꺼내 JSON.parse하고, 허용 목록으로 엄격히 검증한다.
 *   최상위가 어긋나면 이슈 전체, 항목이 어긋나면 그 항목만 버린다. 본문 64KB, 항목 500개 상한.
 * - 검증된 값은 정해진 열거값·형식(id, 직무군 ID, ISO 시각)뿐이다. 셸·HTML·경로로 쓰지 않는다.
 * - 저장소에 아무것도 쓰지 않는다(GET만). 실패하면 0이 아닌 코드로 끝나고, 워크플로는 이 단계를 실패 허용으로 둔다.
 */
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { FAMILY_IDS } from '../../apps/web/lib/taxonomy.js';

export const LIMITS = Object.freeze({ bodyBytes: 64 * 1024, items: 500, days: 30, pages: 10 });
const ID = /^(alio|jobkorea|saramin):\d{1,20}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const VOTES = new Set(['up', 'down']);
const ISSUES = new Set(['not-hiring', 'duplicate', 'closed']);
const FAMILIES = new Set(FAMILY_IDS);
const TOP_KEYS = ['version', 'kind', 'exportedAt', 'items'];
const ITEM_KEYS = new Set(['id', 'vote', 'family', 'issue', 'at']);
/** 미래 시각은 이만큼만 봐준다(기기 시계 차이). 그보다 미래면 "가장 최근이 이긴다"를 악용할 수 있어 버린다. */
const FUTURE_SKEW_MS = 24 * 3_600_000;

const isPlain = value => typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const isIso = value => typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value));
const oneOf = (value, allowed) => value === null || value === undefined || (typeof value === 'string' && allowed.has(value));

/** 저장소 소유자가 직접 쓴 피드백 이슈인지. PR·봇·다른 작성자·협업자는 모두 아니다. */
export function isOwnerIssue(issue, owner) {
  if (!isPlain(issue) || typeof owner !== 'string' || !owner) return false;
  if (issue.pull_request !== undefined) return false;
  const login = issue.user?.login;
  if (typeof login !== 'string' || login.toLowerCase() !== owner.toLowerCase()) return false;
  if (issue.user.type !== 'User' || issue.author_association !== 'OWNER') return false;
  return Array.isArray(issue.labels) && issue.labels.some(label => (typeof label === 'string' ? label : label?.name) === 'feedback');
}

/**
 * 항목 하나를 검증해 새 객체로 돌려준다. 틀리면 null. 입력 객체를 그대로 넘기지 않는다(키 허용 목록).
 * vote·family·issue가 모두 비면 반영할 게 없으니 버린다.
 */
export function validateItem(item, { now = new Date() } = {}) {
  if (!isPlain(item)) return null;
  for (const key of Object.keys(item)) if (!ITEM_KEYS.has(key)) return null;
  const { id, vote = null, family = null, issue = null, at } = item;
  if (typeof id !== 'string' || !ID.test(id)) return null;
  if (!oneOf(vote, VOTES) || !oneOf(family, FAMILIES) || !oneOf(issue, ISSUES)) return null;
  if (!isIso(at) || Date.parse(at) > now.getTime() + FUTURE_SKEW_MS) return null;
  if (vote === null && family === null && issue === null) return null;
  return { id, vote, family, issue, at: new Date(Date.parse(at)).toISOString() };
}

/**
 * 이슈 본문 → `{ items, rejected }` 또는 `{ reason }`(이슈 전체 거부).
 * 코드 블록은 ```json으로 여는 것 정확히 하나여야 한다(여러 개면 어느 것이 진짜인지 모르니 거부).
 */
export function parseFeedback(body, { now = new Date() } = {}) {
  if (typeof body !== 'string' || !body) return { reason: 'empty body' };
  if (Buffer.byteLength(body, 'utf8') > LIMITS.bodyBytes) return { reason: 'body too large' };
  const fences = body.split('```').length - 1;
  if (fences !== 2) return { reason: `expected one code block, found ${fences} fences` };
  const match = /```json[ \t]*\r?\n([\s\S]*?)```/.exec(body);
  if (!match) return { reason: 'code block is not json' };
  let data;
  try { data = JSON.parse(match[1]); } catch { return { reason: 'invalid json' }; }
  if (!isPlain(data)) return { reason: 'not an object' };
  const keys = Object.keys(data);
  if (keys.length !== TOP_KEYS.length || !TOP_KEYS.every(key => Object.hasOwn(data, key))) return { reason: 'unexpected keys' };
  if (data.version !== 1 || data.kind !== 'job-alert-feedback') return { reason: 'unknown version or kind' };
  if (!isIso(data.exportedAt)) return { reason: 'invalid exportedAt' };
  if (!Array.isArray(data.items) || data.items.length > LIMITS.items) return { reason: 'items missing or too many' };
  const items = [];
  let rejected = 0;
  for (const raw of data.items) {
    const item = validateItem(raw, { now });
    if (item) items.push(item); else rejected += 1;
  }
  return { items, rejected };
}

/** 같은 공고는 가장 최근 `at`이 이긴다. 같은 시각이면 먼저 본 것을 둔다. id 순으로 정렬해 결과가 실행마다 같다. */
export function aggregate(lists) {
  const latest = new Map();
  for (const items of lists) {
    for (const item of items) {
      const before = latest.get(item.id);
      if (!before || Date.parse(item.at) > Date.parse(before.at)) latest.set(item.id, item);
    }
  }
  return [...latest.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * 최근 `days`일 안에 갱신된 열린·닫힌 feedback 이슈를 REST로 읽는다(GET만, 페이지 상한 LIMITS.pages).
 * `fetchImpl`을 받아 네트워크 없이 시험할 수 있다. 결과는 개수와 집계된 항목뿐이다.
 */
export async function fetchFeedback({ repository, owner, token, days = LIMITS.days, now = new Date(), fetchImpl = fetch }) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) throw new Error('invalid repository');
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'job-alert-hub-feedback' };
  if (token) headers.authorization = `Bearer ${token}`;
  const counts = { issues: 0, accepted: 0, ignored: 0, rejected: 0, rejectedItems: 0 };
  const lists = [];
  for (let page = 1; page <= LIMITS.pages; page += 1) {
    const url = new URL(`https://api.github.com/repos/${repository}/issues`);
    for (const [key, value] of Object.entries({ labels: 'feedback', state: 'all', since, per_page: '100', page: String(page) })) url.searchParams.set(key, value);
    const response = await fetchImpl(url, { headers });
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('unexpected GitHub response');
    for (const issue of batch) {
      if (issue?.pull_request !== undefined) continue;
      counts.issues += 1;
      if (!isOwnerIssue(issue, owner)) { counts.ignored += 1; continue; }
      const result = parseFeedback(issue.body, { now });
      if (result.reason) { counts.rejected += 1; continue; }
      counts.accepted += 1;
      counts.rejectedItems += result.rejected;
      lists.push(result.items);
    }
    if (batch.length < 100) break;
  }
  return { counts, items: aggregate(lists) };
}

/** merge-live가 읽는 집계 파일. 우리 출력이어도 다시 검증한다(파일이 바뀌었을 수 있다). */
export function readAggregate(data, { now = new Date() } = {}) {
  if (!isPlain(data) || data.version !== 1 || data.kind !== 'job-alert-feedback-aggregate' || !Array.isArray(data.items)) return [];
  return aggregate([data.items.slice(0, 50_000).map(item => validateItem(item, { now })).filter(Boolean)]);
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, days: { type: 'string' } } });
  if (!values.out) throw new Error('Usage: feedback.mjs --out feedback.json [--days 30]');
  const days = Math.min(Math.max(Number.parseInt(values.days ?? String(LIMITS.days), 10) || LIMITS.days, 1), 90);
  const repository = process.env.GITHUB_REPOSITORY ?? '';
  const owner = process.env.GITHUB_REPOSITORY_OWNER ?? repository.split('/')[0];
  const { counts, items } = await fetchFeedback({ repository, owner, token: process.env.GITHUB_TOKEN, days });
  await writeFile(values.out, `${JSON.stringify({ version: 1, kind: 'job-alert-feedback-aggregate', generatedAt: new Date().toISOString(), items })}\n`);
  // 이슈 내용은 남기지 않는다. 개수만.
  console.log(`feedback issues ${counts.issues}: owner ${counts.accepted}, ignored ${counts.ignored}, rejected ${counts.rejected}; items ${items.length} (rejected items ${counts.rejectedItems})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
