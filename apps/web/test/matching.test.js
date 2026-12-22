import test from 'node:test';
import assert from 'node:assert/strict';
import { jobs } from '../data/jobs.js';
import { defaults, matchesCatalogFilters, matchJob, notificationCandidates, remoteFit, remoteOf } from '../lib/matching.js';
import { initialState, sanitizeState } from '../lib/state.js';
import { normalizeJob } from '../lib/normalize-job.js';

test('서울 신입 목록: 경력무관 포함, 경력·지역·직무·교육은 제외', () => {
  assert.deepEqual(jobs.filter(job => matchJob(job).status === 'match').map(job => job.id), ['sample-1', 'sample-2', 'sample-3', 'sample-7', 'sample-9', 'sample-12']);
  assert.equal(matchJob(jobs[7]).status, 'review');
  for (const id of [4, 5, 6, 10, 11]) assert.equal(matchJob(jobs.find(job => job.id === `sample-${id}`)).status, 'exclude');
});
test('알림에는 기본적으로 경력무관과 미확인 공고가 포함되지 않는다', () => {
  assert.deepEqual(notificationCandidates(jobs, initialState().notifications).map(job => job.id), ['sample-1', 'sample-3', 'sample-7', 'sample-9', 'sample-12']);
});
test('복수 근무지와 경기 필터, 필수 키워드 모두 일치', () => {
  assert.deepEqual(notificationCandidates(jobs, { ...defaults, region: '경기' }).map(job => job.id), ['sample-5', 'sample-7']);
  assert.deepEqual(notificationCandidates(jobs, { ...defaults, keyword: 'react typescript' }).map(job => job.id), ['sample-1']);
});
test('모집 부문 경력 필수와 불명확한 조건을 보수적으로 처리', () => {
  assert.equal(matchJob(jobs[10]).status, 'exclude');
  assert.equal(matchJob({ ...jobs[0], ambiguous: true }).status, 'review');
  assert.equal(matchJob({ ...jobs[0], closed: true }).status, 'exclude');
});
test('목록 필터를 변경해도 알림 규칙은 독립적으로 유지', () => {
  const state = initialState();
  state.filters.role = '게임'; state.filters.keyword = 'hello';
  assert.equal(state.notifications.role, 'all');
  assert.equal(state.notifications.keyword, '');
  assert.equal(notificationCandidates(jobs, state.notifications).length, 5);
});
test('저장 데이터는 왕복 유지되고 잘못된 형태는 기본값으로 복구', () => {
  const state = initialState(); state.bookmarks = ['sample-1']; state.applications['sample-1'] = '지원 완료';
  assert.deepEqual(sanitizeState(JSON.parse(JSON.stringify(state))), state);
  assert.deepEqual(sanitizeState(null), initialState());
  const result = sanitizeState({ version: 1, filters: { role: 'bad', keyword: '<script>' }, bookmarks: ['sample-1', 'sample-1', {}, '__proto__'], applications: { 'sample-1': '지원 완료', '__proto__': '합격' } });
  assert.equal(result.filters.role, 'all'); assert.deepEqual(result.bookmarks, ['sample-1']);
  assert.deepEqual(result.applications, { 'sample-1': '지원 완료' });
});
test('원문 표기를 kr-job-parser로 해석한 값이 손으로 정리했던 샘플 값과 같다', () => {
  // 파서 도입 전 data/jobs.js에 직접 적어 두었던 정규화 값
  const expected = {
    'sample-1': ['new', ['서울'], '성동구', '2026-10-12'], 'sample-2': ['unspecified', ['서울'], '강남구', '2026-10-15'],
    'sample-3': ['new', ['서울'], '마포구', '2026-10-07'], 'sample-4': ['experienced', ['서울'], '구로구', '2026-10-20'],
    'sample-5': ['new', ['경기'], '성남시', '2026-10-18'], 'sample-6': ['new', ['서울'], '중구', '2026-10-16'],
    'sample-7': ['new', ['서울', '경기'], '서초구 · 성남시', null], 'sample-8': ['new', [], '미제공', '2026-10-14'],
    'sample-9': ['new', ['서울'], '금천구', '2026-10-23'], 'sample-10': ['new', ['서울'], '강남구', '2026-10-30'],
    'sample-11': ['experienced', ['서울'], '영등포구', '2026-10-22'], 'sample-12': ['new', ['서울'], '서대문구', '2026-10-09'],
  };
  for (const job of jobs) {
    assert.deepEqual([job.experience, job.locations, job.area, job.deadline], expected[job.id], job.id);
    assert.equal(job.closed, false, job.id);
  }
});
test('숨은 근무지가 있으면 다른 지역 검색에서 확인 필요로 분류', () => {
  const job = normalizeJob({ ...jobs[0], raw: { experience: '신입', location: '부산 외 2곳', deadline: '상시채용' } }, '2026-09-29');
  assert.equal(matchJob(job, { ...defaults, region: '서울' }).status, 'review');
  assert.equal(matchJob(job, { ...defaults, region: 'all' }).status, 'match');
  assert.equal(job.deadlineKind, 'rolling');
});
test('기준일에 이미 지난 마감은 제외', () => {
  const job = normalizeJob({ ...jobs[0], raw: { ...jobs[0].raw, deadline: '2026.09.01' } }, '2026-09-29');
  assert.equal(matchJob(job).status, 'exclude');
  assert.equal(matchJob(job).reason, '마감된 공고');
});
test('저장 상태는 수집 공고 ID와 모든 시·도를 받아들이고 그 밖의 값은 버린다', () => {
  const state = sanitizeState({ version: 1, filters: { region: '전남', role: '전산·IT' }, notifications: { region: '해외' }, bookmarks: ['alio:306649', 'sample-1', '<script>', 'alio:abc'], applications: { 'alio:1': '지원 완료', 'x:1:2': '합격' } });
  assert.equal(state.filters.region, '전남');
  assert.equal(state.filters.role, '전산·IT');
  assert.equal(state.notifications.region, '서울');
  assert.deepEqual(state.bookmarks, ['alio:306649', 'sample-1']);
  assert.deepEqual(state.applications, { 'alio:1': '지원 완료' });
});
test('첫 방문 답(직무군·경력)으로 맞춤을 고르고, 직무를 모르는 공고는 확인 필요로 둔다', () => {
  const base = { ...defaults, family: 'mine', families: ['medical'], career: 'any', region: 'all' };
  const nurse = normalizeJob({ ...jobs[0], id: 'alio:9', kind: 'other', role: '보건.의료', families: ['medical'], raw: { experience: '경력 3년 이상', location: '서울', deadline: '상시채용' } }, '2026-09-29');
  const unknown = { ...nurse, id: 'jobkorea:1', families: [], classification: { method: 'none', version: 'none', evidence: [] } };
  assert.equal(matchJob(nurse, base).status, 'match');
  assert.equal(matchJob(jobs[0], base).status, 'exclude'); // IT 공고는 관심 직무 아님
  assert.equal(matchJob(unknown, base).status, 'review');
  assert.deepEqual(notificationCandidates([nurse, unknown], base).map(job => job.id), ['alio:9']);
  const guessed = { ...nurse, id: 'jobkorea:2', classification: { method: 'model', version: 'family-model/1', evidence: ['간호'], confidence: 0.93 } };
  // 모델 추정은 확정이 아니다: 맞춤에는 확인 필요로 보이고 알림에서는 빠진다.
  assert.deepEqual(matchJob(guessed, base), { status: 'review', reason: '의료·보건·복지 추정 · 직무 확인 필요', estimated: true });
  assert.deepEqual(notificationCandidates([guessed], base), []);
  assert.equal(matchJob(nurse, { ...base, career: 'new' }).reason, '경력 필수');
  assert.equal(matchJob(jobs[0], { ...defaults, career: 'experienced' }).status, 'match'); // 경력자도 신입 공고를 본다
  const saved = sanitizeState({ version: 1, profile: { families: ['medical', 'bad', 'medical'], career: 'any', region: 'all' } });
  assert.deepEqual(saved.profile, { families: ['medical'], career: 'any', region: 'all' });
  assert.equal(sanitizeState({ version: 1, profile: { families: [] } }).profile, null);
});
test('직무를 확정 못 한 IT 후보는 IT 관심자에게 확인 필요로 보이고 알림에도 들어간다', () => {
  const base = { ...defaults, family: 'mine', families: ['it'], career: 'any', region: 'all' };
  const candidate = { ...jobs[0], id: 'jobkorea:3', kind: 'other', role: '', families: [], classification: { method: 'none', version: 'keyword-rules/1', evidence: ['title:보안 엔지니어'], candidates: ['it'] } };
  assert.deepEqual(matchJob(candidate, base), { status: 'review', reason: 'IT·개발 후보 · 직무 확인 필요', candidate: true });
  assert.deepEqual(notificationCandidates([candidate], base).map(job => job.id), ['jobkorea:3']);
  // 다른 직무군 관심자에게는 후보가 아니므로 기존처럼 분류 대기(알림 없음).
  assert.deepEqual(notificationCandidates([candidate], { ...base, families: ['medical'] }), []);
  // 모델이 추정을 붙여도 후보 표시는 남아 알림에서 빠지지 않는다(모델이 다른 직무군으로 추정해도).
  const estimated = { ...candidate, families: ['it'], classification: { ...candidate.classification, method: 'model', version: 'family-model/1', confidence: 0.9 } };
  const elsewhere = { ...estimated, id: 'jobkorea:4', families: ['office'] };
  assert.equal(matchJob(estimated, base).candidate, true);
  assert.equal(matchJob(elsewhere, base).candidate, true);
  assert.deepEqual(notificationCandidates([estimated, elsewhere], base).map(job => job.id), ['jobkorea:3', 'jobkorea:4']);
  assert.equal(matchJob(elsewhere, { ...base, families: ['medical'] }).status, 'exclude');
});

test('사용자가 고친 직무(method user)는 확정 분류다: 맞춤 일치·알림 포함, 비채용 표시는 제외', () => {
  const base = { ...defaults, family: 'mine', families: ['office'], career: 'any', region: 'all' };
  const model = { method: 'model', version: 'family-model/1', evidence: ['개발'], confidence: 0.9 };
  const fixed = { ...jobs[0], id: 'saramin:5', families: ['office'], classification: { method: 'user', version: 'feedback/1', evidence: ['사용자 수정'], previous: model } };
  assert.equal(matchJob(fixed, base).status, 'match');
  assert.deepEqual(notificationCandidates([fixed], base).map(job => job.id), ['saramin:5']);
  assert.equal(matchJob(fixed, { ...base, families: ['it'] }).status, 'exclude'); // 원래 추정(IT)은 더 쓰지 않는다
  const notHiring = { ...fixed, classification: { ...fixed.classification, nonHiring: true } };
  assert.equal(matchJob(notHiring, base).status, 'exclude');
});

const withLocation = raw => normalizeJob({ ...jobs[0], raw: { ...jobs[0].raw, location: raw } }, '2026-11-29');
test('근무 형태 필터: 재택 가능은 전면+병행, 전면 재택은 전면만, 기본은 전체', () => {
  const full = withLocation('재택근무'), partial = withLocation('서울 강남구 (재택 병행)'), office = withLocation('서울 강남구');
  const base = { ...defaults, region: 'all' };
  for (const job of [full, partial, office]) assert.equal(matchJob(job, base).status, 'match');
  const possible = { ...base, remote: 'possible' }, onlyFull = { ...base, remote: 'full' };
  assert.deepEqual([full, partial, office].map(job => matchJob(job, possible).status), ['match', 'match', 'exclude']);
  assert.deepEqual([full, partial, office].map(job => matchJob(job, onlyFull).status), ['match', 'exclude', 'exclude']);
  assert.equal(matchJob(office, possible).reason, '재택 아님');
  assert.match(matchJob(full, onlyFull).reason, /전면 재택/);
  assert.match(matchJob(partial, possible).reason, /재택 가능/);
  assert.deepEqual([full, partial, office].map(job => matchesCatalogFilters(job, onlyFull)), [true, false, false]);
  assert.deepEqual([full, partial, office].map(job => matchesCatalogFilters(job, base)), [true, true, true]);
});
test('근무 형태 필터: 근무지를 모르거나 숨은 근무지가 있으면 맞춤에서는 확인 필요, 전체 탭에서는 재택이 확인된 공고만', () => {
  const filters = { ...defaults, region: 'all', remote: 'possible' };
  for (const raw of ['', '외 2곳 서울 강남구']) {
    const job = withLocation(raw);
    assert.equal(remoteFit(job, filters), 'unknown', raw);
    assert.deepEqual(matchJob(job, filters), { status: 'review', reason: '재택 여부 확인 필요' });
    assert.equal(matchesCatalogFilters(job, filters), false);
  }
  assert.equal(remoteFit({ title: 'x' }, filters), 'unknown');
  assert.equal(notificationCandidates([withLocation('')], filters).length, 0);
  assert.equal(notificationCandidates([withLocation('재택근무')], filters).length, 1);
});
test('근무 형태는 알림 설정에도 저장되고 잘못된 값은 기본값', () => {
  const state = initialState(); state.filters.remote = 'full'; state.notifications.remote = 'possible';
  assert.deepEqual(sanitizeState(JSON.parse(JSON.stringify(state))), state);
  const bad = sanitizeState({ version: 1, filters: { remote: 'x' }, notifications: { remote: 3 } });
  assert.equal(bad.filters.remote, 'any'); assert.equal(bad.notifications.remote, 'any');
  assert.equal(initialState().filters.remote, 'any');
});

test('근무지 칸에 없으면 제목·꼬리표의 재택 표기를 본다(원격운영 같은 다른 뜻은 빼고, 가능·병행·or는 병행)', () => {
  const job = (title, tags = []) => normalizeJob({ ...jobs[0], id: 'saramin:1', title, tags, skills: tags, raw: { ...jobs[0].raw, location: '서울 강남구' } }, '2026-09-29');
  assert.equal(remoteOf(job('[재택근무] 튜터 모집')), 'full');
  assert.equal(remoteOf(job('브랜드 디자이너(사무실출근or재택)')), 'partial');
  assert.equal(remoteOf(job('웹툰 광고 디자이너(재택 가능)')), 'partial');
  assert.equal(remoteOf(job('재택사무직', ['재택 근무'])), 'full');
  assert.equal(remoteOf(job('정보보안 솔루션 원격운영 엔지니어')), 'none');
  assert.equal(remoteOf(job('백엔드 개발자')), 'none');
  const filters = { ...defaults, family: 'all', region: 'all', career: 'any' };
  assert.equal(remoteFit(job('[재택] 기획'), { ...filters, remote: 'full' }), 'yes');
  assert.equal(remoteFit(job('디자이너(재택 가능)'), { ...filters, remote: 'full' }), 'no');
  assert.equal(remoteFit(job('디자이너(재택 가능)'), { ...filters, remote: 'possible' }), 'yes');
  assert.equal(remoteFit(job('백엔드 개발자'), { ...filters, remote: 'possible' }), 'no');
});

test('아직 보내지 않는 이메일·카카오톡 알림은 꺼진 상태로 시작하고, 예전에 켜 둔 값도 켜지지 않는다', () => {
  assert.equal(initialState().notifications.email, false);
  assert.equal(initialState().notifications.kakao, false);
  const state = sanitizeState({ version: 1, notifications: { email: true, kakao: true, frequency: 'daily' } });
  assert.equal(state.notifications.email, false);
  assert.equal(state.notifications.kakao, false);
  assert.equal(state.notifications.frequency, 'daily');
});
