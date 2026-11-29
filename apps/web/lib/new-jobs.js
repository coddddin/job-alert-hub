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
