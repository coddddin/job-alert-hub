import { cleanCompanyName } from './company-links.js';

/**
 * 같은 공고 묶기.
 *
 * 출처가 늘면서 같은 공고가 두 번 보이는 일이 생겼다. 사람인과 잡코리아에 같은 공고가 함께 올라오거나,
 * 한 사이트에서 같은 공고를 마감일만 바꿔 다시 올리는 경우다. 화면과 알림에는 한 줄만 남기고,
 * 나머지는 `duplicates`로 붙여 상세에서 다른 출처로 이동할 수 있게 한다.
 *
 * 회사 이름(법인 표기 제외)·제목(공백·괄호·문장부호 제외)·근무 시·도가 모두 같아야 같은 공고로 본다.
 * 근무 시·도까지 보는 이유: 같은 제목으로 지역만 달리 낸 공고를 하나로 합쳐 버리지 않으려고.
 */

const TITLE_NOISE = /[\s[\](){}（）【】〔〕<>《》「」『』'"‘’“”·•.,/\\|_~\-–—:;!?+＋&]+/g;

/** 같은 공고인지 비교할 열쇠. 회사나 제목이 비면 null(묶지 않는다). */
export function dedupeKey(job) {
  const company = cleanCompanyName(job?.company).toLocaleLowerCase().replace(/\s+/g, '');
  const title = String(job?.title ?? '').toLocaleLowerCase().replace(TITLE_NOISE, '');
  if (!company || !title) return null;
  const sido = [...new Set((job.locations ?? []))].sort().join(',');
  return `${company}|${title}|${sido}`;
}

const sourceOf = job => String(job.id).split(':')[0];

/** 마감일이 늦을수록 앞. 마감일이 없는 공고(상시·채용 시 마감)는 가장 늦은 것으로 본다. */
const deadlineRank = job => job.deadline ?? '9999-12-31';

/**
 * 묶음에서 화면에 남길 공고를 고른다.
 * 1. 사용자가 스크랩하거나 지원 상태를 적은 공고(`prefer`): 저장한 기록이 사라지지 않게.
 * 2. 마감되지 않은 공고.
 * 3. 마감일이 늦은 공고: 다시 올린 공고가 있으면 새 공고로 지원하게.
 * 같으면 먼저 수집된 순서를 따른다.
 */
function pickPrimary(group, prefer) {
  return group.reduce((best, job) => {
    const score = candidate => [prefer.has(candidate.id) ? 1 : 0, candidate.closed ? 0 : 1];
    const [a, b] = [score(job), score(best)];
    if (a[0] !== b[0]) return a[0] > b[0] ? job : best;
    if (a[1] !== b[1]) return a[1] > b[1] ? job : best;
    return deadlineRank(job) > deadlineRank(best) ? job : best;
  });
}

/** 가장 이른 처음 본 시각. 출처를 옮겨 다시 올라온 공고를 NEW로 다시 띄우지 않게. */
function earliestSeen(group) {
  const times = group.map(job => Date.parse(job.firstSeenAt ?? '')).filter(Number.isFinite);
  return times.length ? new Date(Math.min(...times)).toISOString() : undefined;
}

/**
 * @template {{ id: string, company?: string, title?: string, locations?: string[], deadline?: string | null, closed?: boolean, firstSeenAt?: string, url?: string | null, applyUrl?: string | null, source?: string }} J
 * @param {J[]} jobs normalizeJob을 거친 공고
 * @param {{ prefer?: Iterable<string> }} [options]
 * @returns {(J & { duplicates?: { id: string, source: string, sourceKey: string, url: string | null, deadline: string | null }[] })[]}
 *   입력 순서를 지키되 묶음은 처음 나온 자리에 한 줄만 남긴다.
 */
export function dedupeJobs(jobs, { prefer = [] } = {}) {
  const preferSet = new Set(prefer);
  const groups = new Map();
  const order = [];
  for (const job of jobs) {
    const key = dedupeKey(job);
    if (key === null) { order.push([job]); continue; }
    let group = groups.get(key);
    if (!group) { group = []; groups.set(key, group); order.push(group); }
    group.push(job);
  }
  return order.map(group => {
    if (group.length === 1) return group[0];
    const primary = pickPrimary(group, preferSet);
    const firstSeenAt = earliestSeen(group);
    return {
      ...primary,
      ...(firstSeenAt ? { firstSeenAt } : {}),
      duplicates: group.filter(job => job !== primary).map(job => ({
        id: job.id,
        source: job.source ?? '',
        sourceKey: sourceOf(job),
        url: job.applyUrl ?? job.url ?? null,
        deadline: job.deadline ?? null,
      })),
    };
  });
}
