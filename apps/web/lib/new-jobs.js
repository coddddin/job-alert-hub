/**
 * 지난 방문 이후 새로 들어온 공고. 지난 방문 시각이 없으면(첫 방문) 아무것도 새 공고로 치지 않고,
 * 공고에 firstSeenAt이 없거나 읽을 수 없어도 새 공고로 치지 않는다.
 */
export function isNewJob(job, lastVisit) {
  const since = Date.parse(lastVisit ?? '');
  const seen = Date.parse(job?.firstSeenAt ?? '');
  return Number.isFinite(since) && Number.isFinite(seen) && seen > since;
}

export function countNew(jobs, lastVisit) {
  return jobs.filter(job => isNewJob(job, lastVisit)).length;
}

/** 이 시간 안에 다시 열면(새로고침 포함) 같은 방문으로 보고 NEW 기준을 유지한다. */
export const SAME_VISIT_MS = 30 * 60_000;

/**
 * 이번 방문의 NEW 기준 시각과 저장할 값. `lastActive`는 페이지를 연 마지막 시각이다.
 * 마지막으로 연 지 30분이 넘었으면 그때가 지난 방문이고, 30분 안이면(새로고침) 기준을 그대로 둔다.
 * 첫 방문이면 기준은 null(아무것도 새 공고로 치지 않는다).
 */
export function nextVisit({ lastVisit = null, lastActive = null } = {}, now = Date.now()) {
  const active = Date.parse(lastActive ?? '');
  const sameVisit = Number.isFinite(active) && now - active < SAME_VISIT_MS;
  return {
    lastVisit: sameVisit || !Number.isFinite(active) ? lastVisit : new Date(active).toISOString(),
    lastActive: new Date(now).toISOString(),
  };
}

