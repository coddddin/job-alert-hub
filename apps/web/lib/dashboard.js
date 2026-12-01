import { countNew } from './new-jobs.js';
import { dueSoon } from './scrap-calendar.js';

/** 대시보드는 이 폭 이상에서만 보인다. styles.css의 미디어 쿼리와 같은 값. */
export const DASH_MIN_WIDTH = 1800;
export const DASH_QUERY = `(min-width: ${DASH_MIN_WIDTH}px)`;
export const DUE_LIMIT = 5;
export const RECENT_LIMIT = 5;
export const RECENT_STORE_MAX = 20;
export const DASH_STATUSES = Object.freeze(['지원 예정', '지원 완료', '합격', '불합격']);

/** 최근 본 공고 목록 앞에 `id`를 넣는다(중복은 앞으로 당김, 최대 20개). */
export function pushRecent(recent, id) {
  return [id, ...recent.filter(value => value !== id)].slice(0, RECENT_STORE_MAX);
}

/** 지금 공고 목록에 있는 지원 상태만 칸별로 센다. */
export function applicationCounts(applications, jobs) {
  const ids = new Set(jobs.map(job => job.id));
  const counts = Object.fromEntries(DASH_STATUSES.map(status => [status, 0]));
  for (const [id, status] of Object.entries(applications)) if (ids.has(id) && status in counts) counts[status] += 1;
  return counts;
}

/** 최근 본 순서대로 공고를 돌려준다. 목록에서 사라진 공고는 건너뛴다. */
export function recentJobs(jobs, recent, limit = RECENT_LIMIT) {
  const byId = new Map(jobs.map(job => [job.id, job]));
  return recent.map(id => byId.get(id)).filter(Boolean).slice(0, limit);
}

/** 마감 임박 스크랩: 마감 빠른 순(같으면 id순), 최대 5개와 전체 건수. */
export function dueScraps(jobs, bookmarks, today, limit = DUE_LIMIT) {
  const all = dueSoon(jobs, bookmarks, today).sort((a, b) => a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id));
  return { jobs: all.slice(0, limit), total: all.length };
}

/** 대시보드에 보일 숫자와 목록을 한 번에 계산한다. */
export function dashboardSummary({ jobs, lastVisit, bookmarks, applications, recent, today }) {
  return {
    newCount: countNew(jobs, lastVisit),
    due: dueScraps(jobs, bookmarks, today),
    applications: applicationCounts(applications, jobs),
    recent: recentJobs(jobs, recent),
  };
}
