/**
 * 스크랩한 공고의 마감일을 캘린더 앱이 대신 알려 주도록 iCalendar(RFC 5545) 파일로 만든다.
 * 서버 없이 브라우저에서 만들고, 마감 알림은 받는 사람의 캘린더 앱이 울린다.
 */
const DAY = 86_400_000;
export const SOON_DAYS = 3;
/** 종일 일정은 마감일 00:00이 기준이다. 3일 전·1일 전 09:00은 각각 2일 15시간 전, 15시간 전이다. */
const ALARMS = Object.freeze([
  { trigger: '-P2DT15H', text: '마감 3일 전' },
  { trigger: '-PT15H', text: '마감 1일 전' },
]);

const toTime = iso => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const compactDate = time => new Date(time).toISOString().slice(0, 10).replaceAll('-', '');

/** TEXT 값 이스케이프: 역슬래시·세미콜론·쉼표·줄바꿈. 그 밖의 제어 문자는 버린다. */
export function escapeText(value) {
  return String(value ?? '')
    .replace(/\r\n|\r|\n/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/[\\;,]/g, char => `\\${char}`)
    .replaceAll('\n', '\\n');
}

/** 75옥텟(UTF-8)마다 줄을 접는다. 이어지는 줄은 공백 하나로 시작하며, 문자(한글 등)를 중간에서 자르지 않는다. */
export function foldLine(line) {
  const encoder = new TextEncoder();
  const lines = [];
  let current = '';
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > 75) { lines.push(current); current = ' '; size = 1; }
    current += char; size += bytes;
  }
  lines.push(current);
  return lines.join('\r\n');
}

/** 마감일이 있고 아직 닫히지 않은 공고인지. 마감 전(오늘 포함)만 알림 대상이다. */
export const hasOpenDeadline = job => Boolean(job.deadline) && !job.closed;

/** 스크랩 중 마감까지 `days`일 이내(오늘 포함, 마감 전)인 공고. */
export function dueSoon(jobs, bookmarks, today, days = SOON_DAYS) {
  return jobs.filter(job => bookmarks.includes(job.id) && hasOpenDeadline(job)
    && (left => left >= 0 && left <= days)(Math.round((toTime(job.deadline) - toTime(today)) / DAY)));
}

function event(job, stamp) {
  const url = job.applyUrl ?? job.url ?? '';
  const lines = [
    'BEGIN:VEVENT',
    `UID:${job.id}@job-alert-hub`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compactDate(toTime(job.deadline))}`,
    `DTEND;VALUE=DATE:${compactDate(toTime(job.deadline) + DAY)}`,
    `SUMMARY:${escapeText(`[마감] ${job.company} · ${job.title}`)}`,
    ...(url ? [`URL:${url.replace(/[\u0000-\u001f\u007f\s]/g, '')}`] : []),
    `DESCRIPTION:${escapeText([`출처: ${job.source ?? ''}`, `근무지: ${job.raw?.location ?? ''}`, `경력: ${job.raw?.experience ?? ''}`].join('\n'))}`,
    'TRANSP:TRANSPARENT',
  ];
  for (const alarm of ALARMS) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${alarm.trigger}`, `DESCRIPTION:${escapeText(`${alarm.text}: ${job.company} · ${job.title}`)}`, 'END:VALARM');
  lines.push('END:VEVENT');
  return lines;
}

/**
 * 스크랩한 공고 → .ics 문자열. 마감일 없는 공고(상시 등)와 이미 마감된 공고는 뺀다.
 *
 * @param {Array<object>} jobs 스크랩한 공고(normalizeJob 결과)
 * @param {{ now?: Date }} [options] DTSTAMP 기준 시각
 * @returns {{ ics: string, included: number, noDeadline: number, closed: number }}
 */
export function scrapCalendar(jobs, { now = new Date() } = {}) {
  const stamp = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const open = jobs.filter(hasOpenDeadline).sort((a, b) => a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id));
  const noDeadline = jobs.filter(job => !job.deadline).length;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Job Alert Hub//Scrap Deadlines//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Job Alert Hub 스크랩 마감', ...open.flatMap(job => event(job, stamp)), 'END:VCALENDAR'];
  return { ics: `${lines.map(foldLine).join('\r\n')}\r\n`, included: open.length, noDeadline, closed: jobs.length - open.length - noDeadline };
}
