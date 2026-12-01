import { CAREERS, defaults, FAMILY_FILTERS, REGIONS, REMOTES, ROLES } from './matching.js';
import { FAMILY_IDS } from './taxonomy.js';
import { defaultSort, sanitizeSort } from './sort.js';
import { sanitizeFeedback } from './feedback.js';
export const storageKey = 'job-alert-hub:prototype:v1';
export function initialState() {
  // profile: 첫 방문 질문의 답. null이면 아직 묻지 않았다. skipped면 건너뛰었다.
  return { version: 1, profile: null, filters: { ...defaults }, notifications: { ...defaults, includeUnspecified: false, frequency: 'hourly', email: true, kakao: true }, bookmarks: [], applications: {}, sort: { ...defaultSort }, lastVisit: null, lastActive: null, soonDismissed: null, feedback: {}, feedbackSentAt: null, showDisliked: false, recent: [] };
}
/** 샘플(`sample-1`)과 수집 공고(`alio:306649`) ID. */
const JOB_ID = /^(?:sample-\d+|[a-z]+:\d+)$/;
/** 지난 방문 시각: 읽을 수 있는 날짜 문자열만 ISO로 정규화하고, 아니면 null(첫 방문으로 취급). */
export function sanitizeVisit(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
/** 마감 임박 안내를 닫은 날(YYYY-MM-DD). 실제 있는 날짜만 받고 아니면 null. */
export function sanitizeDay(value) {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? value : null;
}
export function sanitizeState(value) {
  const clean = initialState();
  if (!value || value.version !== 1) return clean;
  for (const key of ['filters', 'notifications']) {
    const source = value[key];
    if (!source || typeof source !== 'object') continue;
    if (ROLES.includes(source.role)) clean[key].role = source.role;
    if (REGIONS.includes(source.region)) clean[key].region = source.region;
    if (typeof source.includeUnspecified === 'boolean') clean[key].includeUnspecified = source.includeUnspecified;
    if (typeof source.keyword === 'string') clean[key].keyword = source.keyword.slice(0, 100);
    if (FAMILY_FILTERS.includes(source.family)) clean[key].family = source.family;
    if (Array.isArray(source.families)) clean[key].families = [...new Set(source.families.filter(id => FAMILY_IDS.includes(id)))];
    if (CAREERS.includes(source.career)) clean[key].career = source.career;
    if (REMOTES.includes(source.remote)) clean[key].remote = source.remote;
  }
  clean.sort = sanitizeSort(value.sort);
  clean.lastVisit = sanitizeVisit(value.lastVisit);
  clean.lastActive = sanitizeVisit(value.lastActive);
  clean.soonDismissed = sanitizeDay(value.soonDismissed);
  clean.feedback = sanitizeFeedback(value.feedback);
  clean.feedbackSentAt = sanitizeVisit(value.feedbackSentAt);
  clean.showDisliked = value.showDisliked === true;
  if (Array.isArray(value.recent)) clean.recent = [...new Set(value.recent.filter(id => typeof id === 'string' && JOB_ID.test(id)))].slice(0, 20);
  const p = value.profile;
  if (p && typeof p === 'object') {
    const families = Array.isArray(p.families) ? [...new Set(p.families.filter(id => FAMILY_IDS.includes(id)))] : [];
    if (p.skipped === true) clean.profile = { skipped: true };
    else if (families.length && CAREERS.includes(p.career) && REGIONS.includes(p.region)) clean.profile = { families, career: p.career, region: p.region };
  }
  const n = value.notifications || {};
  if (['hourly', 'daily'].includes(n.frequency)) clean.notifications.frequency = n.frequency;
  for (const channel of ['email', 'kakao']) if (typeof n[channel] === 'boolean') clean.notifications[channel] = n[channel];
  if (Array.isArray(value.bookmarks)) clean.bookmarks = [...new Set(value.bookmarks.filter(id => typeof id === 'string' && JOB_ID.test(id)))];
  if (value.applications && typeof value.applications === 'object') {
    for (const [id, status] of Object.entries(value.applications)) {
      if (JOB_ID.test(id) && ['검토 중', '지원 예정', '지원 완료', '합격', '불합격', '지원 철회'].includes(status)) clean.applications[id] = status;
    }
  }
  return clean;
}
