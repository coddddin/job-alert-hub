import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { collect } from '../src/collect.js';
import { alio } from '../src/providers/alio.js';
import { publicJobs, readPublicBatch, type PublicJobObservation } from '../src/providers/public-jobs.js';

const extracted = (value: string) => ({ value, status: 'extracted' as const, evidence: 'fixture' });
const missing = { value: null, status: 'missing' as const, evidence: null };
const item: PublicJobObservation = {
  externalId: '10000001', url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/10000001',
  observedAt: '2026-11-14T00:00:00Z', extractorVersion: 'jobkorea-detail/1', warnings: [],
  fields: { company: extracted('예시랩'), title: extracted('백엔드 개발자'),
    location: extracted('서울 금천구'), experience: extracted('경력 (3년이상)'), deadline: extracted('2026.12.04(금)') },
};
const batch = (jobs: readonly unknown[]) => ({ version: 1, source: 'jobkorea', jobs });
const noFetch = vi.fn(() => { throw new Error('unexpected network'); });

describe('public job boundary', () => {
  it.each([null, [], {}, { ...batch([]), version: 2 }, { ...batch([]), source: 'alio' }, { ...batch([]), jobs: {} }])('rejects an invalid envelope: %j', value => {
    expect(() => readPublicBatch(value)).toThrow('Unsupported public job batch');
  });
  it.each([
    null, [], {}, { ...item, externalId: 1 }, { ...item, externalId: 'x' },
    { ...item, url: 'javascript:alert(1)' }, { ...item, url: item.url + '?tracking=1' },
    { ...item, observedAt: 'yesterday' }, { ...item, observedAt: '2026-13-99T00:00:00Z' },
    { ...item, observedAt: '2026-02-30T00:00:00Z' },
    { ...item, observedAt: 0 }, { ...item, extractorVersion: 'unknown/2' },
    { ...item, fields: null }, { ...item, fields: { ...item.fields, title: null } },
    { ...item, fields: { ...item.fields, title: { value: 'x', status: 'missing', evidence: null } } },
    { ...item, fields: { ...item.fields, title: { value: '', status: 'extracted', evidence: 'fixture' } } },
    { ...item, fields: { ...item.fields, title: { value: 'x', status: 'extracted', evidence: '' } } },
    { ...item, fields: { ...item.fields, title: { value: null, status: 'invalid', evidence: null } } },
    { ...item, fields: { ...item.fields, title: { ...missing, evidence: 'bad' } } },
    { ...item, warnings: [1] }, { ...item, warnings: '' },
  ])('skips malformed rows without losing valid siblings: %j', async value => {
    const result = await publicJobs(batch([value, item])).collect(noFetch);
    expect(result).toMatchObject({ total: 2, skipped: 1 });
    expect(result.jobs).toHaveLength(1);
  });
  it.each([
    { ...item, signals: { skills: [], duties: null, jobNames: [] } },
    { ...item, extractorVersion: 'jobkorea-detail/2', signals: { skills: ['Spring'], duties: null, jobNames: [1] } },
    { ...item, extractorVersion: 'jobkorea-detail/2', signals: { skills: 'Spring', duties: null, jobNames: [] } },
    { ...item, extractorVersion: 'jobkorea-detail/2', signals: { skills: [], duties: '', jobNames: [] } },
  ])('rejects signals on /1 or malformed signals: %j', async value => {
    expect(await publicJobs(batch([value])).collect(noFetch)).toMatchObject({ jobs: [], skipped: 1 });
  });
  it('classifies /2 rows by rule from signals; without signals only the model estimates', async () => {
    const v2 = { ...item, extractorVersion: 'jobkorea-detail/2', signals: { skills: ['Spring'], duties: null, jobNames: ['서버 개발'] } };
    const result = await publicJobs(batch([v2, { ...item, externalId: '10000002', url: `${item.url.slice(0, -1)}2`, extractorVersion: 'jobkorea-detail/2' }])).collect(noFetch);
    expect(result.jobs[0]).toMatchObject({ kind: 'development', role: '백엔드', classification: { method: 'rule', version: 'keyword-rules/3' } });
    // 사이트 키워드가 없으면 규칙은 정하지 못하고, 제목만으로 모델이 추정한다(확정 아님).
    expect(result.jobs[1]).toMatchObject({ kind: 'other', role: '', families: ['it'], classification: { method: 'model', version: 'family-model/1' } });
  });
  it('preserves raw fields and stable identity without fetching', async () => {
    const result = await publicJobs(batch([item])).collect(noFetch);
    expect(result.jobs[0]).toMatchObject({ id: 'jobkorea:10000001', company: '예시랩', title: '백엔드 개발자',
      raw: { location: '서울 금천구', experience: '경력 (3년이상)', deadline: '2026.12.04(금)' }, details: null, kind: 'other', role: '', classification: { method: 'model' } });
    expect(noFetch).not.toHaveBeenCalled();
  });
  it('retains unknown optional fields instead of inventing conditions', async () => {
    const fields = { ...item.fields, location: missing, experience: missing, deadline: { ...missing, status: 'conflict' } };
    const result = await publicJobs(batch([{ ...item, fields }])).collect(noFetch);
    expect(result.jobs[0]?.raw).toEqual({ location: '', experience: '', deadline: '' });
  });
  it.each(['company', 'title'])('skips missing mandatory %s', async name => {
    const result = await publicJobs(batch([{ ...item, fields: { ...item.fields, [name]: missing } }])).collect(noFetch);
    expect(result).toEqual({ jobs: [], skipped: 1, total: 1 });
  });
  it('quarantines duplicate identities including conflicting versions', async () => {
    expect(await publicJobs(batch([item, { ...item, fields: { ...item.fields, title: extracted('다른 공고') } }])).collect(noFetch))
      .toEqual({ jobs: [], skipped: 2, total: 2 });
  });
  it('handles an empty batch', async () => {
    expect(await publicJobs(batch([])).collect(noFetch)).toEqual({ jobs: [], skipped: 0, total: 0 });
  });
  it('combines with ALIO without changing its output', async () => {
    const fixture: unknown = JSON.parse(readFileSync(new URL('./fixtures/alio-page.json', import.meta.url), 'utf8'));
    const fetch = () => Promise.resolve(new Response(JSON.stringify(fixture)));
    const now = new Date('2026-11-14T00:00:00Z');
    const baseline = await collect([alio('test-key')], fetch, now);
    const combined = await collect([alio('test-key'), publicJobs(batch([item]))], fetch, now);
    expect(combined.jobs.filter(job => job.source !== 'jobkorea')).toEqual(baseline.jobs);
    expect(combined.sources[0]).toEqual(baseline.sources[0]);
    expect(combined.jobs).toHaveLength(baseline.jobs.length + 1);
    expect(combined.version).toBe(1);
  });
});

describe('classifyJobKorea (keyword rule + site job names)', () => {
  const s = (jobNames: string[], skills: string[] = []) => ({ jobNames, skills, duties: null });
  it('maps non-IT postings by site job names, keeps at most three families, and drops the apply-method label', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    expect(classifyJobKorea('그래픽 디자이너 정규직 채용', s(['홈페이지 지원', '그래픽 디자이너', '2D디자인']))).toMatchObject({ families: ['design'], classification: { method: 'source-tag' } });
    // 규칙이 비개발 신호(회로설계)로 동률 보류한 하드웨어 공고는 사이트 키워드 '임베디드'만으로 IT가 되지 않는다.
    // (확정되지 않은 공고에는 직무군 추정 모델이 붙을 수 있지만, 알림 대상인 규칙·사이트 키워드 판정은 아니다.)
    const hw = classifyJobKorea('IoT기기 HW회로설계', s(['HW 회로설계', 'MCU', '임베디드', '회로설계']));
    expect(hw.kind).toBe('other');
    expect(['none', 'model']).toContain(hw.classification.method);
    // 규칙이 묶음 공고(PM 제목)라 보류한 공고도 사이트 키워드만으로 IT가 되지 않는다.
    const bundled = classifyJobKorea('PMㆍPL / 모델러 / ETLㆍBIㆍAI 개발자 경력직 채용', s(['PM·PL', '모델러', '빅데이터', '딥러닝', 'SI개발']));
    expect(bundled.kind).toBe('other');
    expect(['none', 'model']).toContain(bundled.classification.method);
    const many = classifyJobKorea('아름다운가게 상근활동가 모집', s(['마케팅', '수배송', '생산', '교육', '서빙', '영업관리', '방송']));
    expect(many.families.length).toBeLessThanOrEqual(3);
  });
  it('does not confirm a bundled posting when most site job names are not IT, even if the rule says IT', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    const bundled = classifyJobKorea('신입/경력 수시채용', s(['경영기획', '사업기획', '재무기획', '재고관리', '정보보안', '클라우드개발자'], ['AWS']));
    // 규칙·키워드는 확정하지 않고 모델 추정으로만 남는다(알림 제외).
    expect(bundled).toMatchObject({ kind: 'other', classification: { method: 'model' } });
    // 확정은 못 해도 개발 신호가 있으면 IT 후보로 남겨 맞춤·알림에서 놓치지 않는다.
    expect(bundled.classification.candidates).toEqual(['it']);
    expect(classifyJobKorea('[웍스피어] 보안 엔지니어 (3년이상)', s(['보안운영엔지니어'])).classification.candidates).toEqual(['it']);
    expect(classifyJobKorea('초중등 수학선생님 모십니다', s(['수학강사'])).classification.candidates).toBeUndefined();
  });
  it('accepts IT from site job names when the rule lacked a second field, but not for bundled titles', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    // 제목에 개발 단어가 없어 규칙은 한 필드(사이트 키워드)만 보고 정하지 못한다 → 사이트 키워드가 두 번째 근거.
    const byNames = classifyJobKorea('[제로살롱] 신규 서비스 담당', s(['앱 개발자', '모바일App', '안드로이드']));
    expect(byNames).toMatchObject({ kind: 'development', families: ['it'], classification: { method: 'source-tag' } });
    expect(byNames.classification.evidence.every(e => !e.startsWith('tag:'))).toBe(true);
    expect(classifyJobKorea('2026 공채 신입사원 채용', s(['앱 개발자', '안드로이드'])).classification.method).not.toBe('source-tag');
  });
  it('puts the family the title names first, ignoring the company name, and never adds or drops families', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    // 키워드는 물류가 많지만 제목은 사무직(인사·행정·급여)이다.
    const office = classifyJobKorea('현장사무직(인사/행정/급여 담당자) 채용', s(['필드어드민 리더', '물류', '물류관리', '물류센터', '배송', '문서관리', '문서작성']));
    expect(office.families[0]).toBe('office');
    expect(office.families).toContain('logistics');
    // 회사 이름의 "건설"은 직무가 아니다: 회사 이름을 알면 키워드 순위(사무 3 > 건설 1)를 그대로 둔다.
    const names = s(['문서관리', '문서작성', '서무', '건축']);
    expect(classifyJobKorea('한빛건설 직원 채용', names).families[0]).toBe('construction');
    expect(classifyJobKorea('한빛건설 직원 채용', names, '한빛건설㈜').families).toEqual(['office', 'construction']);
    // "콘텐츠 마케터": 마케터(마케팅)가 콘텐츠(미디어)보다 많이 나온다.
    expect(classifyJobKorea('콘텐츠 마케터, CRM 마케터 채용', s(['콘텐츠마케터', 'CRM마케터', '카페·블로그관리', '키워드광고'])).families[0]).toBe('marketing');
  });
  it('treats 국비지원 courses as non-hiring', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    expect(classifyJobKorea('[국비지원법률사무원취업] 초보가능 전공 무관', s(['법률사무원', '법무사무원'])).classification.nonHiring).toBe(true);
  });
  it('estimates families with the model only when rules and site names cannot decide', async () => {
    const { classifyJobKorea } = await import('../src/providers/public-jobs.js');
    // 사전에 없는 '기술원·산업안전': 규칙·사전은 정하지 못하고 모델이 연구·엔지니어링으로 추정한다.
    const guess = classifyJobKorea('직원(정규직 기술원) 모집', s(['기술원', '산업안전']));
    expect(guess).toMatchObject({ classification: { method: 'model', version: 'family-model/1' } });
    expect(guess.families[0]).toBe('research');
    expect(guess.classification.confidence).toBeGreaterThan(0.5);
    expect(guess.classification.evidence).toContain('기술원');
    // 채용이 아닌 공고와 확정된 공고에는 모델을 쓰지 않는다.
    expect(classifyJobKorea('[국비지원] 웹개발자 취업교육생 모집', s(['웹개발'])).classification.method).not.toBe('model');
    expect(classifyJobKorea('그래픽 디자이너 정규직 채용', s(['그래픽 디자이너'])).classification.method).toBe('source-tag');
  });
});
