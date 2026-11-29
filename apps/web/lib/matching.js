import { matchesRegion, SIDO } from 'kr-job-parser';
import { FAMILY_IDS, familyLabel, IT_ROLES } from './taxonomy.js';

/** IT·개발의 세부 직무 필터. 다른 직무군에는 적용하지 않는다. */
export const ROLES = Object.freeze(['all', ...IT_ROLES]);
/** 시·도 목록은 파서가 아는 값을 그대로 쓴다. 필터와 해석 규칙이 어긋나지 않게 하려고. */
export const REGIONS = Object.freeze(['all', ...SIDO]);
/** 직무군 필터: 내 관심 직무(첫 방문 때 고른 것), 전체, 또는 직무군 하나. */
export const FAMILY_FILTERS = Object.freeze(['mine', 'all', ...FAMILY_IDS]);
/** 경력 단계: 신입(경력 필수 공고 제외), 경력(신입 공고도 포함), 상관없음. */
export const CAREERS = Object.freeze(['new', 'experienced', 'any']);
/** 근무 형태: 전체, 재택 가능(전면+병행), 전면 재택. */
export const REMOTES = Object.freeze(['any', 'possible', 'full']);

// 첫 방문 질문에 답하지 않은 사람은 예전처럼 IT·개발 신입 기준으로 본다.
export const defaults = Object.freeze({ family: 'it', families: Object.freeze([]), role: 'all', region: '서울', career: 'new', remote: 'any', includeUnspecified: true, keyword: '' });

/** 공고의 직무군. 예전 스냅샷은 개발 공고만 알 수 있다. 모르면 빈 목록. */
export function familiesOf(job) {
  return job.families ?? (job.kind === 'development' ? ['it'] : []);
}

/** 확정하지 못했지만 근거가 있는 직무군 후보(예: 개발 신호가 있는 미분류 잡코리아 공고). */
export function candidatesOf(job) {
  return job.classification?.candidates ?? [];
}

/**
 * 선택한 직무군에 드는지: 'yes' | 'no' | 'estimated'(모델 추정으로 해당) | 'candidate'(후보로 해당) | 'unknown'(분류 대기).
 * 후보 표시는 모델 추정보다 앞선다: 모델이 다른 직무군으로 추정해도 내 직무군 후보면 놓치지 않는다.
 */
export function familyFit(job, filters) {
  const choice = filters.family ?? defaults.family;
  const wanted = choice === 'mine' ? (filters.families ?? []) : choice === 'all' ? [] : [choice];
  if (!wanted.length) return 'yes';
  const families = familiesOf(job);
  const candidate = candidatesOf(job).some(family => wanted.includes(family));
  if (!families.length) return candidate ? 'candidate' : 'unknown';
  if (!families.some(family => wanted.includes(family))) return candidate ? 'candidate' : 'no';
  if (job.classification?.method !== 'model') return 'yes';
  return candidate ? 'candidate' : 'estimated';
}

/**
 * 선택한 근무 형태에 드는지: 'yes' | 'no' | 'unknown'.
 * 근무지를 하나도 읽지 못했거나 "외 N곳"처럼 숨은 근무지가 있으면 재택 여부를 알 수 없다('unknown').
 */
/** 제목·꼬리표의 재택 표기. "원격운영"처럼 근무 방식이 아닌 "원격"은 뺀다. */
const REMOTE_TEXT = /재택|리모트|원격\s*근무|remote/i;
const HYBRID_TEXT = /가능|병행|혼합|하이브리드|hybrid|\bor\b|또는|선택/i;

/**
 * 공고의 재택 여부: 'full' | 'partial' | 'none'.
 * 근무지 칸에서 읽은 값을 먼저 쓰고, 없으면 제목·꼬리표를 본다(실데이터 근무지 칸에는 재택 표기가 거의 없고 제목에 있다).
 * 제목에 재택이 있으면서 "가능·병행·or" 같은 말이 함께 있으면 병행, 아니면 전면 재택으로 본다.
 */
export function remoteOf(job) {
  const location = job.location ?? job.parsed?.location;
  if (location?.remote === 'full' || location?.remote === 'partial') return location.remote;
  const text = [job.title, ...(job.skills ?? []), ...(job.tags ?? [])].join(' ');
  const match = REMOTE_TEXT.exec(text);
  if (!match) return 'none';
  return HYBRID_TEXT.test(text) ? 'partial' : 'full';
}

export function remoteFit(job, filters) {
  const wanted = filters.remote ?? defaults.remote;
  if (wanted === 'any') return 'yes';
  const location = job.location ?? job.parsed?.location;
  const remote = remoteOf(job);
  if (remote === 'full' || (remote === 'partial' && wanted === 'possible')) return 'yes';
  if (!location || location.places.length === 0 || location.others !== 0) return 'unknown';
  return 'no';
}

function keywordFit(job, keyword) {
  const searchable = [job.title, job.company, ...job.skills].join(' ').toLocaleLowerCase();
  return keyword.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean).every(word => searchable.includes(word));
}

/** 전체 탭: 지원 가능 여부는 따지지 않고 직무·지역·검색어로만 거른다. */
export function matchesCatalogFilters(job, filters) {
  if (familyFit(job, filters) === 'no') return false;
  if (filters.role !== 'all' && job.role !== filters.role) return false;
  if (!filters.includeUnspecified && job.experience === 'unspecified') return false;
  if (filters.region !== 'all' && matchesRegion(job.location, filters.region) === 'no') return false;
  // 전체 탭은 재택이 확인된 공고만 보인다. 근무지를 못 읽었다고 재택일 가능성이 높아지지 않는다(재택 표기는 주로 제목에 있다).
  // 확인이 필요한 공고는 맞춤 탭의 확인 필요에 남긴다(matchJob).
  if (remoteFit(job, filters) !== 'yes') return false;
  return keywordFit(job, filters.keyword);
}

const careerLabel = { new: '신입 지원 가능', experienced: '경력 지원 가능', any: '경력 조건 무관' };

/** 맞춤 탭과 알림: 내 직무·경력·지역에서 지금 지원할 수 있는지. */
export function matchJob(job, filters = defaults) {
  if (job.closed) return { status: 'exclude', reason: '마감된 공고' };
  if (job.kind === 'training' || job.classification?.nonHiring) return { status: 'exclude', reason: '채용공고 아님(교육·광고)' };
  const family = familyFit(job, filters);
  if (family === 'no') return { status: 'exclude', reason: '관심 직무 아님' };
  if (filters.role !== 'all' && job.role !== filters.role) return { status: 'exclude', reason: '선택한 세부 직무 아님' };
  const career = filters.career ?? 'new';
  if (career === 'new' && job.experience === 'experienced') return { status: 'exclude', reason: '경력 필수' };
  if (job.experience === 'unspecified' && !filters.includeUnspecified) return { status: 'exclude', reason: '경력무관 제외 설정' };
  // 근무지 판단은 kr-job-parser에 맡긴다. "외 2곳"처럼 숨은 근무지가 있으면 'unknown'이 된다.
  const region = filters.region === 'all' ? 'yes' : matchesRegion(job.location, filters.region);
  if (region === 'no') return { status: 'exclude', reason: '선택한 근무지 아님' };
  const remote = remoteFit(job, filters);
  if (remote === 'no') return { status: 'exclude', reason: '재택 아님' };
  if (!keywordFit(job, filters.keyword)) return { status: 'exclude', reason: '검색어 불일치' };
  // 직무를 모르는 공고는 버리지 않고 확인 필요로 둔다. 알림에는 넣지 않는다.
  if (family === 'candidate') return { status: 'review', reason: `${candidatesOf(job).map(familyLabel).join('·')} 후보 · 직무 확인 필요`, candidate: true };
  if (family === 'unknown') return { status: 'review', reason: '직무 분류 대기 · 원문에서 직무 확인' };
  if (family === 'estimated') return { status: 'review', reason: `${familiesOf(job).map(familyLabel).join('·')} 추정 · 직무 확인 필요`, estimated: true };
  // 재택을 원하는데 근무지 정보로 재택 여부를 알 수 없으면 버리지 않고 확인 필요로 둔다.
  if (remote === 'unknown') return { status: 'review', reason: '재택 여부 확인 필요' };
  if (job.experience === 'unknown' || job.ambiguous || region === 'unknown') {
    return { status: 'review', reason: '근무지 또는 지원 조건 확인 필요' };
  }
  const families = familiesOf(job).map(familyLabel).join('·');
  const remoteLabel = { possible: ' · 재택 가능', full: ' · 전면 재택' }[filters.remote] ?? '';
  return { status: 'match', reason: `${families} · ${filters.region === 'all' ? '지역 제한 없음' : filters.region + ' 근무'} · ${job.experience === 'unspecified' ? '경력무관' : careerLabel[career]}${remoteLabel}` };
}

/**
 * 알림 대상: 직무를 확정한 일치 공고 + 내 직무군 후보인 공고(놓치지 않게, 화면에서 "확인 필요"로 표시).
 * 모델 추정만으로는 알림에 넣지 않는다(설계 8.6). 모델이 추정한 공고도 후보 표시가 있으면 후보로 들어간다.
 */
export function notificationCandidates(jobs, filters, bookmarksOnly = null) {
  return jobs.filter(job => {
    if (bookmarksOnly && !bookmarksOnly.includes(job.id)) return false;
    const result = matchJob(job, filters);
    return result.status === 'match' || result.candidate === true;
  });
}
