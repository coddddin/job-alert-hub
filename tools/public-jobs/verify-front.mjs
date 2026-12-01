/**
 * One browser pass over the real user flow on the existing jobs screen.
 *
 *   node tools/public-jobs/verify-front.mjs --combined merged.json --base alio.json [--shots DIR]
 *
 * Needs Playwright (preinstalled in the dev container; not a repo dependency). It never
 * fetches remote sites: both snapshots are served locally by the production server routes.
 * Prints a JSON record of every checked step; exits 1 on the first failed expectation.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from '../../apps/web/server.mjs';
import { normalizeJob } from '../../apps/web/lib/normalize-job.js';
import { cleanCompanyName } from '../../apps/web/lib/company-links.js';
import { extractExport, MAX_URL, validateExport } from '../../apps/web/lib/feedback.js';
import { defaults, matchesCatalogFilters, matchJob, notificationCandidates } from '../../apps/web/lib/matching.js';
import { initialState, storageKey } from '../../apps/web/lib/state.js';
import { FAMILIES } from '../../apps/web/lib/taxonomy.js';

const { values } = parseArgs({ options: { combined: { type: 'string' }, base: { type: 'string' }, shots: { type: 'string' } } });
if (!values.combined || !values.base) throw new Error('Usage: verify-front.mjs --combined merged.json --base alio.json');
const { chromium } = createRequire(import.meta.url)('playwright');
const snapshot = JSON.parse(await readFile(values.combined, 'utf8'));
const count = name => snapshot.jobs.filter(job => job.id.startsWith(`${name}:`)).length;
const log = {};
const privateSources = snapshot.sources.map(source => source.name).filter(name => name !== 'alio');
const TAGS = { jobkorea: '잡코리아', saramin: '사람인' };
// Independent expectation for the personal tab and alerts: the same library rules applied in Node,
// with the filters the page sets from a first-visit answer (app.js applyProfile).
const normalized = snapshot.jobs.map(job => normalizeJob({ ...job, skills: job.tags ?? [] }, snapshot.today));
const familyIds = labels => labels.map(label => FAMILIES.find(family => family.label === label).id);
const profileFilters = ({ families, career, region }) => ({ family: 'mine', families: familyIds(families), career, region, role: 'all' });
const expectedMatch = (name, profile) => normalized.filter(job => job.id.startsWith(`${name}:`) &&
  matchJob(job, { ...defaults, ...profileFilters(profile) }).status === 'match').length;
const expectedAlerts = (name, profile) => notificationCandidates(normalized, { ...initialState().notifications, ...profileFilters(profile) })
  .filter(job => job.id.startsWith(`${name}:`)).length;
const sum = values => values.reduce((a, b) => a + b, 0);

async function serve(file) {
  const server = createServer({ snapshot: file });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}
const rows = page => page.locator('#job-list tr:not(.empty)').count();
/** 첫 방문 질문에 답한다. families는 화면 라벨, region은 시·도 또는 'all'. */
async function answer(page, { families, career, region }) {
  await page.waitForSelector('#onboarding[open]');
  for (const box of await page.locator('#onboarding-families input').all()) await box.setChecked(false);
  for (const label of families) await page.locator('#onboarding-families label', { hasText: label }).locator('input').check();
  await page.locator(`#onboarding-careers input[value="${career}"]`).check();
  await page.selectOption('#onboarding-region', region);
  await page.click('#onboarding-form button[type="submit"]');
  await page.waitForSelector('#onboarding', { state: 'hidden' });
}
const IT_NEW_SEOUL = { families: ['IT·개발'], career: 'new', region: '서울' };
const shot = (page, name) => values.shots && page.screenshot({ path: path.join(values.shots, `${name}.png`), fullPage: false });

const browser = await chromium.launch();
const combined = await serve(values.combined);
const alioOnly = await serve(values.base);
try {
  // ALIO-only reference: the previous start tab and personal results.
  const ref = await (await browser.newContext()).newPage();
  await ref.goto(alioOnly.url);
  await ref.waitForSelector('#job-list tr');
  await answer(ref, IT_NEW_SEOUL);
  assert.equal(await ref.locator('[data-tab="match"]').getAttribute('aria-selected'), 'true');
  assert.equal(await ref.locator('#source-filter').isHidden(), true);
  const refMatch = Number(await ref.textContent('#tab-match'));
  await ref.click('[data-view="alerts"]');
  const refAlerts = await ref.locator('#alert-preview li:not(.muted)').count();
  log.alioOnly = { profile: 'IT·개발/신입/서울', startTab: 'match', sourceFilterHidden: true, match: refMatch, alerts: refAlerts };

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(combined.url);
  await page.waitForSelector('#job-list tr');
  // 0. 첫 방문: 질문이 열리고, 건너뛰면 전체 공고를 둘러본다.
  assert.equal(await page.locator('#onboarding').isVisible(), true);
  await shot(page, '0-onboarding');
  await page.click('#onboarding-skip');
  // Skipping applies the "browse everything" profile when the dialog's close event fires; wait for it
  // (otherwise the default IT filter can still be in place for a moment).
  await page.waitForFunction(() => document.querySelector('#filter-family')?.value === 'all');

  // 1. Load: both sources, with per-source collection time and no stale marker.
  const edition = await page.textContent('#edition');
  const colophon = await page.textContent('#colophon-note');
  for (const source of snapshot.sources) assert.ok(edition.includes(source.label), edition);
  assert.ok(!edition.includes('오래된 데이터'), edition);
  assert.equal((colophon.match(/수집/g) ?? []).length, snapshot.sources.length, colophon);
  assert.equal(Number(await page.textContent('#tab-all')), snapshot.jobs.length);
  assert.equal(await rows(page), snapshot.jobs.length);
  log.load = { edition, colophon, startTab: 'all', rows: snapshot.jobs.length };
  await shot(page, '1-load');

  // 2. Source filter, with the short source tag on every row.
  const perSource = {};
  for (const { name } of snapshot.sources) {
    await page.selectOption('#filter-source', name);
    perSource[name] = await rows(page);
    assert.equal(perSource[name], count(name));
    if (TAGS[name]) assert.equal(await page.locator(`#job-list .source-tag[data-source="${name}"]`).count(), count(name));
  }
  log.sourceFilter = perSource;

  // 2b. Sort: 표의 열 제목을 누르면 그 열로 정렬하고, 다시 누르면 뒤집히며, 새로고침해도 유지된다.
  await page.selectOption('#filter-source', 'all');
  const titles = () => page.locator('#job-list .job-title').allTextContents();
  // 공고명 정렬은 공고명으로만 정렬한다(마감일 없는 공고도 제자리). 같은 공고명끼리의 순서는 비교하지 않아도 된다.
  const shown = await titles();
  const ordered = dir => [...shown].sort((a, b) => dir * a.localeCompare(b, 'ko'));
  const byTitle = ordered(1);
  const titleHeader = page.locator('th', { has: page.locator('[data-sort="title"]') });
  assert.equal(await page.locator('th [data-sort="deadline"]').first().getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#sort-bar').isVisible(), false); // 넓은 화면은 머리글로 정렬
  await page.click('th [data-sort="title"]');
  assert.deepEqual(await titles(), byTitle);
  assert.equal(await titleHeader.getAttribute('aria-sort'), 'ascending');
  assert.equal(await page.locator('th [data-sort="title"]').getAttribute('data-dir'), 'asc'); // ▲는 CSS가 글자 앞에 그린다
  await page.click('th [data-sort="title"]');
  assert.deepEqual(await titles(), ordered(-1));
  assert.equal(await titleHeader.getAttribute('aria-sort'), 'descending');
  await page.reload();
  await page.waitForSelector('#job-list tr');
  assert.deepEqual(await titles(), ordered(-1));
  // 좁은 화면은 머리글이 숨겨지므로 같은 항목의 버튼 줄로 정렬하고, 가로 스크롤이 생기지 않는다.
  await page.setViewportSize({ width: 375, height: 800 });
  assert.equal(await page.locator('#sort-bar').isVisible(), true);
  assert.equal(await page.locator('#sort-bar [data-sort="title"]').getAttribute('data-dir'), 'desc');
  await page.click('#sort-bar [data-sort="deadline"]');
  assert.equal(await page.locator('#sort-bar [data-sort="deadline"]').getAttribute('aria-pressed'), 'true');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  log.sort = { rows: byTitle.length, header: 'title asc → desc, persisted after reload', mobile: 'sort bar visible, no horizontal scroll' };

  // 2c. 미리보기 패널: 1600px 이상은 행을 누르면 오른쪽 패널에 상세가 뜨고, 그보다 좁으면 팝업을 쓴다.
  const paneTitle = () => page.locator('#pane-content h2').textContent();
  const selectedTitle = () => page.locator('#job-list tr.selected .job-title').textContent();
  await page.click('#job-list .job-title >> nth=0');
  assert.equal(await page.locator('#job-dialog').evaluate(dialog => dialog.open), true); // 1280px: 팝업
  assert.equal(await page.locator('#preview-pane').isHidden(), true);
  await page.click('#close-dialog');
  await page.setViewportSize({ width: 1680, height: 1000 });
  assert.equal(await page.locator('#preview-pane').isVisible(), true);
  assert.equal(await paneTitle(), await selectedTitle()); // 처음에는 첫 공고
  assert.equal(await page.locator('#job-list tr.selected').count(), 1);
  const firstTitle = await paneTitle();
  await page.click('#job-list tr >> nth=3 >> .cell-exp');
  const clickedTitle = await page.locator('#job-list tr >> nth=3 >> .job-title').textContent();
  assert.equal(await paneTitle(), clickedTitle);
  assert.equal(await page.locator('#job-list tr >> nth=3 >> .job-title').getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('#job-dialog').evaluate(dialog => dialog.open), false);
  await page.hover('#job-list tr >> nth=5 >> .cell-loc'); // 마우스 올리기는 짧은 지연 뒤에 바뀐다
  const hoveredTitle = await page.locator('#job-list tr >> nth=5 >> .job-title').textContent();
  await page.waitForFunction(title => document.querySelector('#pane-content h2')?.textContent === title, hoveredTitle);
  assert.ok(new Set([firstTitle, clickedTitle, hoveredTitle]).size >= 2);
  await shot(page, '2c-preview-1680');
  await page.click('th [data-sort="title"]'); // 정렬해도 패널에는 그 공고(또는 첫 공고)가 남는다
  assert.equal(await page.locator('#job-list tr.selected').count(), 1);
  assert.equal(await paneTitle(), await selectedTitle());
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot(page, '2c-preview-1920');
  await page.click('#close-pane');
  assert.equal(await page.locator('#preview-pane').isHidden(), true);
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.locator('#preview-pane').isHidden(), true);
  // 👎로 공고가 목록에서 빠지면 패널은 목록 첫 공고가 아니라 바로 다음 공고로 넘어간다(다른 단계를 흔들지 않게 별도 컨텍스트).
  {
    const ctx = await browser.newContext({ viewport: { width: 1680, height: 1000 } });
    try {
      await ctx.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [storageKey, JSON.stringify({ version: 1, profile: { skipped: true }, filters: { family: 'all', role: 'all', career: 'any', region: 'all', includeUnspecified: true, keyword: '' } })]);
      const p = await ctx.newPage();
      await p.goto(combined.url);
      await p.waitForSelector('#job-list tr');
      await p.waitForFunction(() => document.querySelector('#filter-family')?.value === 'all');
      const titles = () => p.locator('#job-list .job-title').allTextContents();
      const before = await titles();
      await p.click('#job-list tr >> nth=2 >> .cell-exp');
      assert.equal(await p.locator('#pane-content h2').textContent(), before[2]);
      await p.click('#pane-content [data-fb="vote"][data-value="down"]');
      assert.equal(await p.locator('#pane-content h2').textContent(), before[3]); // 바로 다음 공고
      assert.equal(await p.locator('#job-list tr.selected .job-title').textContent(), before[3]);
      const after = await titles();
      assert.equal(after.includes(before[2]), false);
      const last = after.length - 1; // 마지막 공고를 👎하면 이전 공고로 간다
      await p.click(`#job-list tr >> nth=${last} >> .cell-exp`);
      await p.click('#pane-content [data-fb="vote"][data-value="down"]');
      assert.equal(await p.locator('#pane-content h2').textContent(), after[last - 1]);
    } finally { await ctx.close(); }
  }
  log.previewPane = { wide: '1680px 행 클릭·마우스 올리기 → 패널 제목 일치, aria-current', narrow: '1280px 팝업 유지', closeButton: true, dislike: '👎 → 바로 다음 공고(마지막이면 이전)' };

  // 2c. 새 공고 표시: 첫 방문엔 NEW가 없고, 다음 방문부터 지난 방문 이후 firstSeenAt인 공고에만 배지·토글이 나온다.
  {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const ids = await page.locator('#job-list .job-title').evaluateAll(list => list.slice(0, 3).map(el => el.dataset.detail));
    const marked = { ...snapshot, jobs: snapshot.jobs.map(job => ({ ...job, firstSeenAt: ids.includes(job.id) ? '2026-11-20T12:00:00.000Z' : '2026-11-01T00:00:00.000Z' })) };
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'new-badge-')), 'snapshot.json');
    await writeFile(file, JSON.stringify(marked));
    const fresh = await serve(file);
    try {
      const open = async seed => {
        const ctx = await browser.newContext();
        if (seed) await ctx.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, ['job-alert-hub:prototype:v1', JSON.stringify({ version: 1, profile: { skipped: true }, filters: { family: 'all', role: 'all', career: 'any', region: 'all', includeUnspecified: true, keyword: '' }, lastVisit: seed })]);
        const p = await ctx.newPage();
        await p.goto(fresh.url);
        await p.waitForSelector('#job-list tr');
        return { ctx, p };
      };
      const first = await open(null);
      assert.equal(await first.p.locator('.new-badge').count(), 0);
      assert.equal(await first.p.locator('#new-bar').isHidden(), true);
      assert.ok(await first.p.evaluate(() => JSON.parse(localStorage.getItem('job-alert-hub:prototype:v1')).lastActive));
      await first.ctx.close();
      const next = await open('2026-11-10T00:00:00.000Z');
      const q = next.p;
      await q.waitForFunction(() => document.querySelector('#filter-family')?.value === 'all');
      assert.equal(await q.locator('#job-list tr:not(.empty) .new-badge').count(), 3);
      assert.equal(await q.textContent('#new-count'), '3');
      await q.click('#new-toggle');
      assert.equal(await rows(q), 3);
      assert.equal(await q.locator('#new-toggle').getAttribute('aria-pressed'), 'true');
      await q.setViewportSize({ width: 375, height: 800 });
      assert.ok(await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await shot(q, '2c-new-badge');
      await q.click('#new-toggle');
      assert.equal(await rows(q), snapshot.jobs.length);
      await q.reload(); // 30분 안의 새로고침은 같은 방문: NEW가 그대로 남는다.
      await q.waitForSelector('#job-list tr');
      assert.equal(await q.textContent('#new-count'), '3');
      // 30분 넘게 비웠다 다시 오면(마지막으로 연 시각을 앞당겨 흉내) 그 시각이 기준이 되어 NEW가 없다.
      await q.evaluate(key => { const v = JSON.parse(localStorage.getItem(key)); v.lastActive = '2026-11-25T00:00:00.000Z'; localStorage.setItem(key, JSON.stringify(v)); }, 'job-alert-hub:prototype:v1');
      await q.reload();
      await q.waitForSelector('#job-list tr');
      assert.equal(await q.locator('.new-badge').count(), 0);
      assert.equal(await q.locator('#new-bar').isHidden(), true);
      await next.ctx.close();
      log.newBadge = { firstVisit: 'no badge, no toggle', nextVisit: '3 NEW rows, toggle filters to 3', afterReload: 'kept within 30 min', nextVisit30m: 'none', mobile: 'no horizontal scroll' };
    } finally { fresh.server.close(); }
  }

  // 3-4. Per private source: search a real job by company, open its detail, check the original link.
  log.search = {};
  log.detail = {};
  for (const name of privateSources) {
    await page.selectOption('#filter-source', name);
    const target = snapshot.jobs.find(job => job.id.startsWith(`${name}:`));
    await page.fill('input[name="keyword"]', target.company);
    const hits = await rows(page);
    assert.ok(hits >= 1);
    assert.ok(await page.locator(`[data-detail="${target.id}"]`).isVisible());
    assert.equal(await page.locator(`[data-detail="${target.id}"]`).locator('xpath=..').locator('.source-tag').textContent(), TAGS[name]);
    log.search[name] = { keyword: target.company, hits };
    await shot(page, `3-search-${name}`);
    await page.click(`[data-detail="${target.id}"]`);
    await page.waitForSelector('#job-dialog[open]');
    const dialog = await page.textContent('#dialog-content');
    assert.ok(dialog.includes(target.title) && dialog.includes(TAGS[name]), dialog);
    const hrefs = await page.locator('#dialog-content a[href]').evaluateAll(links => links.map(link => link.href));
    assert.ok(hrefs.includes(target.url), JSON.stringify(hrefs));
    log.detail[name] = { id: target.id, title: target.title, originalLink: target.url };
    // 회사 정보 줄: 검색 링크 3개가 있고, 주소에 정리한 회사명이 들어 있다.
    const companyHrefs = hrefs.filter(href => /jobplanet|search\.naver/.test(href));
    const companyName = cleanCompanyName(target.company);
    assert.equal(companyHrefs.length, 3, JSON.stringify(hrefs));
    assert.ok(companyHrefs.every(href => href.includes(encodeURIComponent(companyName))), JSON.stringify(companyHrefs));
    log.companyLinks = { ...log.companyLinks, [name]: { company: companyName, links: companyHrefs.length } };
    await shot(page, `4-detail-${name}`);
    await page.click('#close-dialog');
    await page.fill('input[name="keyword"]', '');
  }
  const target = snapshot.jobs.find(job => job.id.startsWith(`${privateSources.at(-1)}:`));
  await page.selectOption('#filter-source', privateSources.at(-1));

  // 5. Scrap, then confirm it survives a reload and appears in the saved view.
  await page.click(`[data-save="${target.id}"]`);
  assert.equal(await page.locator(`[data-save="${target.id}"]`).getAttribute('aria-pressed'), 'true');
  await page.reload();
  await page.waitForSelector('#job-list tr');
  await page.click('[data-view="saved"]');
  await page.click('[data-tab="all"]');
  assert.equal(await page.textContent('#saved-count'), '1');
  assert.ok(await page.locator(`[data-detail="${target.id}"]`).isVisible());
  log.scrap = { id: target.id, savedCount: 1, persistedAfterReload: true };

  // 5b. 스크랩 마감 알림: 마감 임박 안내(닫으면 그날은 숨김)와 캘린더(.ics) 내려받기. 실제 브라우저라 CSP에 막히는지도 함께 본다.
  const dayDiff = job => Math.round((Date.parse(job.deadline) - Date.parse(snapshot.today)) / 86_400_000);
  const soonJob = normalized.find(job => job.deadline && !job.closed && dayDiff(job) >= 0 && dayDiff(job) <= 3);
  const rollingJob = normalized.find(job => !job.deadline && !job.closed);
  assert.ok(soonJob && rollingJob, 'snapshot needs a D-3 job and a rolling job');
  const setBookmarks = (ids, dismissed) => page.evaluate(([key, ids, dismissed]) => {
    const saved = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...saved, bookmarks: ids, soonDismissed: dismissed }));
  }, [storageKey, ids, dismissed]);
  const cspViolations = [];
  page.on('console', message => { if (/Content Security Policy/i.test(message.text())) cspViolations.push(message.text()); });
  await setBookmarks([target.id, soonJob.id, rollingJob.id], null);
  await page.reload();
  await page.waitForSelector('#job-list tr');
  const soonCount = normalized.filter(job => [target.id, soonJob.id, rollingJob.id].includes(job.id) && job.deadline && !job.closed && dayDiff(job) >= 0 && dayDiff(job) <= 3).length;
  assert.equal(await page.locator('#soon-bar').isVisible(), true);
  assert.equal((await page.textContent('#soon-text')).trim(), `스크랩한 공고 ${soonCount}건이 3일 안에 마감돼요`);
  await shot(page, '5b-soon-bar');
  await page.setViewportSize({ width: 375, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.click('#soon-go');
  assert.equal(await page.locator('#soon-bar').isVisible(), false);
  assert.equal(await page.locator('#download-ics').isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await shot(page, '5b-saved-mobile');
  await page.setViewportSize({ width: 1280, height: 900 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-ics')]);
  assert.equal(download.suggestedFilename(), 'job-alert-scraps.ics');
  const ics = await readFile(await download.path(), 'utf8');
  const events = (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  const expectedEvents = [target, soonJob].filter(job => normalized.find(n => n.id === job.id)?.deadline && !normalized.find(n => n.id === job.id).closed).length;
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.includes('BEGIN:VALARM') && ics.includes('TRIGGER:-P2DT15H') && ics.includes('TRIGGER:-PT15H'));
  assert.equal(events, expectedEvents);
  assert.ok(ics.includes(`UID:${soonJob.id}@job-alert-hub`) && !ics.includes(`UID:${rollingJob.id}@`));
  assert.ok(/마감일 없는 \d+건은 빠져요/.test(await page.textContent('#ics-note')));
  // 닫으면 그날은 새로고침해도 다시 보이지 않는다.
  await page.click('[data-view="feed"]');
  assert.equal(await page.locator('#soon-bar').isVisible(), true);
  await page.click('#soon-close');
  await page.reload();
  await page.waitForSelector('#job-list tr');
  assert.equal(await page.locator('#soon-bar').isVisible(), false);
  assert.deepEqual(cspViolations, []);
  await setBookmarks([target.id], null);
  await page.reload();
  await page.waitForSelector('#job-list tr');
  log.scrapCalendar = { soonBanner: `${soonCount}건`, dismissedStaysHidden: true, download: 'job-alert-scraps.ics', events, valarms: (ics.match(/BEGIN:VALARM/g) ?? []).length, rollingExcluded: true, cspViolations: 0, mobile: 'no horizontal scroll' };

  // 6. Personal tab and alerts with the same first-visit answers as ALIO-only: ALIO results are unchanged,
  //    private jobs enter only as the same library rules say, and JobKorea rows are always rule-classified IT.
  const byId = new Map(snapshot.jobs.map(job => [job.id, job]));
  const jobkoreaRows = page => page.locator('#job-list [data-detail^="jobkorea:"]').evaluateAll(rows => rows.map(row => row.dataset.detail));
  const assertRuleIt = ids => {
    for (const id of ids) {
      const job = byId.get(id);
      assert.equal(job.kind, 'development', id);
      assert.ok(job.families?.includes('it'), id);
      // 키워드 규칙 또는 사이트 직무 키워드(두 번째 근거)로 정한 IT만. 미분류·모델 추정은 맞춤에 오지 않는다.
      assert.ok(['rule', 'source-tag'].includes(job.classification?.method), id);
      assert.ok(!job.classification.nonHiring, id);
    }
  };
  await page.click('[data-view="feed"]');
  await page.selectOption('#filter-source', 'all');
  await page.click('#open-onboarding');
  await answer(page, IT_NEW_SEOUL);
  assert.equal(await page.locator('[data-tab="match"]').getAttribute('aria-selected'), 'true');
  const match = Number(await page.textContent('#tab-match'));
  const inMatch = { alio: await page.locator('#job-list [data-detail^="alio:"]').count() };
  for (const name of privateSources) {
    inMatch[name] = await page.locator(`#job-list [data-detail^="${name}:"]`).count();
    assert.equal(inMatch[name], expectedMatch(name, IT_NEW_SEOUL), name);
  }
  assert.equal(inMatch.alio, refMatch);
  assertRuleIt(await jobkoreaRows(page));
  assert.equal(match, sum(Object.values(inMatch)));
  await page.click('[data-view="alerts"]');
  const alerts = await page.locator('#alert-preview li:not(.muted)').count();
  const privateAlerts = Object.fromEntries(privateSources.map(name => [name, expectedAlerts(name, IT_NEW_SEOUL)]));
  assert.equal(alerts, refAlerts + sum(Object.values(privateAlerts)));
  log.regression = { match, inMatch, alerts, privateAlerts, alioAlertsUnchanged: refAlerts };

  // 7. A non-IT user: only their job family reaches the personal tab, and the answer survives a reload.
  await page.click('[data-view="feed"]');
  await page.click('#open-onboarding');
  const MEDICAL = { families: ['의료·보건·복지'], career: 'any', region: 'all' };
  await answer(page, MEDICAL);
  const medical = await page.locator('#job-list [data-detail]').evaluateAll(buttons => buttons.map(b => b.dataset.detail));
  // Saramin fills families from site tags, so its medical postings reach a medical profile too.
  const saraminMedical = medical.filter(id => id.startsWith('saramin:')).length;
  if (privateSources.includes('saramin')) assert.equal(saraminMedical, expectedMatch('saramin', MEDICAL));
  assert.ok(medical.length > 0);
  assert.ok(medical.every(id => byId.get(id)?.families?.includes('medical')), 'non-medical job in personal tab');
  await shot(page, '7-medical');
  await page.reload();
  await page.waitForSelector('#job-list tr');
  assert.equal(await page.locator('#onboarding').isVisible(), false);
  assert.match(await page.textContent('#filter-family'), /내 관심 직무 \(의료·보건·복지\)/);
  log.personalized = { profile: '의료·보건·복지/상관없음/전국', match: medical.length, saraminMedical, allMedical: true, persistedAfterReload: true };

  // 8. IT, new graduate, any region: a JobKorea IT job open to new graduates reaches the personal tab,
  //    and its detail shows the source. (Seoul alone may have none: many are experienced-only.)
  await page.click('[data-view="feed"]');
  await page.click('#open-onboarding');
  await answer(page, { ...IT_NEW_SEOUL, region: 'all' });
  const anyRegion = await jobkoreaRows(page);
  assertRuleIt(anyRegion);
  const open = snapshot.jobs.filter(job => job.id.startsWith('jobkorea:') && job.families?.includes('it') &&
    !job.classification?.nonHiring && /경력무관|신입/u.test(job.raw?.experience ?? ''));
  if (open.length) {
    assert.ok(anyRegion.length >= 1, 'JobKorea IT jobs missing from the personal tab');
    await page.click(`[data-detail="${anyRegion[0]}"]`);
    await page.waitForSelector('#job-dialog[open]');
    assert.ok((await page.textContent('#dialog-content')).includes('잡코리아'));
    await page.click('#close-dialog');
  } else assert.equal(anyRegion.length, 0);
  log.jobkoreaMatch = { profile: 'IT·개발/신입/전국', jobkoreaInMatch: anyRegion.length, openItJobs: open.length,
    roles: anyRegion.map(id => byId.get(id).role) };
  await shot(page, '8-match-jobkorea');

  // 9. 근무 형태(재택) 필터: 전체 탭·맞춤 탭 개수가 같은 규칙을 Node에서 적용한 값과 같고, 새로고침·모바일에서도 유지된다.
  await page.click('[data-view="feed"]');
  await page.selectOption('#filter-family', 'all');
  await page.selectOption('#filter-region', 'all');
  await page.click('[data-tab="all"]');
  const catalogCount = remote => normalized.filter(job => matchesCatalogFilters(job, { ...defaults, family: 'all', region: 'all', remote })).length;
  const remoteCounts = {};
  for (const remote of ['any', 'possible', 'full']) {
    await page.selectOption('#filter-remote', remote);
    remoteCounts[remote] = await rows(page);
    assert.equal(remoteCounts[remote], catalogCount(remote), `catalog rows for ${remote}`);
  }
  assert.equal(remoteCounts.any, snapshot.jobs.length);
  const reviewFor = remote => normalized.filter(job => matchJob(job, { ...defaults, family: 'all', region: 'all', career: 'any', remote }).status === 'review').length;
  await page.selectOption('#filter-career', 'any');
  await page.selectOption('#filter-remote', 'possible');
  assert.equal(Number(await page.textContent('#tab-review')), reviewFor('possible'));
  await page.reload();
  await page.waitForSelector('#job-list tr');
  assert.equal(await page.inputValue('#filter-remote'), 'possible');
  await page.click('[data-view="alerts"]');
  assert.deepEqual(await page.locator('#alert-remote option').allTextContents(), ['근무 형태 전체', '재택 가능', '전면 재택']);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.click('[data-view="feed"]');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'horizontal scroll at 375px');
  await shot(page, '9-remote-375');
  log.remote = { catalog: remoteCounts, reviewWhenPossible: reviewFor('possible'),
    parsed: normalized.reduce((n, job) => ({ ...n, [job.location.remote]: (n[job.location.remote] ?? 0) + 1 }), {}), persistedAfterReload: true, noHScrollAt375: true };

  // 10. RSS 피드: 알림 설정 화면에 내 직무·경력의 피드 주소가 보이고, 그 주소가 서버에서 200으로 열리며 항목이 있다.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.click('[data-view="feed"]');
  await page.click('#open-onboarding');
  await answer(page, IT_NEW_SEOUL);
  await page.click('[data-view="alerts"]');
  await page.waitForSelector('#rss-list input');
  const rssUrl = await page.locator('#rss-list input').first().inputValue();
  assert.equal(await page.locator('#rss-list input').count(), 1);
  assert.equal(rssUrl, `${combined.url}feeds/it-new.xml`);
  const rssResponse = await page.request.get(rssUrl);
  assert.equal(rssResponse.status(), 200);
  assert.match(rssResponse.headers()['content-type'], /xml/);
  const rssBody = await rssResponse.text();
  const rssItems = (rssBody.match(/<item>/g) ?? []).length;
  const { buildFeeds } = await import('../../apps/web/lib/feed.js');
  const expectedItems = (buildFeeds(snapshot).get('/feeds/it-new.xml').match(/<item>/g) ?? []).length;
  assert.equal(rssItems, expectedItems);
  assert.ok(rssItems > 0, 'it-new feed has no items');
  assert.equal((await rssResponse.headers())['x-content-type-options'], 'nosniff');
  log.rssFeed = { url: rssUrl, status: rssResponse.status(), items: rssItems };

  // 11. 공고 피드백: 상세에서 👎 → 목록에서 숨김 → 토글로 다시 보임, ✎로 직무 변경 표시, 훑어보기 카드 진행, 보내기 버튼이 만든 이슈 주소의 JSON 검증.
  {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const fresh = snapshot.jobs.slice(0, 4).map(job => job.id);
    const marked = { ...snapshot, jobs: snapshot.jobs.map(job => ({ ...job, firstSeenAt: fresh.includes(job.id) ? hourAgo : '2026-11-01T00:00:00.000Z' })) };
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'feedback-')), 'snapshot.json');
    await writeFile(file, JSON.stringify(marked));
    const served = await serve(file);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: served.url.replace(/\/$/, '') });
    await ctx.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [storageKey, JSON.stringify({ version: 1, profile: { skipped: true }, filters: { family: 'all', role: 'all', career: 'any', region: 'all', includeUnspecified: true, keyword: '' } })]);
    await ctx.route('https://github.com/**', route => route.fulfill({ contentType: 'text/html', body: 'ok' }));
    const fb = await ctx.newPage();
    const fbErrors = [];
    fb.on('pageerror', error => fbErrors.push(error.message));
    try {
      await fb.goto(served.url);
      await fb.waitForSelector('#job-list tr');
      await fb.waitForFunction(() => document.querySelector('#filter-family')?.value === 'all');
      const total = await rows(fb);
      assert.equal(total, snapshot.jobs.length);
      const [dislike, moved, , other] = await fb.locator('#job-list .job-title').evaluateAll(list => list.map(el => el.dataset.detail));
      const open = id => fb.click(`[data-detail="${id}"]`).then(() => fb.waitForSelector('#job-dialog[open]'));
      const bar = fb.locator('#job-dialog .feedback-bar');
      // 상세에서 👎: 목록에서 숨고, "관심 없음 숨김" 토글로 다시 보인다. 새로고침해도 유지된다.
      await open(dislike);
      assert.equal(await bar.count(), 1);
      await bar.locator('[data-fb][data-value="down"]').click();
      assert.equal(await bar.locator('[data-fb][data-value="down"]').getAttribute('aria-pressed'), 'true');
      await fb.click('#close-dialog');
      assert.equal(await rows(fb), total - 1);
      assert.equal(await fb.locator(`[data-detail="${dislike}"]`).count(), 0);
      assert.match(await fb.textContent('#show-disliked-label'), /\(1\)/);
      await fb.reload();
      await fb.waitForSelector('#job-list tr');
      assert.equal(await rows(fb), total - 1);
      await fb.uncheck('#show-disliked');
      assert.equal(await rows(fb), total);
      assert.ok(await fb.locator(`[data-detail="${dislike}"]`).locator('xpath=../..').locator('.fb-mark', { hasText: '👎' }).count());
      await fb.check('#show-disliked');
      assert.equal(await rows(fb), total - 1);
      // ✎: 직무를 고르면 상세와 목록에 "내가 수정"이 보인다.
      const before = (await fb.locator(`[data-detail="${moved}"]`).locator('xpath=../..').locator('.sub').textContent());
      await open(moved);
      await fb.selectOption('#job-dialog [data-fb-pick="family"]', 'etc');
      assert.match(await fb.textContent('#dialog-content .facts'), /기타 \(내가 수정\)/);
      await fb.click('#close-dialog');
      const after = await fb.locator(`[data-detail="${moved}"]`).locator('xpath=../..').locator('.sub').textContent();
      assert.match(after, /기타 \(내가 수정\)/);
      assert.notEqual(before, after);
      // 훑어보기: 투표하지 않은 새 공고가 카드 한 장씩. 👍(↑)·👎(↓)로 넘기고 진행 표시가 늘어난다.
      const queue = fresh.filter(id => id !== dislike);
      assert.match(await fb.textContent('#scan-label'), new RegExp(`최근 24시간 공고 ${queue.length}건 훑어보기`));
      await fb.click('#scan-open');
      await fb.waitForSelector('#scan-dialog[open] .scan-card');
      assert.equal((await fb.textContent('.scan-progress')).trim(), `1/${queue.length}`);
      for (const label of ['직무', '마감', '근무지']) assert.ok((await fb.textContent('.scan-facts')).includes(label));
      assert.match(await fb.textContent('.scan-keys'), /←/);
      const firstCard = await fb.textContent('.scan-card h2');
      await fb.keyboard.press('ArrowUp');
      assert.equal((await fb.textContent('.scan-progress')).trim(), `2/${queue.length}`);
      assert.notEqual(await fb.textContent('.scan-card h2'), firstCard);
      await fb.click('.scan-card [data-fb][data-value="down"]');
      assert.equal((await fb.textContent('.scan-progress')).trim(), `3/${queue.length}`);
      await fb.keyboard.press('ArrowLeft');
      assert.equal((await fb.textContent('.scan-progress')).trim(), `2/${queue.length}`);
      await fb.setViewportSize({ width: 375, height: 800 });
      assert.ok(await fb.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'horizontal scroll with scan card at 375px');
      assert.ok(await fb.locator('#scan-dialog').evaluate(el => el.getBoundingClientRect().right <= window.innerWidth));
      await shot(fb, '11-scan-375');
      await fb.setViewportSize({ width: 1280, height: 900 });
      await fb.keyboard.press('Escape');
      assert.equal(await fb.locator('#scan-dialog').evaluate(el => el.open), false);
      const saved = await fb.evaluate(key => JSON.parse(localStorage.getItem(key)).feedback, storageKey);
      assert.equal(saved[queue[0]]?.vote, 'up');
      assert.equal(saved[queue[1]]?.vote, 'down');
      assert.equal(saved[moved].family, 'etc');
      assert.ok(await fb.locator(`[data-detail="${queue[0]}"]`).locator('xpath=../..').locator('.fb-mark', { hasText: '👍' }).count());
      // 보내기: 아직 안 보낸 피드백이 JSON 코드 블록 하나로 이슈 주소의 body에 담기고, 형식 검증을 통과한다.
      const expectedCount = Object.keys(saved).length;
      assert.match(await fb.textContent('#fb-send'), new RegExp(`\\(${expectedCount}건\\)`));
      assert.match(await fb.textContent('#fb-note'), /GitHub 로그인/);
      const [popup] = await Promise.all([ctx.waitForEvent('page'), fb.click('#fb-send')]);
      const issue = new URL(popup.url());
      assert.equal(`${issue.origin}${issue.pathname}`, 'https://github.com/coddddin/job-alert-hub/issues/new');
      assert.equal(issue.searchParams.get('labels'), 'feedback');
      assert.ok(popup.url().length <= MAX_URL);
      const body = issue.searchParams.get('body');
      assert.equal((body.match(/```/g) ?? []).length, 2);
      const exported = extractExport(body);
      const checked = validateExport(exported);
      assert.equal(checked.ok, true, JSON.stringify(checked));
      assert.deepEqual(checked.items.map(item => item.id).sort(), Object.keys(saved).sort());
      assert.ok(exported.items.every(item => Object.keys(item).sort().join() === 'at,family,id,issue,vote'));
      const leaked = snapshot.jobs.filter(job => fresh.includes(job.id)).some(job => body.includes(job.title) || body.includes(job.company));
      assert.equal(leaked, false);
      await popup.close();
      assert.equal(await fb.locator('#fb-send').isHidden(), true); // 보낸 뒤에는 새 피드백이 있을 때만 다시 나온다
      await open(other);
      await fb.locator('#job-dialog [data-fb][data-value="up"]').click();
      await fb.click('#close-dialog');
      assert.match(await fb.textContent('#fb-send'), /\(1건\)/);
      // 너무 긴 내용: 본문 없는 빈 이슈 창을 열고 JSON은 클립보드에 복사한다.
      const bulk = Object.fromEntries(snapshot.jobs.slice(0, 220).map((job, i) => [job.id, { vote: 'up', at: new Date(Date.now() + i * 1000).toISOString() }]));
      await fb.evaluate(([key, value]) => { const v = JSON.parse(localStorage.getItem(key)); v.feedback = value; localStorage.setItem(key, JSON.stringify(v)); }, [storageKey, bulk]);
      await fb.reload();
      await fb.waitForSelector('#job-list tr');
      const [longPopup] = await Promise.all([ctx.waitForEvent('page'), fb.click('#fb-send')]);
      const longUrl = new URL(longPopup.url());
      assert.equal(longUrl.searchParams.get('body'), null);
      assert.equal(longUrl.searchParams.get('labels'), 'feedback');
      const copied = validateExport(JSON.parse(await fb.evaluate(() => navigator.clipboard.readText())));
      assert.equal(copied.ok, true);
      assert.ok(copied.items.length >= 200);
      assert.match(await fb.textContent('#toast'), /붙여 넣어/);
      await longPopup.close();
      assert.deepEqual(fbErrors, []);
      log.feedback = { dislike: 'hidden from list, back with toggle, kept after reload', familyEdit: '기타 (내가 수정) in detail and row', scan: { cards: queue.length, progress: 'up→2, down→3, left→2', mobile: 'no horizontal scroll at 375px', saved: 'up and down stored' },
        send: { items: checked.items.length, urlLength: popup.url().length, bodyOnlyJson: true, noJobText: true, hiddenAfterSend: true }, tooLong: { items: copied.items.length, bodyOmitted: true, clipboard: 'valid export json' } };
    } finally { await ctx.close(); served.server.close(); }
  }

  // 왼쪽 내 대시보드(1800px 이상): 숫자가 저장 상태와 맞고, 마감 임박 항목을 누르면 미리보기가 바뀐다. 1680px에서는 숨는다.
  {
    const DAY = 86_400_000;
    const days = job => Math.round((Date.parse(job.deadline) - Date.parse(snapshot.today)) / DAY);
    const open = normalized.filter(job => job.deadline && !job.closed);
    const soonJobs = open.filter(job => days(job) >= 0 && days(job) <= 3).slice(0, 7);
    const farJob = open.find(job => days(job) > 3);
    assert.ok(soonJobs.length >= 2 && farJob, 'snapshot needs soon and far deadlines');
    const bookmarks = [...soonJobs.map(job => job.id), farJob.id];
    const statuses = ['지원 예정', '지원 완료', '합격', '불합격', '검토 중'];
    const applications = Object.fromEntries(normalized.slice(0, 7).map((job, i) => [job.id, statuses[i % statuses.length]]));
    const expectedApps = Object.fromEntries(statuses.slice(0, 4).map(status => [status, Object.values(applications).filter(value => value === status).length]));
    const lastVisit = '2026-11-10T00:00:00.000Z';
    const expectedNew = normalized.filter(job => Date.parse(job.firstSeenAt ?? '') > Date.parse(lastVisit)).length;
    const dueExpected = soonJobs.length;
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    try {
      const seed = { version: 1, profile: { families: [FAMILIES[0].id], career: 'new', region: 'all' }, bookmarks, applications, lastVisit, recent: [] };
      await ctx.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [storageKey, JSON.stringify(seed)]);
      const p = await ctx.newPage();
      const dashErrors = [];
      p.on('pageerror', error => dashErrors.push(error.message));
      await p.goto(combined.url);
      await p.waitForSelector('#job-list tr');
      assert.equal(await p.locator('#dashboard').isVisible(), true);
      assert.equal(await p.locator('#preview-pane').isVisible(), true);
      assert.equal(Number((await p.textContent('#dash-new-count')).replace(/\D/g, '')), expectedNew);
      const dueItems = p.locator('#dash-due-list [data-dash-job]');
      assert.equal(await dueItems.count(), Math.min(5, dueExpected));
      assert.match(await p.textContent('#dash-due'), new RegExp(`\\(${dueExpected}\\)`));
      const dueIds = await dueItems.evaluateAll(list => list.map(el => el.dataset.dashJob));
      assert.ok(dueIds.every(id => bookmarks.includes(id) && id !== farJob.id));
      const dueLabels = await p.locator('#dash-due-list .dd').allTextContents();
      assert.ok(dueLabels.every(label => /^D-(day|[0-3])$/.test(label)), dueLabels.join());
      const apps = await p.locator('#dash-apps-list div').evaluateAll(list => Object.fromEntries(list.map(el => [el.querySelector('dt').textContent, Number(el.querySelector('dd').textContent)])));
      assert.deepEqual(apps, expectedApps);
      const chips = await p.locator('.dash-chips li').allTextContents();
      assert.deepEqual(chips.slice(0, 3), [FAMILIES[0].label, '신입', '지역 전체']);
      // 근무지 칸은 두 줄로 꺾이지 않는다.
      const heights = await p.locator('#job-list td.cell-loc .parsed').evaluateAll(list => list.map(el => ({ height: el.getBoundingClientRect().height, cut: el.scrollWidth > el.clientWidth, many: /\(\d+곳\)/.test(el.textContent) && el.textContent.split('·').length > 3 })));
      // 줄이 꺾이지 않고, 잘리는 건 지역이 많은 공고뿐이다(전체는 마우스를 올리면 보이고 미리보기에도 있다).
      assert.ok(heights.length > 0 && heights.every(({ height, cut, many }) => height < 30 && (!cut || many)), `location wrapped or cut: ${JSON.stringify(heights.filter(({ height, cut, many }) => height >= 30 || (cut && !many)).slice(0, 3))}`);
      // 마감 임박 항목을 누르면 미리보기가 그 공고로 바뀌고 최근 본 공고에 쌓인다.
      const target = soonJobs.find(job => job.id === dueIds[dueIds.length - 1]);
      await dueItems.last().click();
      assert.equal(await p.locator('#pane-content h2').textContent(), target.title);
      assert.equal(await p.locator('#pane-content .facts').getAttribute('data-job'), target.id);
      assert.equal(await p.locator('#dash-recent-list [data-dash-job]').first().getAttribute('data-dash-job'), target.id);
      const stored = await p.evaluate(key => JSON.parse(localStorage.getItem(key)).recent, storageKey);
      assert.deepEqual(stored, [target.id]);
      await dueItems.first().click();
      assert.notEqual(await p.locator('#pane-content h2').textContent(), target.title);
      assert.equal(await p.locator('#dash-recent-list [data-dash-job]').count(), 2);
      await p.click('#dash-profile-edit');
      assert.equal(await p.locator('#onboarding').evaluate(dialog => dialog.open), true);
      await p.keyboard.press('Escape');
      await shot(p, '2d-dashboard-1920');
      await p.setViewportSize({ width: 1680, height: 1000 });
      assert.equal(await p.locator('#dashboard').isHidden(), true);
      assert.equal(await p.locator('#preview-pane').isVisible(), true);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await shot(p, '2d-dashboard-1680');
      assert.deepEqual(dashErrors, []);
      log.dashboard = { wide1920: 'dashboard visible', newCount: expectedNew, dueSoon: dueExpected, applications: apps, dueClick: 'preview follows, recent list updated', locationOneLine: true, narrow1680: 'dashboard hidden, preview kept' };
    } finally { await ctx.close(); }
  }

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, ...log }, null, 2));
} finally {
  await browser.close();
  combined.server.close();
  alioOnly.server.close();
}
