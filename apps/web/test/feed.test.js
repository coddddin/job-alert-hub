import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from 'linkedom';
import { buildFeeds, escapeXml, FEED_LIMIT, FEED_PATHS, FEEDS, feedJobs, feedPath, renderFeed, SITE_URL } from '../lib/feed.js';
import { defaults } from '../lib/matching.js';
import { normalizeJob } from '../lib/normalize-job.js';

const now = new Date('2026-12-01T00:00:00Z');
const ago = hours => new Date(now.getTime() - hours * 3600_000).toISOString();
const job = (id, extra = {}) => ({
  id, source: '사람인', company: '가나다 <주식회사> & Co', title: `공고 ${id}`, url: `https://example.com/${id}`,
  raw: { experience: '신입', location: '서울 강남구', deadline: '20261231' },
  kind: 'development', families: ['it'], classification: { method: 'rule' }, tags: [], firstSeenAt: ago(1), ...extra,
});
const snapshot = jobs => ({ version: 1, collectedAt: now.toISOString(), today: '2026-12-01', jobs });
const feed = (jobs, family = 'it', career = 'new') => buildFeeds(snapshot(jobs)).get(feedPath(family, career));
const parse = xml => new DOMParser().parseFromString(xml, 'text/xml');
const guids = xml => [...parse(xml).querySelectorAll('item guid')].map(node => node.textContent);

test('직무군 16개 × 경력 2개 피드를 만든다', () => {
  assert.equal(FEEDS.length, 32);
  assert.equal(FEED_PATHS.size, 32);
  assert.equal(feedPath('it', 'new'), '/feeds/it-new.xml');
  assert.deepEqual([...buildFeeds(null).keys()], FEEDS.map(item => item.path));
});

test('생성한 피드는 XML 파서로 읽히고 RSS 2.0 항목 형식을 따른다', () => {
  const doc = parse(feed([job('saramin:1', { title: '[속보] "React" <b>개발자</b> & 신입' })]));
  assert.equal(doc.querySelector('parsererror'), null);
  assert.equal(doc.documentElement.getAttribute('version'), '2.0');
  assert.equal(doc.querySelector('channel > title').textContent, 'Job Alert Hub · IT·개발 신입 새 공고');
  assert.equal(doc.querySelector('channel > link').textContent, SITE_URL);
  assert.equal(doc.querySelector('channel > lastBuildDate').textContent, 'Tue, 01 Dec 2026 00:00:00 GMT');
  const item = doc.querySelector('item');
  assert.equal(item.querySelector('title').textContent, '[사람인] [속보] "React" <b>개발자</b> & 신입');
  assert.equal(item.querySelector('link').textContent, 'https://example.com/saramin:1');
  assert.equal(item.querySelector('guid').textContent, 'saramin:1');
  assert.equal(item.querySelector('guid').getAttribute('isPermaLink'), 'false');
  assert.equal(item.querySelector('pubDate').textContent, 'Mon, 30 Nov 2026 23:00:00 GMT');
  assert.equal(item.querySelector('description').textContent, '가나다 <주식회사> & Co · 경력 신입 · 근무지 서울 강남구 · 마감 2026-12-31 · 직무 IT·개발');
});

test('XML 특수문자와 쓸 수 없는 제어 문자를 처리한다', () => {
  assert.equal(escapeXml(`a&b<c>"d"'e'\u0000\u0008\u001Ff￾`), 'a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;f');
  assert.equal(escapeXml(undefined), '');
  const xml = feed([job('saramin:2', { title: 'x\u0000y]]>z', url: 'https://example.com/?a=1&b=2' })]);
  assert.equal(parse(xml).querySelector('parsererror'), null);
  assert.equal(parse(xml).querySelector('item link').textContent, 'https://example.com/?a=1&b=2');
});

test('최근 7일 안에 처음 본 공고만, 최신순으로 넣는다', () => {
  const xml = feed([
    job('a', { firstSeenAt: ago(24) }), job('b', { firstSeenAt: ago(1) }), job('c', { firstSeenAt: ago(24 * 7 + 1) }),
    job('d', { firstSeenAt: ago(24 * 6) }), job('e', { firstSeenAt: undefined }), job('f', { firstSeenAt: 'bad' }),
    job('g', { firstSeenAt: ago(-5) }), job('h', { firstSeenAt: ago(24) }),
  ]);
  assert.deepEqual(guids(xml), ['b', 'a', 'h', 'd']);
});

test('최대 100개까지만 넣는다', () => {
  const jobs = Array.from({ length: FEED_LIMIT + 20 }, (_, i) => job(`j${String(i).padStart(3, '0')}`, { firstSeenAt: ago(1 + i / 100) }));
  const ids = guids(feed(jobs));
  assert.equal(ids.length, FEED_LIMIT);
  assert.equal(ids[0], 'j000');
});

test('알림 대상 규칙: 신입 피드는 경력 필수를 빼고 전체 피드는 넣는다. 마감·교육·타 직무도 뺀다', () => {
  const jobs = [
    job('new'), job('exp', { raw: { experience: '경력 3년 이상', location: '서울', deadline: '20261231' } }),
    job('free', { raw: { experience: '경력무관', location: '부산', deadline: '' } }),
    job('closed', { raw: { experience: '신입', location: '서울', deadline: '20251201' } }),
    job('train', { kind: 'training' }), job('other', { families: ['design'] }),
  ];
  assert.deepEqual(guids(feed(jobs, 'it', 'new')).sort(), ['free', 'new']);
  assert.deepEqual(guids(feed(jobs, 'it', 'any')).sort(), ['exp', 'free', 'new']);
  assert.deepEqual(guids(feed(jobs, 'design', 'new')), ['other']);
  const free = parse(feed(jobs, 'it', 'new')).querySelectorAll('item');
  assert.match([...free].find(node => node.querySelector('guid').textContent === 'free').querySelector('description').textContent, /마감 상시·확인 필요/);
});

test('모델 추정만으로는 넣지 않고, 후보는 "확인 필요"로 넣는다', () => {
  const estimated = job('model', { classification: { method: 'model' } });
  const candidate = job('cand', { families: [], classification: { method: 'none', candidates: ['it'] } });
  const unknown = job('unk', { families: [], classification: { method: 'none' } });
  const xml = feed([estimated, candidate, unknown]);
  assert.deepEqual(guids(xml), ['cand']);
  assert.match(parse(xml).querySelector('item description').textContent, /직무 IT·개발 \(확인 필요\)$/);
});

test('링크는 원문 url, 없거나 http(s)가 아니면 사이트 주소. 출처 꼬리표는 없으면 출처 이름', () => {
  const xml = feed([
    job('alio:1', { source: '잡알리오', url: null }), job('wanted:2', { url: 'javascript:alert(1)' }),
    job('etc:3', { source: '새출처' }), job('jobkorea:4', { source: undefined }), job('zzz:5', { source: undefined }),
  ]);
  const links = Object.fromEntries([...parse(xml).querySelectorAll('item')].map(node => [node.querySelector('guid').textContent, node]));
  assert.equal(links['alio:1'].querySelector('link').textContent, SITE_URL);
  assert.equal(links['wanted:2'].querySelector('link').textContent, SITE_URL);
  assert.match(links['alio:1'].querySelector('title').textContent, /^\[공공기관\] /);
  assert.match(links['wanted:2'].querySelector('title').textContent, /^\[원티드\] /);
  assert.match(links['etc:3'].querySelector('title').textContent, /^\[새출처\] /);
  assert.match(links['jobkorea:4'].querySelector('title').textContent, /^\[잡코리아\] /);
  assert.equal(links['zzz:5'].querySelector('title').textContent, '공고 zzz:5');
});

test('사이트 주소는 바꿀 수 있고 끝 슬래시가 없어도 된다. 스냅샷이 없으면 빈 피드', () => {
  const xml = buildFeeds(snapshot([job('a')]), { siteUrl: 'https://example.org/jobs' }).get('/feeds/it-new.xml');
  assert.equal(parse(xml).querySelector('channel > link').textContent, 'https://example.org/jobs/');
  assert.ok(xml.includes('<atom:link href="https://example.org/jobs/feeds/it-new.xml" rel="self" type="application/rss+xml"/>'));
  const empty = buildFeeds(null, { now }).get('/feeds/it-new.xml');
  assert.equal(parse(empty).querySelector('parsererror'), null);
  assert.equal(parse(empty).querySelectorAll('item').length, 0);
  assert.equal(parse(empty).querySelector('lastBuildDate').textContent, now.toUTCString());
});

test('feedJobs와 renderFeed는 정규화된 공고를 직접 받는다', () => {
  const jobs = [normalizeJob({ ...job('a'), skills: [] }, '2026-12-01')];
  assert.equal(feedJobs(jobs, { family: 'it', career: 'new', now }).length, 1);
  assert.equal(parse(renderFeed(jobs, { family: 'it', career: 'new', now })).querySelectorAll('item').length, 1);
  assert.equal(defaults.family, 'it');
});
