import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, sanitizeDay, sanitizeState } from '../lib/state.js';
import { dueSoon, escapeText, foldLine, hasOpenDeadline, scrapCalendar } from '../lib/scrap-calendar.js';

const now = new Date('2026-12-01T03:04:05Z');
const job = (id, deadline, extra = {}) => ({
  id, company: '회사', title: '공고', source: '잡알리오', url: 'https://example.com/a', raw: { location: '서울', experience: '신입' },
  deadline, closed: false, ...extra,
});
const unfold = ics => ics.replaceAll('\r\n ', '');

test('이스케이프: 쉼표·세미콜론·역슬래시·줄바꿈, 제어 문자 제거', () => {
  assert.equal(escapeText('a,b;c\\d\ne\r\nf\rg\u0001h\u007f'), 'a\\,b\\;c\\\\d\\ne\\nf\\ngh');
  assert.equal(escapeText(undefined), '');
});

test('줄 접기: 75옥텟 이하, 한글을 중간에서 자르지 않고 펼치면 원문과 같다', () => {
  const long = `SUMMARY:${'가나다라마바사'.repeat(20)}`;
  const lines = foldLine(long).split('\r\n');
  assert.ok(lines.length > 2);
  for (const line of lines) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.ok(lines.slice(1).every(line => line.startsWith(' ')));
  assert.equal(lines.join('\r\n').replaceAll('\r\n ', ''), long);
  assert.equal(foldLine('짧은 줄'), '짧은 줄');
});

test('종일 일정과 알림 두 개: 3일 전·1일 전 09:00', () => {
  const { ics, included } = scrapCalendar([job('alio:1', '2026-12-11')], { now });
  assert.equal(included, 1);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'CRLF만 쓴다');
  const text = unfold(ics);
  assert.ok(text.includes('DTSTART;VALUE=DATE:20261211\r\n'));
  assert.ok(text.includes('DTEND;VALUE=DATE:20261212\r\n'));
  assert.ok(text.includes('DTSTAMP:20261201T030405Z\r\n'));
  assert.ok(text.includes('SUMMARY:[마감] 회사 · 공고\r\n'));
  assert.ok(text.includes('URL:https://example.com/a\r\n'));
  assert.ok(text.includes('DESCRIPTION:출처: 잡알리오\\n근무지: 서울\\n경력: 신입\r\n'));
  // 마감일 00:00 기준: 3일 전 09:00 = -2일 15시간, 1일 전 09:00 = -15시간
  assert.deepEqual([...text.matchAll(/TRIGGER:(.+)\r\n/g)].map(m => m[1]), ['-P2DT15H', '-PT15H']);
  assert.equal(text.match(/BEGIN:VALARM/g).length, 2);
});

test('달·해가 바뀌는 마감일의 DTEND', () => {
  assert.ok(scrapCalendar([job('alio:1', '2026-12-31')], { now }).ics.includes('DTEND;VALUE=DATE:20270101'));
});

test('상시(마감일 없음)와 마감 지난 공고는 빼고 건수를 돌려준다', () => {
  const result = scrapCalendar([job('a:1', null), job('a:2', null), job('a:3', '2026-11-20', { closed: true }), job('a:4', '2026-12-05')], { now });
  assert.deepEqual([result.included, result.noDeadline, result.closed], [1, 2, 1]);
  assert.equal(result.ics.match(/BEGIN:VEVENT/g).length, 1);
  assert.equal(scrapCalendar([], { now }).included, 0);
  assert.equal(hasOpenDeadline(job('a:5', '2026-12-05', { closed: true })), false);
});

test('UID는 공고 id로 고정이고, 다시 만들어도 같고 마감일 순으로 정렬한다', () => {
  const jobs = [job('b:2', '2026-12-09'), job('a:1', '2026-12-05'), job('a:0', '2026-12-05')];
  const first = scrapCalendar(jobs, { now }).ics;
  const second = scrapCalendar(jobs, { now: new Date('2027-01-01T00:00:00Z') }).ics;
  const uids = ics => [...ics.matchAll(/UID:(.+)\r\n/g)].map(m => m[1]);
  assert.deepEqual(uids(first), ['a:0@job-alert-hub', 'a:1@job-alert-hub', 'b:2@job-alert-hub']);
  assert.deepEqual(uids(first), uids(second));
});

test('특수문자와 원문 링크: 이스케이프되고 링크가 없으면 URL 줄이 없다', () => {
  const tricky = job('a:9', '2026-12-05', { company: 'A,B;C', title: 'x\\y', url: undefined, applyUrl: 'https://e.com/a b\r\nX:1', source: undefined, raw: {} });
  const text = unfold(scrapCalendar([tricky], { now }).ics);
  assert.ok(text.includes('SUMMARY:[마감] A\\,B\\;C · x\\\\y\r\n'));
  assert.ok(text.includes('URL:https://e.com/abX:1\r\n'));
  assert.ok(text.includes('DESCRIPTION:출처: \\n근무지: \\n경력: \r\n'));
  assert.ok(!scrapCalendar([{ ...tricky, applyUrl: undefined }], { now }).ics.includes('URL:'));
});

test('마감 임박: 스크랩 중 오늘~3일 이내 마감 전 공고만', () => {
  const jobs = [job('a:1', '2026-12-01'), job('a:2', '2026-12-04'), job('a:3', '2026-12-05'), job('a:4', '2026-11-30'), job('a:5', '2026-12-02', { closed: true }), job('a:6', null), job('a:7', '2026-12-02')];
  const ids = dueSoon(jobs, ['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'a:6'], '2026-12-01').map(item => item.id);
  assert.deepEqual(ids, ['a:1', 'a:2']);
  assert.equal(dueSoon(jobs, ['a:3'], '2026-12-01', 5).length, 1);
});

test('안내를 닫은 날 저장값은 실제 날짜만 받는다', () => {
  assert.equal(sanitizeDay('2026-12-01'), '2026-12-01');
  for (const bad of ['2026-02-30', '2026-13-01', '12/01', 20261201, null, undefined, '2026-12-01<script>']) assert.equal(sanitizeDay(bad), null);
  assert.equal(sanitizeState({ version: 1, soonDismissed: '2026-12-01' }).soonDismissed, '2026-12-01');
  assert.equal(sanitizeState({ version: 1, soonDismissed: 'x' }).soonDismissed, null);
  assert.equal(initialState().soonDismissed, null);
});
