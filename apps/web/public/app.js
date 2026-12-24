import { isStale, loadJobs } from './lib/load-jobs.js';
import { candidatesOf, CAREERS, defaults, familiesOf, matchJob, matchesCatalogFilters, notificationCandidates, REGIONS, REMOTES, ROLES } from './lib/matching.js';
import { FAMILIES, familyLabel } from './lib/taxonomy.js';
import { initialState, sanitizeState, storageKey } from './lib/state.js';
import { calendarUrl, EDUCATION, PERIODS } from './lib/calendar.js';
import { experienceRank, nextSort, sortJobs, STATUS_RANK } from './lib/sort.js';
import { siteLinks } from './lib/site-links.js';
import { companyLinks } from './lib/company-links.js';
import { countNew, isNewJob, nextVisit } from './lib/new-jobs.js';
import { feedPath } from './lib/feed.js';
import { dueSoon, scrapCalendar } from './lib/scrap-calendar.js';
import { buildExport, effectiveJob, isDisliked, ISSUE_LABELS, ISSUES, issueUrl, judge, reviewQueue, setFeedback } from './lib/feedback.js';
import { HOVER_DELAY_MS, keepSelection, PANE_QUERY } from './lib/preview-pane.js';
import { dashboardSummary, DASH_STATUSES, pushRecent } from './lib/dashboard.js';
import { dedupeJobs } from './lib/dedupe.js';

const data = await loadJobs({ search: location.search });
const { today } = data;
const live = data.mode === 'live';
const sourceKey = job => job.id.split(':')[0];
const sourceNames = new Map(data.sources.map(source => [source.name, source.label]));
const sourceName = job => sourceNames.get(sourceKey(job)) ?? job.source;
// 목록에서 한눈에 출처를 구분하는 짧은 이름. 새 출처는 여기에 추가하고, 없으면 출처 라벨의 앞부분을 쓴다.
const SOURCE_TAGS = { alio: '공공기관', jobkorea: '잡코리아', saramin: '사람인', wanted: '원티드' };
const sourceTag = job => SOURCE_TAGS[sourceKey(job)] ?? sourceName(job).replace(/\s*\(.*\)$/, '');
const sourceBadge = job => `<span class="source-tag" data-source="${escape(sourceKey(job))}">${escape(sourceTag(job))}</span>`;
// ALIO 외 출처가 하나라도 있으면 전체 탭·출처 필터를 켠다.
const catalog = live && data.jobs.some(job => sourceKey(job) !== 'alio');
const kst = value => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
const sourceLabel = source => `${source.label}${isStale(source.collectedAt) ? ' (오래된 데이터)' : ''}`;

const $ = selector => document.querySelector(selector);
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const statusLabel = { match: '일치', review: '확인', exclude: '제외' };

let state = initialState();
let storageAvailable = true;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  state = sanitizeState(saved);
  if (catalog && !saved?.filters) state.filters.region = 'all';
} catch { storageAvailable = false; }
// 같은 회사·제목·근무지 공고(다른 출처에 함께 올라오거나 다시 올린 공고)는 한 줄로 묶는다.
// 스크랩·지원 상태를 적은 공고를 남겨서 저장한 기록이 사라지지 않게 한다.
const jobs = dedupeJobs(data.jobs, { prefer: [...state.bookmarks, ...Object.keys(state.applications)] });
const mergedCount = data.jobs.length - jobs.length;
// NEW 기준(지난 방문 시각)은 페이지를 연 시점에 정하고 보는 동안 고정한다. 30분 안에 다시 열면(새로고침) 같은 방문이라 기준을 유지한다.
const visit = nextVisit(state);
const lastVisit = visit.lastVisit;
let onlyNew = false;
const hasProfile = () => Boolean(state.profile && !state.profile.skipped);
let view = 'feed';
let tab = hasProfile() || !catalog ? 'match' : 'all';
let toastTimer;

if (catalog) {
  const select = $('#filter-source');
  for (const job of jobs) {
    const key = sourceKey(job);
    if (Array.from(select.options).some(option => option.value === key)) continue;
    const option = document.createElement('option');
    option.value = key;
    option.textContent = sourceTag(job);
    select.append(option);
  }
  $('#source-filter').hidden = false;
  document.querySelector('[data-tab="all"]').hidden = false;
  select.addEventListener('change', render);
}

for (const select of [$('#filter-role'), $('#alert-role')]) {
  select.innerHTML = ROLES.map(role => `<option value="${role}">${role === 'all' ? 'IT 세부 전체' : role}</option>`).join('');
}
const CAREER_LABELS = { new: '신입', experienced: '경력', any: '경력 상관없음' };
for (const select of [$('#filter-career'), $('#alert-career')]) {
  select.innerHTML = CAREERS.map(career => `<option value="${career}">${CAREER_LABELS[career]}</option>`).join('');
}
function fillFamilySelects() {
  const mine = hasProfile() ? `<option value="mine">내 관심 직무 (${state.profile.families.map(familyLabel).join('·')})</option>` : '';
  for (const select of [$('#filter-family'), $('#alert-family')]) {
    select.innerHTML = `${mine}<option value="all">직무 전체</option>${FAMILIES.map(family => `<option value="${family.id}">${family.label}</option>`).join('')}`;
  }
}
fillFamilySelects();
for (const select of document.querySelectorAll('select[name="region"]')) {
  select.innerHTML = REGIONS.map(region => `<option value="${region}">${region === 'all' ? '지역 전체' : region}</option>`).join('');
}
const REMOTE_LABELS = { any: '근무 형태 전체', possible: '재택 가능', full: '전면 재택' };
for (const select of document.querySelectorAll('select[name="remote"]')) {
  select.innerHTML = REMOTES.map(remote => `<option value="${remote}">${REMOTE_LABELS[remote]}</option>`).join('');
}

// ---------- 표시용 계산 ----------
const DAY = 86_400_000;
const toTime = iso => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
function daysLeft(job) { return job.deadline ? Math.round((toTime(job.deadline) - toTime(today)) / DAY) : null; }
function ddayLabel(job) {
  const days = daysLeft(job);
  if (days === null) return job.deadlineKind === 'unknown' ? '?' : '상시';
  return days === 0 ? 'D-day' : days > 0 ? `D-${days}` : '마감';
}
function koreanDate(iso) {
  const date = new Date(toTime(iso));
  return `${date.getUTCFullYear()}년 ${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일 ${'일월화수목금토'[date.getUTCDay()]}요일`;
}
function shortDate(iso) { return `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일`; }

function describeExperience({ kind, range }) {
  const min = range && range.min ? ` ${range.min.years}년 ${range.min.inclusive ? '이상' : '초과'}` : '';
  return ({ new: '신입', 'new-or-experienced': '신입·경력' + min, any: '경력무관', experienced: '경력' + min, unknown: '해석 불가' })[kind];
}
function describeLocation(location) {
  const places = location.places.map(place => [place.sido, place.sigungu].filter(Boolean).join(' / '));
  const label = places.length > 1 ? `${[...new Set(location.places.map(place => place.sido))].join(' · ')} (${places.length}곳)` : places[0];
  const extras = [location.nationwide && '전국', location.remote === 'full' && '재택', location.remote === 'partial' && '재택 병행', location.others && `외 ${location.others === 'unknown' ? '다수' : location.others + '곳'}`].filter(Boolean);
  return [label, ...extras].filter(Boolean).join(' · ') || '해석 불가';
}
function describeDeadline(deadline) {
  if (deadline.kind === 'date') return shortDate(deadline.date) + (deadline.time ? ' ' + deadline.time : '');
  return ({ rolling: '상시 채용', 'until-filled': '마감일 없음', unknown: '해석 불가' })[deadline.kind];
}
function parseRate() {
  const fields = jobs.flatMap(job => [describeExperience(job.parsed.experience), describeLocation(job.parsed.location), describeDeadline(job.parsed.deadline)]);
  const ok = fields.filter(label => label !== '해석 불가').length;
  return { percent: Math.round((ok / fields.length) * 1000) / 10, ok, total: fields.length };
}
// 사용자에게는 해석한 값만 보여준다. 공고 표기는 해석하지 못했을 때만(무엇을 확인해야 하는지 알 수 있게),
// 또는 개발용 `?raw`를 붙였을 때만 함께 보여준다.
const showRaw = new URLSearchParams(location.search).has('raw');
if (showRaw) document.documentElement.classList.add('show-raw');
const UNKNOWN = '해석 불가';
const valueCell = (raw, parsed, cls) => {
  const unknown = parsed === UNKNOWN;
  return `<td class="${cls}"><span class="parsed${unknown ? ' unknown' : ''}" title="${unknown ? '' : escape(parsed)}">${unknown ? '확인 필요' : escape(parsed)}</span><span class="raw${unknown ? ' keep' : ''}">“${escape(raw)}”</span></td>`;
};

// ---------- 렌더링 ----------
function row(job, result) {
  const saved = state.bookmarks.includes(job.id);
  const calm = daysLeft(job) === null || result.status === 'exclude';
  const fb = state.feedback[job.id] ?? {};
  return `<tr class="${result.status}" data-id="${escape(job.id)}">
    <td class="cell-dday"><span class="dday${calm ? ' calm' : ''}">${ddayLabel(job)}</span></td>
    <td class="cell-title"><div class="title-row">${live ? sourceBadge(job) : ''}${alsoBadge(job)}<button class="job-title" data-detail="${escape(job.id)}">${escape(job.title)}</button>${isNewJob(job, lastVisit) ? '<span class="new-badge">NEW</span>' : ''}${feedbackMarks(fb)}<button class="save" data-save="${escape(job.id)}" aria-pressed="${saved}" aria-label="${escape(job.company)} 스크랩">${saved ? '◆' : '◇'}</button></div><span class="sub">${[job.company, fb.family ? `${familyLabel(fb.family)} (내가 수정)` : job.role, job.skills.join(', '), state.applications[job.id]].filter(Boolean).map(escape).join(' · ')}</span></td>
    ${valueCell(job.raw.experience, describeExperience(job.parsed.experience), 'cell-exp')}
    ${valueCell(job.raw.location, describeLocation(job.parsed.location), 'cell-loc')}
    ${valueCell(job.raw.deadline, describeDeadline(job.parsed.deadline), 'cell-ddl')}
    <td class="cell-status"><span class="tag ${result.status}">${statusLabel[result.status]}</span>${result.status === 'exclude' ? `<span class="reason">${escape(result.reason)}</span>` : ''}</td>
  </tr>`;
}

function focusLabel() {
  const families = state.filters.family === 'mine' ? state.filters.families : state.filters.family === 'all' ? [] : [state.filters.family];
  const who = { new: '신입이', experienced: '경력자가', any: '' }[state.filters.career] ?? '';
  return [families.length ? `${families.map(familyLabel).join('·')} 직무에` : '', who].filter(Boolean).join(' ') || '지금';
}

function render() {
  const results = jobs.map(job => ({ job, result: judge(job, state.filters, state.feedback[job.id]) }));
  const source = $('#filter-source').value;
  const scoped = results.filter(({ job }) =>
    (source === 'all' || sourceKey(job) === source) &&
    (view !== 'saved' || state.bookmarks.includes(job.id)) &&
    (state.showDisliked || !isDisliked(state.feedback[job.id])) &&
    (!onlyNew || isNewJob(job, lastVisit)));
  const browse = scoped.filter(({ job }) => matchesCatalogFilters(effectiveJob(job, state.feedback[job.id]), state.filters));
  // 제외 탭은 직무·지역·검색어 조건(전체 탭과 같은 범위) 안에서 경력·마감 같은 지원 조건 때문에 빠진 공고만 센다.
  // 전체 수집 공고 기준으로 세면 "전체 510 · 제외 2007"처럼 제외가 전체보다 많아 보였다.
  const excluded = browse.filter(x => x.result.status === 'exclude');
  const count = status => status === 'exclude' ? excluded.length : scoped.filter(x => x.result.status === status).length;
  const match = count('match');
  const soon = scoped.filter(x => x.result.status === 'match' && daysLeft(x.job) !== null && daysLeft(x.job) <= 7).length;
  const rate = parseRate();

  $('#edition').textContent = live
    ? `${koreanDate(today)} · 수집 공고 ${data.jobs.length}건 · ${data.sources.map(sourceLabel).join(' · ')}`
    : `${koreanDate(today)} · 샘플 공고 ${jobs.length}건 (가상 데이터)`;
  $('#feed-title').textContent = view === 'saved' ? `스크랩한 공고 ${scoped.length}건` : tab === 'all' ? `공고 ${browse.length}건` : `공고 ${scoped.length}건 중, 지금 지원할 ${match}건`;
  $('#feed-subtitle').textContent = view === 'saved'
    ? '스크랩한 공고에 현재 목록 필터를 적용했어요. 공고를 눌러 지원 상태를 기록해 보세요.'
    : tab === 'all' ? '출처별 공고를 검색하고, 상세에서 지원 조건과 원문을 확인하세요.'
    : `경력·근무지·마감 표기를 해석해 ${state.filters.region === 'all' ? '' : state.filters.region + '에서 '}${focusLabel()} 지원할 수 있는 공고를 찾아요`;
  $('#match-count').textContent = match;
  $('#review-count').textContent = count('review');
  $('#parse-rate').textContent = `${rate.percent}%`;
  $('#parse-rate').title = `${rate.total}개 항목 중 ${rate.ok}개 해석`;
  $('#soon-count').textContent = soon;
  $('#tab-match').textContent = match;
  $('#tab-review').textContent = count('review');
  $('#tab-exclude').textContent = count('exclude');
  $('#tab-all').textContent = browse.length;
  document.querySelectorAll('[data-tab]').forEach(button => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  const newTotal = countNew(jobs, lastVisit);
  $('#new-bar').hidden = !newTotal;
  $('#new-count').textContent = newTotal;
  $('#new-toggle').setAttribute('aria-pressed', String(onlyNew));
  $('#saved-count').textContent = state.bookmarks.filter(id => jobs.some(job => job.id === id)).length;
  renderScrapAlerts();
  renderFeedbackTools();
  renderDashboard();

  const visible = sortJobs(tab === 'all' ? browse : tab === 'exclude' ? excluded : scoped.filter(x => x.result.status === tab), state.sort,
    ({ job, result }) => ({ days: daysLeft(job), title: job.title, experience: experienceRank(job.parsed.experience),
      location: placeName(job), status: STATUS_RANK[result.status] }));
  renderSortBar();
  $('#job-list').innerHTML = visible.length
    ? visible.map(x => row(x.job, x.result)).join('')
    : `<tr class="empty"><td colspan="6">${view === 'saved' ? '이 탭에 해당하는 스크랩 공고가 없어요.' : '이 탭에 해당하는 공고가 없어요. 필터를 바꾸거나 위 사이트에서 같은 조건으로 찾아보세요.'}</td></tr>`;
  visibleIds = visible.map(x => x.job.id);
  renderFiltersSummary(source);
  $('#feed-view').setAttribute('aria-busy', 'false');
  syncPane();
  renderSiteLinks();
  $('#footnote').textContent = `* 원문 표기는 kr-job-parser로 해석합니다. 해석하지 못한 항목은 버리지 않고 확인 필요로 남깁니다. 해석률은 ${live ? '수집한' : '샘플'} ${jobs.length}건의 경력·근무지·마감 ${rate.total}개 항목 중 '해석 불가'가 아닌 비율이며, 정답과 맞는지(정확도)를 잰 값은 아닙니다.${mergedCount ? ` 여러 사이트에 함께 올라오거나 다시 올라온 같은 공고 ${mergedCount}건은 한 줄로 묶었고, 상세의 "같은 공고"에서 다른 출처를 볼 수 있습니다.` : ''} 다른 사이트 링크는 그 사이트의 검색 주소로 이동만 시키며, ≈ 표시는 그 사이트 분류가 더 넓어 조건이 일부 넓게 걸린다는 뜻입니다(링크에 마우스를 올리면 자세히).`;
  $('#colophon-note').textContent = live
    ? `출처: ${data.sources.map(source => `${sourceLabel(source)} ${kst(source.collectedAt)} 수집`).join(', ')}`
    : `샘플 기준일 ${today} · 실제 공고 아님`;
}

/** 좁은 화면의 "필터" 버튼: 지금 몇 가지 조건이 걸려 있는지 보인다(경력은 늘 하나를 고르므로 세지 않는다). */
function renderFiltersSummary(source) {
  const f = state.filters;
  const active = [source !== 'all', f.family !== 'all', f.role !== 'all', f.region !== 'all', f.remote !== 'any', Boolean(f.keyword)].filter(Boolean).length;
  $('#filters-summary').textContent = active ? `· ${active}개 적용` : '';
}
$('#filters-toggle').addEventListener('click', () => {
  const open = $('#feed-view').classList.toggle('filters-open');
  $('#filters-toggle').setAttribute('aria-expanded', String(open));
});

/** 근무지 정렬 값: 첫 근무지의 시·도와 시·군·구. 근무지 정보가 없으면 null(맨 뒤). */
function placeName(job) {
  const place = job.parsed.location?.places?.[0];
  return place ? [place.sido, place.sigungu].filter(Boolean).join(' ') : null;
}

/** 표 머리글과 좁은 화면의 버튼 줄에 지금 정렬 기준·방향을 ▲/▼와 aria로 표시한다. */
// ---------- 스크랩 마감 알림 ----------
const savedJobs = () => jobs.filter(job => state.bookmarks.includes(job.id));
function renderScrapAlerts() {
  $('#saved-tools').hidden = view !== 'saved';
  const left = scrapCalendar(savedJobs()).noDeadline;
  $('#ics-note').textContent = `마감 3일 전·1일 전 오전 9시에 캘린더 앱이 알려 줘요.${left ? ` 마감일 없는 ${left}건은 빠져요.` : ''}`;
  const soon = dueSoon(jobs, state.bookmarks, today).length;
  $('#soon-bar').hidden = !soon || state.soonDismissed === today || view === 'saved';
  $('#soon-text').textContent = `스크랩한 공고 ${soon}건이 3일 안에 마감돼요`;
}
$('#soon-go').addEventListener('click', () => switchView('saved'));
$('#soon-close').addEventListener('click', () => { state.soonDismissed = today; persist(); render(); });
$('#download-ics').addEventListener('click', () => {
  const { ics, included, noDeadline, closed } = scrapCalendar(savedJobs());
  if (!included) { toast('마감일이 있는 스크랩 공고가 없어 캘린더 파일을 만들지 않았어요.'); return; }
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'job-alert-scraps.ics' });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`마감 ${included}건을 담았어요.${noDeadline + closed ? ` 마감일 없음 ${noDeadline}건·마감 지남 ${closed}건은 뺐어요.` : ''}`);
});

function renderSortBar() {
  const { key, dir } = state.sort;
  const order = dir === 'asc' ? '오름차순' : '내림차순';
  for (const button of document.querySelectorAll('[data-sort]')) {
    const active = button.dataset.sort === key;
    const label = button.dataset.label;
    button.setAttribute('aria-pressed', String(active));
    // 방향 화살표는 CSS가 글자 앞(왼쪽 구분선 쪽)에 그린다. 글자는 항목 이름 그대로.
    button.textContent = label;
    if (active) button.dataset.dir = dir; else delete button.dataset.dir;
    button.setAttribute('aria-label', `${label}순 정렬${active ? `, 현재 ${order}` : ''}`);
    button.closest('th')?.setAttribute('aria-sort', active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
  }
}
function onSortClick(event) {
  const button = event.target.closest('[data-sort]');
  if (!button) return;
  state.sort = nextSort(state.sort, button.dataset.sort);
  persist(); render();
}
document.querySelector('.jobs thead').addEventListener('click', onSortClick);
$('#sort-bar').addEventListener('click', onSortClick);
$('#new-toggle').addEventListener('click', () => { onlyNew = !onlyNew; render(); });

/** 다른 사이트의 공고는 가져오지 않는다. 지금 필터를 그 사이트 검색 주소로 옮겨 이동만 시킨다. */
function renderSiteLinks() {
  $('#site-links').innerHTML = siteLinks(state.filters).map(link => {
    const note = link.dropped.length ? `${link.name}에서는 ${link.dropped.join(', ')}` : `${link.name}에 같은 조건을 그대로 적용`;
    return `<li><a href="${escape(link.url)}" target="_blank" rel="noopener noreferrer" title="${escape(note)}">${escape(link.name)}<span aria-hidden="true"> ↗</span>${link.dropped.length ? '<span class="site-approx" aria-hidden="true">≈</span>' : ''}<span class="sr-only"> (새 창, ${escape(note)})</span></a></li>`;
  }).join('');
}

// 북마클릿은 `pnpm build`가 만든다. 아직 빌드하지 않았으면 설치 버튼만 숨기고 나머지는 그대로 쓴다.
import('./lib/bookmarklet.js').then(({ BOOKMARKLET, PARSER_VERSION }) => {
  const link = $('#bookmarklet-link');
  link.href = BOOKMARKLET;
  $('#bookmarklet-meta').textContent = `kr-job-parser ${PARSER_VERSION} 포함 · ${Math.round(BOOKMARKLET.length / 1024)}KB · 외부 스크립트를 불러오지 않음`;
  // 이 페이지에서 누르면 CSP가 막는다. 끌어다 놓는 버튼이라는 걸 알려 준다.
  link.addEventListener('click', event => { event.preventDefault(); toast('북마크바로 끌어다 놓은 뒤 잡코리아 화면에서 눌러 주세요.'); });
  $('#open-bookmarklet').hidden = false;
  $('#open-bookmarklet').addEventListener('click', () => $('#bookmarklet-dialog').showModal());
  $('#close-bookmarklet').addEventListener('click', () => $('#bookmarklet-dialog').close());
}).catch(() => {});

// ---------- 상태와 이벤트 ----------
function toast(message) {
  $('#toast').textContent = message; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3500);
}
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); storageAvailable = true; return true; }
  catch { storageAvailable = false; toast('브라우저 저장소를 사용할 수 없어 이번 화면에서만 유지됩니다.'); return false; }
}
function fillForm(form, values) {
  for (const [key, value] of Object.entries(values)) {
    const control = form.elements.namedItem(key);
    if (!control) continue;
    if (control.type === 'checkbox') control.checked = value; else control.value = value;
  }
}
function readForm(form) {
  const data = new FormData(form);
  return { family: data.get('family'), families: hasProfile() ? state.profile.families : [], career: data.get('career'), role: data.get('role'), region: data.get('region'), remote: data.get('remote'), keyword: data.get('keyword').trim(), includeUnspecified: data.has('includeUnspecified') };
}
function switchView(next) {
  view = next;
  $('#feed-view').hidden = next === 'alerts' || next === 'calendar';
  $('#alerts-view').hidden = next !== 'alerts';
  $('#calendar-view').hidden = next !== 'calendar';
  document.querySelectorAll('[data-view]').forEach(button => {
    const active = button.dataset.view === next;
    button.classList.toggle('active', active);
    button.setAttribute('aria-current', active ? 'page' : 'false');
  });
  if (next === 'alerts') { fillForm($('#alert-form'), state.notifications); preview(); }
  if (next === 'calendar') showCalendar();
  render();
}
// ---------- 공채달력 (잡코리아 제공 iframe) ----------
// 방문자 모두가 잡코리아 페이지를 불러오지 않도록, 탭을 처음 열 때만 주소를 넣는다.
const calendar = { period: 'month', edu: '5' };
function segmented(container, options, key) {
  container.innerHTML = options.map(option => `<button type="button" role="radio" data-${key}="${option.value}" aria-checked="${calendar[key] === option.value}">${option.label}</button>`).join('');
}
function showCalendar() {
  segmented($('#calendar-edu'), EDUCATION, 'edu');
  segmented($('#calendar-period'), PERIODS, 'period');
  const frame = $('#calendar-iframe');
  frame.classList.toggle('week', calendar.period === 'week');
  const src = calendarUrl(calendar);
  if (frame.getAttribute('src') !== src) frame.setAttribute('src', src);
}
$('#calendar-view').addEventListener('click', event => {
  const button = event.target.closest('[data-edu], [data-period]');
  if (!button) return;
  if (button.dataset.edu) calendar.edu = button.dataset.edu;
  if (button.dataset.period) calendar.period = button.dataset.period;
  showCalendar();
});
function preview() {
  const form = $('#alert-form');
  const matches = notificationCandidates(jobs, readForm(form));
  const kind = live ? '공고' : '샘플 공고';
  $('#preview-caption').textContent = `지금 조건에 맞는 ${kind} ${matches.length}건이에요. 새 공고는 RSS로 받을 수 있어요.`;
  $('#alert-preview').innerHTML = matches.length
    ? matches.map(job => `<li>${matchJob(job, readForm(form)).candidate ? '<span class="tag review">확인 필요</span> ' : ''}${escape(job.title)}<small>${escape(job.company)} · ${ddayLabel(job)} · ${escape(describeLocation(job.parsed.location))}</small></li>`).join('')
    : `<li class="muted">조건에 맞는 ${live ? '공고' : '샘플 공고'}가 없어요.</li>`;
  renderRss(readForm(form));
}
// ---------- RSS 피드 주소 (직무군 × 경력, 빌드 때 만든 정적 파일) ----------
// 경력 '경력'은 신입 제한이 없는 전체 피드를 쓴다. 지역·검색어·세부 직무는 피드에 반영되지 않는다.
function renderRss(filters) {
  const ids = filters.family === 'mine' ? filters.families : filters.family === 'all' ? FAMILIES.map(family => family.id) : [filters.family];
  const career = filters.career === 'new' ? 'new' : 'any';
  const items = ids.map(id => {
    const url = new URL(`.${feedPath(id, career)}`, document.baseURI).href;
    return `<li><span>${escape(familyLabel(id))}</span><input readonly value="${escape(url)}" aria-label="${escape(familyLabel(id))} RSS 주소"><button type="button" class="button" data-copy="${escape(url)}">복사</button></li>`;
  });
  $('#rss-list').innerHTML = items.length ? items.join('') : '<li class="muted">관심 직무를 고르면 RSS 주소가 보여요.</li>';
}
$('#rss-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-copy]');
  if (!button) return;
  try { await navigator.clipboard.writeText(button.dataset.copy); toast('RSS 주소를 복사했어요.'); }
  catch { button.previousElementSibling.select(); toast('복사하지 못했어요. 주소를 길게 눌러 직접 복사해 주세요.'); }
});
/** 지원 버튼은 공고 상세(공고문·접수 안내)로, 기관 채용 페이지는 보조 링크로 둔다. */
function applyLinks(job) {
  const primary = job.applyUrl ?? job.url ?? null;
  return { primary, secondary: job.url && job.url !== primary ? job.url : null };
}
function applyBlock(job) {
  const { primary, secondary } = applyLinks(job);
  const days = daysLeft(job);
  const when = job.deadline ? `<strong>${ddayLabel(job)}</strong> · ${shortDate(job.deadline)} 마감` : job.deadlineKind === 'unknown' ? '마감일 확인 필요' : '상시 · 채용 시 마감';
  const urgent = days !== null && days >= 0 && days <= 3;
  if (job.closed) return `<div class="apply"><span class="apply-button" aria-disabled="true">마감된 공고예요</span><p class="apply-meta">${when}</p></div>`;
  if (!primary) return `<div class="apply"><span class="apply-button" aria-disabled="true">샘플 공고라 지원 링크가 없어요</span><p class="apply-meta">${when}</p></div>`;
  return `<div class="apply${urgent ? ' urgent' : ''}">
    <a class="apply-button" href="${escape(primary)}" target="_blank" rel="noopener noreferrer">${escape(job.source)}에서 지원하기 <span aria-hidden="true">↗</span></a>
    <p class="apply-meta">${when}${secondary ? ` · <a href="${escape(secondary)}" target="_blank" rel="noopener noreferrer">기관 채용 페이지</a>` : ''}</p>
  </div>`;
}
function factRow(label, value, { raw = null, note = '' } = {}) {
  if (!value) return '';
  const unknown = value === UNKNOWN;
  const body = unknown
    ? `확인 필요 <small>${raw ? `공고 표기 “${escape(raw)}”를 해석하지 못했어요` : '수집한 공고에 표기가 없어 원문에서 확인해 주세요'}</small>`
    : `${escape(value)}${note ? `<small>${escape(note)}</small>` : ''}${raw && showRaw ? ` <small class="raw-inline">“${escape(raw)}”</small>` : ''}`;
  return `<div><dt>${label}</dt><dd${unknown ? ' class="unknown"' : ''}>${body}</dd></div>`;
}
/** 지원 전에 확인할 조건: 경력·학력·근무지·마감·인원·고용 형태, 그리고 지원 자격 원문 */
function facts(job) {
  return `<dl class="facts" data-job="${escape(job.id)}">${factRows(job)}</dl>${requirements(job.details)}${feedbackBar(job)}`;
}
function factRows(job) {
  const d = job.details;
  const rows = [
    factRow('직무', jobFamilies(job), { note: classificationNote(job) }),
    factRow('경력', describeExperience(job.parsed.experience), { raw: job.raw.experience }),
    d ? factRow('학력', d.minimumEducation ?? d.education.join(' · '), { note: d.education.length > 1 ? `분야별: ${d.education.join(' · ')}` : '' }) : '',
    factRow('근무지', describeLocation(job.parsed.location), { raw: job.raw.location }),
    factRow('마감', describeDeadline(job.parsed.deadline), { raw: job.raw.deadline }),
    d ? factRow('채용 인원', d.headcount ? `${d.headcount}명` : '') : '',
    factRow('고용 형태', job.employment),
    d ? factRow('우대', d.preferences) : factRow('모집', job.description),
    companyRow(job),
    duplicatesRow(job),
  ];
  return rows.join('');
}
/** 목록: 같은 공고를 묶었으면 몇 건을 더 묶었는지 작게 보인다. */
function alsoBadge(job) {
  const n = job.duplicates?.length ?? 0;
  return n ? `<span class="also-tag" title="같은 공고 ${n}건을 한 줄로 묶었어요. 상세에서 다른 출처를 볼 수 있어요.">+${n}</span>` : '';
}
/** 상세: 한 줄로 묶은 같은 공고의 출처·마감일과 원문 링크. */
function duplicatesRow(job) {
  if (!job.duplicates?.length) return '';
  const items = job.duplicates.map(dup => {
    const label = `${sourceTag({ id: dup.id, source: dup.source })}${dup.deadline ? ` · ${shortDate(dup.deadline)} 마감` : ''}`;
    return dup.url
      ? `<a href="${escape(dup.url)}" target="_blank" rel="noopener noreferrer">${escape(label)} <span aria-hidden="true">↗</span></a>`
      : escape(label);
  });
  return `<div><dt>같은 공고</dt><dd>${items.join(' · ')}<small>다른 사이트에 함께 올라왔거나 다시 올라온 공고예요. 한 줄로 묶어 보여 줘요.</small></dd></div>`;
}
/** 회사 정보: 다른 사이트에서 회사를 검색하는 링크만 둔다. 회사 이름이 없으면 줄을 숨긴다. */
function companyRow(job) {
  const links = companyLinks(job.company);
  if (!links.length) return '';
  return `<div><dt>회사 정보</dt><dd>${links.map(link => `<a href="${escape(link.url)}" target="_blank" rel="noopener noreferrer">${escape(link.name)} 검색 <span aria-hidden="true">↗</span></a>`).join(' · ')}</dd></div>`;
}
function jobFamilies(job) {
  const mine = state.feedback[job.id]?.family;
  if (mine) return `${familyLabel(mine)} (내가 수정)`;
  const families = familiesOf(job);
  if (families.length) return families.map(familyLabel).join(' · ') + (job.role && families.includes('it') ? ` (${job.role})` : '');
  const candidates = candidatesOf(job);
  return candidates.length ? `${candidates.map(familyLabel).join(' · ')} 후보 (확인 필요)` : '분류 대기';
}
/** 직무를 어떻게 정했는지 보여 준다. 자동 분류는 근거를 함께 적어 사용자가 판단할 수 있게 한다. */
function classificationNote(job) {
  if (state.feedback[job.id]?.family) return '내가 고른 직무예요. 이 브라우저에서만 적용돼요.';
  const c = job.classification;
  if (!c) return '';
  const evidence = c.evidence.slice(0, 4).join(', ');
  return ({ user: '내가 수정', 'source-code': `출처 분류 ${evidence}`, 'source-tag': `출처 태그 ${evidence}`, rule: `자동 분류 · 근거: ${evidence}`, model: `자동 추정 · 근거: ${evidence}${typeof c.confidence === 'number' ? ` · 신뢰도 ${Math.round(c.confidence * 100)}%` : ''}${c.candidates?.length ? ` · ${c.candidates.map(familyLabel).join('·')} 후보` : ''}`, none: c.candidates?.length ? `${c.candidates.map(familyLabel).join('·')} 후보 · 근거: ${evidence} · 원문에서 직무를 확인해 주세요` : '출처에 직무 정보가 없어 원문에서 확인해 주세요' })[c.method] ?? '';
}
const PREVIEW_LINES = 6;
/** "일반요건", "필수요건", "채용분야 응시자격"처럼 짧고 요건·자격으로 끝나는 줄은 소제목으로 본다. */
const SECTION = /^[^.,]{0,12}(?:요건|자격|사항|조건)$/;
function requirements(details) {
  const lines = details?.requirements ?? [];
  if (!lines.length) return '';
  const render = list => list.map(line => SECTION.test(line) ? `<li class="req-section">${escape(line)}</li>` : `<li>${escape(line)}</li>`).join('');
  const rest = lines.slice(PREVIEW_LINES);
  return `<section class="requirements" aria-labelledby="req-title"><h3 id="req-title">지원 자격</h3><ul>${render(lines.slice(0, PREVIEW_LINES))}</ul>${rest.length ? `<details><summary>${rest.length}줄 더 보기</summary><ul>${render(rest)}</ul></details>` : ''}<p class="muted small">공고 원문 그대로예요. 세부 조건은 지원하기에서 공고문을 확인하세요.</p></section>`;
}

fillForm($('#filter-form'), state.filters);
fillForm($('#alert-form'), state.notifications);
$('#filter-form').addEventListener('input', () => { state.filters = readForm($('#filter-form')); persist(); render(); });
$('#filter-form').addEventListener('submit', event => event.preventDefault());
/** 초기화하면 첫 방문 답(있으면)으로, 없으면 기본값으로 돌아간다. */
function baseFilters() {
  const p = state.profile;
  if (p && !p.skipped) return { ...defaults, family: 'mine', families: p.families, career: p.career, region: p.region };
  return { ...defaults, ...(catalog || p?.skipped ? { region: 'all', family: 'all' } : {}) };
}
$('#reset-filters').addEventListener('click', () => {
  state.filters = baseFilters();
  $('#filter-source').value = 'all';
  fillForm($('#filter-form'), state.filters); persist(); render();
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.view)));
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => {
  tab = button.dataset.tab;
  render();
}));
$('#alert-form').addEventListener('input', preview);
$('#alert-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = $('#alert-form');
  state.notifications = { ...readForm(form), frequency: form.elements.frequency.value, email: form.elements.email.checked, kakao: form.elements.kakao.checked };
  if (persist()) toast('알림 설정을 저장했어요. 실제 발송은 하지 않아요.');
  render();
});
$('#job-list').addEventListener('click', event => {
  const save = event.target.closest('[data-save]');
  if (save) {
    const id = save.dataset.save;
    state.bookmarks = state.bookmarks.includes(id) ? state.bookmarks.filter(value => value !== id) : [...state.bookmarks, id];
    persist(); render(); return;
  }
  const rowEl = event.target.closest('tr[data-id]');
  if (wide.matches && rowEl) { markViewed(rowEl.dataset.id); selectPreview(rowEl.dataset.id); return; }
  const detail = event.target.closest('[data-detail]');
  if (!detail) return;
  const job = jobs.find(value => value.id === detail.dataset.detail);
  markViewed(job.id);
  $('#dialog-content').innerHTML = detailHtml(job);
  bindDetail($('#dialog-content'), job);
  $('#job-dialog').showModal();
});
/** 상세 화면 HTML 하나를 팝업과 미리보기 패널이 함께 쓴다. 상세에 무언가 추가하려면 여기에 넣는다. */
function detailHtml(job) {
  const head = `<span class="eyebrow">${live ? `${sourceBadge(job)} ${escape(sourceName(job))}` : 'FICTIONAL JOB · 샘플 공고'}</span><h2>${escape(job.title)}</h2><p class="muted">${[job.company, job.employment].filter(Boolean).map(escape).join(' · ')}</p>`;
  const body = `${facts(job)}<p class="muted small">${escape(matchJob(job, state.filters).reason)}</p><label>내 지원 상태<select id="application-status">${['검토 중', '지원 예정', '지원 완료', '합격', '불합격', '지원 철회'].map(status => `<option${(state.applications[job.id] || '검토 중') === status ? ' selected' : ''}>${status}</option>`).join('')}</select></label>`;
  // 내용은 스크롤되고, 지원 버튼은 아래에 고정해 언제든 누를 수 있게 한다.
  return `<div class="dialog-scroll">${head}${body}</div>${applyBlock(job)}`;
}
/** detailHtml로 채운 영역(root)의 버튼·입력에 동작을 붙인다. */
function bindDetail(root, job) {
  root.querySelector('#application-status').addEventListener('change', event => { state.applications[job.id] = event.target.value; persist(); render(); });
}
// 닫으면 내용을 비운다(패널과 같은 id가 겹치지 않게).
$('#job-dialog').addEventListener('close', () => { $('#dialog-content').innerHTML = ''; });
$('#close-dialog').addEventListener('click', () => $('#job-dialog').close());

// ---------- 공고 피드백 ----------
// 👍👎·직무 정정·문제 신고는 이 브라우저에 저장하고 화면에 바로 반영한다. "피드백 보내기"는 아직 안 보낸 것을 GitHub 이슈 초안으로 연다.
const feedbackMarks = fb => `${fb.vote === 'up' ? '<span class="fb-mark" title="관심 있음">👍</span>' : fb.vote === 'down' ? '<span class="fb-mark" title="관심 없음">👎</span>' : ''}${fb.issue ? `<span class="fb-mark issue" title="문제 신고">⚠ ${ISSUE_LABELS[fb.issue]}</span>` : ''}`;
function feedbackBar(job) {
  const e = state.feedback[job.id] ?? {};
  const button = (value, icon, label) => `<button type="button" class="fb-btn" data-fb="vote" data-value="${value}" aria-pressed="${e.vote === value}" aria-label="${label}" title="${label}">${icon}</button>`;
  const pick = (field, icon, empty, options) => `<span class="fb-pick"><span aria-hidden="true">${icon}</span><select data-fb-pick="${field}" aria-label="${empty}">${[['', empty], ...options].map(([value, label]) => `<option value="${value}"${(e[field] ?? '') === value ? ' selected' : ''}>${escape(label)}</option>`).join('')}</select></span>`;
  return `<div class="feedback-bar" data-job="${escape(job.id)}" role="group" aria-label="이 공고에 피드백">${button('up', '👍', '관심 있음')}${button('down', '👎', '관심 없음')}${pick('family', '✎', '직무가 틀려요', FAMILIES.map(family => [family.id, family.label]))}${pick('issue', '⚠', '문제 있어요', ISSUES.map(issue => [issue, ISSUE_LABELS[issue]]))}</div>`;
}
/** 열려 있는 모든 피드백 줄(팝업·옆 패널·훑어보기 카드)을 현재 값으로 다시 그린다. 누른 버튼의 초점은 유지한다. */
function refreshFeedbackBars() {
  for (const bar of document.querySelectorAll('.feedback-bar')) {
    const job = jobs.find(value => value.id === bar.dataset.job);
    const focus = bar.contains(document.activeElement) ? document.activeElement : null;
    const key = focus && (focus.dataset.fb ? `[data-fb][data-value="${focus.dataset.value}"]` : `[data-fb-pick="${focus.dataset.fbPick}"]`);
    const next = Object.assign(document.createElement('div'), { innerHTML: feedbackBar(job) }).firstElementChild;
    bar.replaceWith(next);
    if (key) next.querySelector(key)?.focus();
  }
}
function giveFeedback(id, field, value) {
  state.feedback = setFeedback(state.feedback, id, field, value);
  paneFrom = visibleIds; // 👎로 이 공고가 목록에서 빠지면 패널은 그 자리의 다음 공고로 넘어간다
  persist(); render(); paneFrom = null; refreshFeedbackBars();
  // 직무를 고치면 열려 있는 상세의 '직무' 줄도 바로 바뀐다.
  for (const list of document.querySelectorAll('.facts[data-job]')) list.innerHTML = factRows(jobs.find(job => job.id === list.dataset.job));
  if (!scan) return;
  if (field === 'vote' && state.feedback[id]?.vote) moveScan(1);
  else if (field === 'family') renderScan();
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-fb]');
  if (button) giveFeedback(button.closest('.feedback-bar').dataset.job, button.dataset.fb, button.dataset.value);
});
document.addEventListener('change', event => {
  const select = event.target.closest('[data-fb-pick]');
  if (select) giveFeedback(select.closest('.feedback-bar').dataset.job, select.dataset.fbPick, select.value || null);
});
const pendingFeedback = () => buildExport(state.feedback, state.feedbackSentAt);
function renderFeedbackTools() {
  const queue = reviewQueue(jobs, state.feedback, lastVisit);
  const downs = jobs.filter(job => isDisliked(state.feedback[job.id])).length;
  const pending = pendingFeedback();
  $('#scan-open').hidden = !queue.jobs.length;
  $('#scan-label').textContent = `${queue.basis === 'new' ? '오늘의 새 공고' : '최근 24시간 공고'} ${queue.jobs.length}건 훑어보기`;
  $('#show-disliked-wrap').hidden = !downs;
  $('#show-disliked-label').textContent = `관심 없음 숨김 (${downs})`;
  $('#show-disliked').checked = !state.showDisliked;
  $('#fb-send').hidden = !pending.count;
  $('#fb-pending').textContent = pending.count + pending.remaining;
  $('#fb-note').hidden = !pending.count;
}
$('#show-disliked').addEventListener('change', event => { state.showDisliked = !event.target.checked; persist(); render(); });
$('#fb-send').addEventListener('click', async () => {
  const out = pendingFeedback();
  if (!out.count) return;
  const { url, tooLong, json } = issueUrl(out.payload);
  if (tooLong) {
    try { await navigator.clipboard.writeText(json); }
    catch { toast('복사하지 못해 보내지 않았어요. 브라우저의 클립보드 권한을 확인해 주세요.'); return; }
  }
  window.open(url, '_blank', 'noopener');
  state.feedbackSentAt = out.sentAt;
  persist(); render();
  toast(tooLong ? '내용이 길어 복사해 뒀어요. 열린 빈 이슈 창의 본문에 붙여 넣어 주세요.' : '새 창의 이슈에서 "Submit new issue"를 눌러 보내 주세요.');
});
// 훑어보기: 새 공고를 카드 한 장씩 넘기며 피드백을 남긴다. 목록은 열 때 정하고(👎로 사라져도 순서가 흔들리지 않게) 닫을 때까지 고정한다.
let scan = null;
const scanDialog = $('#scan-dialog');
function renderScan() {
  const total = scan.jobs.length;
  if (scan.i >= total) {
    const votes = scan.jobs.map(job => state.feedback[job.id]?.vote);
    $('#scan-body').innerHTML = `<h2>다 봤어요</h2><p class="muted">${total}건 중 👍 ${votes.filter(v => v === 'up').length} · 👎 ${votes.filter(v => v === 'down').length} · 건너뜀 ${votes.filter(v => !v).length}. 남긴 피드백은 "피드백 보내기"로 보낼 수 있어요.</p><div class="scan-actions"><button type="button" class="button" data-scan="back">이전</button><button type="button" class="button primary" data-scan="close">닫기</button></div>`;
    return;
  }
  const job = scan.jobs[scan.i];
  const fb = state.feedback[job.id] ?? {};
  const family = fb.family ? `${familyLabel(fb.family)} (내가 수정)` : jobFamilies(job);
  $('#scan-body').innerHTML = `<p class="eyebrow scan-progress" aria-live="polite">${scan.i + 1}/${total}</p>
    <article class="scan-card"><h2>${escape(job.title)}</h2><p class="muted">${escape(job.company)}</p>
    <dl class="scan-facts"><div><dt>직무</dt><dd>${escape(family)}</dd></div><div><dt>마감</dt><dd>${escape(ddayLabel(job))}${job.deadline ? ` · ${shortDate(job.deadline)}` : ''}</dd></div><div><dt>근무지</dt><dd>${escape(describeLocation(job.parsed.location))}</dd></div></dl>
    ${feedbackBar(job)}</article>
    <div class="scan-actions"><button type="button" class="button" data-scan="back"${scan.i ? '' : ' disabled'}>← 이전</button><button type="button" class="button" data-scan="skip">건너뛰기 →</button></div>
    <p class="muted small scan-keys"><kbd>→</kbd> 건너뛰기 · <kbd>←</kbd> 이전 · <kbd>↑</kbd> 👍 · <kbd>↓</kbd> 👎 · <kbd>Esc</kbd> 닫기 (👍👎를 누르면 다음 카드로 넘어가요)</p>`;
}
function moveScan(step) {
  scan.i = Math.max(0, Math.min(scan.jobs.length, scan.i + step));
  renderScan();
  $('#scan-body').focus(); // 다시 그리면 눌렀던 버튼이 사라지므로, 키보드 단축키가 계속 먹도록 초점을 카드 영역에 둔다
}
$('#scan-open').addEventListener('click', () => {
  scan = { ...reviewQueue(jobs, state.feedback, lastVisit), i: 0 };
  renderScan();
  scanDialog.showModal();
});
$('#close-scan').addEventListener('click', () => scanDialog.close());
scanDialog.addEventListener('close', () => { scan = null; });
scanDialog.addEventListener('click', event => {
  const action = event.target.closest('[data-scan]')?.dataset.scan;
  if (action === 'close') scanDialog.close();
  else if (action) moveScan(action === 'back' ? -1 : 1);
});
scanDialog.addEventListener('keydown', event => {
  if (!scan || event.target.closest('select') || event.altKey || event.ctrlKey || event.metaKey) return;
  const job = scan.jobs[scan.i];
  const act = { ArrowRight: () => moveScan(1), ArrowLeft: () => moveScan(-1), ArrowUp: () => job && giveFeedback(job.id, 'vote', 'up'), ArrowDown: () => job && giveFeedback(job.id, 'vote', 'down') }[event.key];
  if (!act) return;
  event.preventDefault(); act();
});
// ---------- 오른쪽 미리보기 패널 (넓은 화면) ----------
// 1600px 이상에서만 쓰고, 그보다 좁으면 위의 상세 팝업을 그대로 쓴다. 처음에는 목록 첫 공고를 보여 준다.
const wide = matchMedia(PANE_QUERY);
let visibleIds = [];
let previewId = null;
let previewDismissed = false;
let paneHtml = '';
let hoverTimer;
let paneFrom = null; // 피드백으로 목록이 바뀌기 전의 순서
let pinned = false; // 대시보드에서 목록 밖 공고를 골랐을 때
function syncPane() {
  previewId = pinned && jobs.some(job => job.id === previewId) ? previewId : keepSelection(previewId, visibleIds, previewDismissed, paneFrom);
  const on = wide.matches && !previewDismissed;
  $('#preview-pane').hidden = !on;
  $('#feed-split').classList.toggle('has-pane', on);
  for (const tr of document.querySelectorAll('#job-list tr[data-id]')) {
    const selected = on && tr.dataset.id === previewId;
    tr.classList.toggle('selected', selected);
    const title = tr.querySelector('.job-title');
    if (selected) title.setAttribute('aria-current', 'true'); else title.removeAttribute('aria-current');
    title.setAttribute('aria-controls', 'preview-pane');
  }
  const content = $('#pane-content');
  const job = on && jobs.find(value => value.id === previewId);
  const html = !on ? '' : job ? detailHtml(job) : '<p class="pane-empty">공고를 고르면 여기에 상세가 보여요.</p>';
  if (html === paneHtml) return;
  const keepScroll = job && content.dataset.id === job.id ? content.querySelector('.dialog-scroll').scrollTop : 0;
  paneHtml = html;
  content.innerHTML = html;
  content.dataset.id = job ? job.id : '';
  if (job) { bindDetail(content, job); content.querySelector('.dialog-scroll').scrollTop = keepScroll; }
}
function selectPreview(id, { outside = false } = {}) {
  previewDismissed = false;
  pinned = outside && !visibleIds.includes(id);
  previewId = id;
  syncPane();
}
$('#job-list').addEventListener('mouseover', event => {
  clearTimeout(hoverTimer);
  const tr = event.target.closest('tr[data-id]');
  if (!wide.matches || previewDismissed || !tr || tr.dataset.id === previewId) return;
  hoverTimer = setTimeout(() => selectPreview(tr.dataset.id), HOVER_DELAY_MS);
});
$('#job-list').addEventListener('mouseleave', () => clearTimeout(hoverTimer));
$('#close-pane').addEventListener('click', () => { previewDismissed = true; syncPane(); });
wide.addEventListener('change', () => { if (wide.matches) $('#job-dialog').close(); previewDismissed = false; render(); });

// ---------- 왼쪽 내 대시보드 (1800px 이상) ----------
// 숫자·목록은 lib/dashboard.js가 계산하고 여기서는 그리기만 한다. 좁은 화면에서는 CSS가 숨긴다.
function markViewed(id) {
  state.recent = pushRecent(state.recent, id);
  persist();
  renderDashboard();
}
function dashItem(job, left = null) {
  const hot = left !== null && left <= 1;
  return `<li><button type="button" class="dash-item" data-dash-job="${escape(job.id)}"><span class="dd${hot ? ' hot' : ''}">${left === null ? '' : ddayLabel(job)}</span><span class="t" title="${escape(job.company)} · ${escape(job.title)}">${escape(job.company)} · ${escape(job.title)}</span></button></li>`;
}
function renderDashboard() {
  const dash = dashboardSummary({ jobs, lastVisit, bookmarks: state.bookmarks, applications: state.applications, recent: state.recent, today });
  const queue = reviewQueue(jobs, state.feedback, lastVisit);
  const p = state.profile;
  const chips = hasProfile()
    ? [p.families.map(familyLabel).join('·'), CAREER_LABELS[p.career], p.region === 'all' ? '지역 전체' : p.region, REMOTE_LABELS[state.filters.remote] ?? REMOTE_LABELS.any]
    : [];
  $('#dashboard').innerHTML = `
    <section class="dash-sec" aria-labelledby="dash-new"><h3 id="dash-new">오늘의 새 공고</h3>
      <div class="dash-big" id="dash-new-count">${dash.newCount}<small>건</small></div>
      ${queue.jobs.length ? '<button type="button" class="dash-btn" id="dash-scan">훑어보고 👍/👎 피드백</button>' : ''}</section>
    <section class="dash-sec" aria-labelledby="dash-due"><h3 id="dash-due">마감 임박 스크랩${dash.due.total ? ` (${dash.due.total})` : ''}</h3>
      ${dash.due.jobs.length ? `<ul class="dash-list" id="dash-due-list">${dash.due.jobs.map(job => dashItem(job, daysLeft(job))).join('')}</ul>` : '<p class="dash-empty">3일 안에 마감되는 스크랩이 없어요.</p>'}
      <button type="button" class="dash-btn" id="dash-ics">캘린더에 추가(.ics)</button></section>
    <section class="dash-sec" aria-labelledby="dash-apps"><h3 id="dash-apps">지원 현황</h3>
      <dl class="dash-apps" id="dash-apps-list">${DASH_STATUSES.map(status => `<div><dt>${status}</dt><dd>${dash.applications[status]}</dd></div>`).join('')}</dl></section>
    <section class="dash-sec" aria-labelledby="dash-profile"><h3 id="dash-profile">내 관심 설정</h3>
      ${chips.length ? `<ul class="dash-chips">${chips.map(chip => `<li>${escape(chip)}</li>`).join('')}</ul>` : '<p class="dash-empty">아직 설정하지 않았어요.</p>'}
      <button type="button" class="dash-btn" id="dash-profile-edit">바꾸기</button></section>
    <section class="dash-sec" aria-labelledby="dash-recent"><h3 id="dash-recent">최근 본 공고</h3>
      ${dash.recent.length ? `<ul class="dash-list" id="dash-recent-list">${dash.recent.map(job => dashItem(job)).join('')}</ul>` : '<p class="dash-empty">아직 본 공고가 없어요.</p>'}</section>`;
}
$('#dashboard').addEventListener('click', event => {
  const item = event.target.closest('[data-dash-job]');
  if (item) { markViewed(item.dataset.dashJob); selectPreview(item.dataset.dashJob, { outside: true }); return; }
  const id = event.target.closest('button')?.id;
  if (id === 'dash-scan') $('#scan-open').click();
  else if (id === 'dash-ics') $('#download-ics').click();
  else if (id === 'dash-profile-edit') openOnboarding();
});

// ---------- 첫 방문 질문 ----------
// 음악 앱의 취향 선택처럼, 처음 왔을 때 관심 직무·경력·지역을 묻고 맞춤 탭과 알림의 기준으로 쓴다.
const onboarding = $('#onboarding');
function openOnboarding() {
  const p = hasProfile() ? state.profile : { families: [], career: 'new', region: '서울' };
  $('#onboarding-families').innerHTML = FAMILIES.map(family => `<label><input type="checkbox" name="families" value="${family.id}"${p.families.includes(family.id) ? ' checked' : ''}> ${family.label}</label>`).join('');
  $('#onboarding-careers').innerHTML = CAREERS.map(career => `<label><input type="radio" name="career" value="${career}"${p.career === career ? ' checked' : ''}> ${CAREER_LABELS[career]}</label>`).join('');
  $('#onboarding-region').innerHTML = REGIONS.map(region => `<option value="${region}"${p.region === region ? ' selected' : ''}>${region === 'all' ? '지역 상관없음' : region}</option>`).join('');
  $('#onboarding-error').textContent = '';
  onboarding.showModal();
}
function applyProfile(profile) {
  state.profile = profile;
  state.filters = baseFilters();
  if (!profile.skipped) state.notifications = { ...state.notifications, family: 'mine', families: profile.families, career: profile.career, region: profile.region, role: 'all' };
  fillFamilySelects();
  fillForm($('#filter-form'), state.filters);
  fillForm($('#alert-form'), state.notifications);
  tab = profile.skipped && catalog ? 'all' : 'match';
  persist(); render();
}
$('#onboarding-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const families = form.getAll('families');
  if (!families.length) { $('#onboarding-error').textContent = '관심 직무를 하나 이상 골라 주세요.'; return; }
  onboarding.close();
  applyProfile({ families, career: form.get('career'), region: form.get('region') });
  toast('관심 설정을 저장했어요. 맞춤 탭과 알림에 적용돼요.');
});
$('#onboarding-skip').addEventListener('click', () => onboarding.close());
// Esc나 건너뛰기로 닫으면, 아직 답이 없을 때만 '건너뜀'으로 기록해 다시 묻지 않는다.
onboarding.addEventListener('close', () => { if (!state.profile) applyProfile({ skipped: true }); });
$('#open-onboarding').addEventListener('click', openOnboarding);
render();
Object.assign(state, visit);
if (storageAvailable) persist();
if (storageAvailable && !state.profile) openOnboarding();
if (!storageAvailable) toast('저장된 설정을 읽을 수 없어 기본값으로 시작합니다.');
