import { notificationCandidates, defaults, matchJob, familiesOf, candidatesOf } from './matching.js';
import { FAMILIES, familyLabel } from './taxonomy.js';
import { normalizeJob } from './normalize-job.js';
import { safeUrl } from './load-jobs.js';
import { dedupeJobs } from './dedupe.js';

/** 사이트 절대 주소. 빌드 인자(--site-url)나 환경변수 JOB_ALERT_SITE_URL로 바꿀 수 있다. */
export const SITE_URL = 'https://coddddin.github.io/job-alert-hub/';
/** 피드를 만드는 경력 조건: 신입(경력 필수 제외) / 전체. */
export const FEED_CAREERS = Object.freeze(['new', 'any']);
const CAREER_LABEL = { new: '신입', any: '경력 무관·전체' };
export const FEED_DAYS = 7;
export const FEED_LIMIT = 100;

const SOURCE_TAGS = { alio: '공공기관', jobkorea: '잡코리아', saramin: '사람인', wanted: '원티드' };
const sourceTag = job => SOURCE_TAGS[job.id.split(':')[0]] ?? job.source ?? '';

/** XML 1.0에서 쓸 수 없는 제어 문자를 지우고 특수문자를 이스케이프한다. */
export function escapeXml(value) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

/** 피드 파일의 사이트 상대 경로. 예: /feeds/it-new.xml */
export const feedPath = (family, career) => `/feeds/${family}-${career}.xml`;
/** 만들 피드 전체 목록(직무군 × 경력). 빌드와 개발 서버가 같은 목록을 쓴다. */
export const FEEDS = Object.freeze(FAMILIES.flatMap(family => FEED_CAREERS.map(career => Object.freeze({ family: family.id, career, path: feedPath(family.id, career) }))));
export const FEED_PATHS = new Set(FEEDS.map(feed => feed.path));

const withSlash = url => (url.endsWith('/') ? url : `${url}/`);

/** 조건에 맞는 최근 새 공고: 알림 대상 규칙(지역 제한 없음, 마감 제외) + firstSeenAt이 최근 7일, 최신순 최대 100개. */
export function feedJobs(jobs, { family, career, now }) {
  const since = now.getTime() - FEED_DAYS * 86_400_000;
  const filters = { ...defaults, family, families: [], career, region: 'all', role: 'all', remote: 'any', keyword: '', includeUnspecified: true };
  return notificationCandidates(jobs, filters)
    .map(job => ({ job, seen: Date.parse(job.firstSeenAt ?? '') }))
    .filter(({ seen }) => Number.isFinite(seen) && seen >= since && seen <= now.getTime())
    .sort((a, b) => b.seen - a.seen || a.job.id.localeCompare(b.job.id))
    .slice(0, FEED_LIMIT);
}

function describe(job, filters) {
  const candidate = matchJob(job, filters).candidate === true;
  const families = candidate ? candidatesOf(job) : familiesOf(job);
  const parts = [
    job.company,
    `경력 ${job.raw?.experience || '확인 필요'}`,
    `근무지 ${job.raw?.location || '확인 필요'}`,
    job.deadline ? `마감 ${job.deadline}` : '마감 상시·확인 필요',
    `직무 ${families.map(familyLabel).join('·') || '확인 필요'}${candidate ? ' (확인 필요)' : ''}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

/** RSS 2.0 문서 하나. jobs는 normalizeJob을 거친 공고다. */
export function renderFeed(jobs, { family, career, now, siteUrl = SITE_URL }) {
  const site = withSlash(siteUrl);
  const filters = { ...defaults, family, families: [], career, region: 'all', role: 'all', remote: 'any', keyword: '', includeUnspecified: true };
  const title = `Job Alert Hub · ${familyLabel(family)} ${CAREER_LABEL[career]} 새 공고`;
  const items = feedJobs(jobs, { family, career, now }).map(({ job, seen }) => {
    const tag = sourceTag(job);
    return `    <item>
      <title>${escapeXml(`${tag ? `[${tag}] ` : ''}${job.title}`)}</title>
      <link>${escapeXml(safeUrl(job.url) ?? site)}</link>
      <guid isPermaLink="false">${escapeXml(job.id)}</guid>
      <pubDate>${new Date(seen).toUTCString()}</pubDate>
      <description>${escapeXml(describe(job, filters))}</description>
    </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(site)}</link>
    <atom:link href="${escapeXml(new URL(feedPath(family, career).slice(1), site).href)}" rel="self" type="application/rss+xml"/>
    <description>${escapeXml(`최근 ${FEED_DAYS}일 안에 처음 올라온 ${familyLabel(family)} ${CAREER_LABEL[career]} 공고. 지역 제한 없음, 마감된 공고 제외.`)}</description>
    <language>ko</language>
    <lastBuildDate>${now.toUTCString()}</lastBuildDate>
${items.join('\n')}${items.length ? '\n' : ''}  </channel>
</rss>
`;
}

/** 스냅샷(없으면 null)에서 피드 경로 → XML 문서 표를 만든다. 최근 7일의 기준은 스냅샷 수집 시각(없으면 지금). */
export function buildFeeds(snapshot, { siteUrl = SITE_URL, now = new Date() } = {}) {
  const collected = new Date(snapshot?.collectedAt ?? NaN);
  const at = Number.isNaN(collected.getTime()) ? now : collected;
  // 화면과 같은 규칙으로 같은 공고(다른 출처·재게시)를 한 줄로 묶어, 피드에도 두 번 올라가지 않게 한다.
  const jobs = dedupeJobs((snapshot?.jobs ?? []).map(job => normalizeJob({ ...job, url: safeUrl(job.url), skills: job.tags ?? [] }, snapshot.today)));
  return new Map(FEEDS.map(feed => [feed.path, renderFeed(jobs, { ...feed, now: at, siteUrl })]));
}
