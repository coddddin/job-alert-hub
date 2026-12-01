// 이슈는 누구나 쓸 수 있다. 소유자가 쓴 올바른 본문만 통과하고 나머지는 모두 버려지는지 확인한다(네트워크 없음).
import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregate, fetchFeedback, isOwnerIssue, LIMITS, parseFeedback, readAggregate, validateItem } from './feedback.mjs';

const now = new Date('2026-12-01T00:00:00Z');
const item = (over = {}) => ({ id: 'saramin:123', vote: 'up', family: 'it', issue: null, at: '2026-11-30T10:00:00Z', ...over });
const doc = (items = [item()], over = {}) => ({ version: 1, kind: 'job-alert-feedback', exportedAt: '2026-11-30T10:00:00Z', items, ...over });
const body = (data, prefix = '사용자 피드백\n\n') => `${prefix}\`\`\`json\n${typeof data === 'string' ? data : JSON.stringify(data)}\n\`\`\`\n`;
const issue = (over = {}) => ({ number: 1, user: { login: 'coddddin', type: 'User' }, author_association: 'OWNER', labels: [{ name: 'feedback' }], body: body(doc()), ...over });

test('parses one valid json block into validated items', () => {
  const result = parseFeedback(body(doc([item(), item({ id: 'alio:7', vote: null, family: null, issue: 'closed' })])), { now });
  assert.equal(result.rejected, 0);
  assert.deepEqual(result.items, [
    { id: 'saramin:123', vote: 'up', family: 'it', issue: null, at: '2026-11-30T10:00:00.000Z' },
    { id: 'alio:7', vote: null, family: null, issue: 'closed', at: '2026-11-30T10:00:00.000Z' },
  ]);
});

test('rejects the whole issue for malformed bodies', () => {
  const cases = {
    empty: '',
    nonString: null,
    huge: body(doc()) + 'x'.repeat(LIMITS.bodyBytes),
    noBlock: JSON.stringify(doc()),
    twoBlocks: body(doc()) + body(doc()),
    unclosed: '```json\n{}',
    notJson: '```js\n{}\n```',
    badJson: body('{"version":1,'),
    array: body([doc()]),
    extraTopKey: body({ ...doc(), extra: 1 }),
    missingKey: body({ version: 1, kind: 'job-alert-feedback', items: [] }),
    protoTop: body('{"version":1,"kind":"job-alert-feedback","exportedAt":"2026-11-30T10:00:00Z","items":[],"__proto__":{"polluted":true}}'),
    wrongVersion: body(doc(undefined, { version: 2 })),
    wrongKind: body(doc(undefined, { kind: 'other' })),
    badExportedAt: body(doc(undefined, { exportedAt: 'yesterday' })),
    itemsNotArray: body(doc(undefined, { items: {} })),
    tooManyItems: body(doc(Array.from({ length: LIMITS.items + 1 }, (_, i) => item({ id: `saramin:${i}` })))),
  };
  for (const [name, value] of Object.entries(cases)) assert.ok(parseFeedback(value, { now }).reason, name);
  assert.equal({}.polluted, undefined);
});

test('drops individual items that are not on the allow list', () => {
  const bad = [
    item({ id: 'saramin:abc' }), item({ id: 'wanted:1' }), item({ id: 'saramin:1; rm -rf /' }), item({ id: '../../etc:1' }), item({ id: 5 }),
    item({ family: 'hacker' }), item({ family: '__proto__' }), item({ vote: 'maybe' }), item({ issue: 'spam' }), item({ vote: 1 }),
    item({ at: 'not a date' }), item({ at: '2026-13-40T99:99:99Z' }), item({ at: '2030-01-01T00:00:00Z' }), item({ at: 1700000000 }),
    { ...item(), html: '<script>' }, { id: 'saramin:1' }, item({ vote: null, family: null, issue: null }), null, [], 'saramin:1',
  ];
  const proto = '{"id":"saramin:9","at":"2026-11-30T10:00:00Z","vote":"up","__proto__":{"polluted":true}}';
  const raw = `{"version":1,"kind":"job-alert-feedback","exportedAt":"2026-11-30T10:00:00Z","items":[${[...bad.map(v => JSON.stringify(v)), proto, JSON.stringify(item())].join(',')}]}`;
  const result = parseFeedback(body(raw), { now });
  assert.equal(result.rejected, bad.length + 1);
  assert.deepEqual(result.items.map(i => i.id), ['saramin:123']);
  assert.equal({}.polluted, undefined);
  assert.equal(validateItem(Object.create({ id: 'saramin:1' })), null);
  assert.ok(validateItem({ id: 'jobkorea:1', vote: 'down', at: '2026-11-30T10:00:00+09:00' }));
});

test('accepts only issues written by the repository owner', () => {
  assert.equal(isOwnerIssue(issue(), 'coddddin'), true);
  assert.equal(isOwnerIssue(issue({ labels: ['feedback'] }), 'CODDDDIN'), true);
  const rejects = [
    issue({ user: { login: 'attacker', type: 'User' } }),
    issue({ author_association: 'COLLABORATOR' }),
    issue({ author_association: 'NONE' }),
    issue({ user: { login: 'coddddin', type: 'Bot' } }),
    issue({ user: null }),
    issue({ labels: [{ name: 'bug' }] }),
    issue({ labels: null }),
    issue({ pull_request: {} }),
    null,
  ];
  for (const value of rejects) assert.equal(isOwnerIssue(value, 'coddddin'), false);
  assert.equal(isOwnerIssue(issue(), ''), false);
});

test('aggregate keeps the latest feedback per job', () => {
  const old = item({ vote: 'down', at: '2026-11-01T00:00:00Z' });
  const latest = item({ vote: 'up', at: '2026-11-02T00:00:00Z' });
  const same = item({ vote: 'down', at: '2026-11-02T00:00:00Z' });
  assert.deepEqual(aggregate([[latest], [old, same], [item({ id: 'alio:1' })]]).map(i => [i.id, i.vote]), [['alio:1', 'up'], ['saramin:123', 'up']]);
});

test('readAggregate re-validates the aggregate file', () => {
  const items = [item({ at: '2026-11-30T10:00:00.000Z' }), item({ id: 'bad' })];
  assert.deepEqual(readAggregate({ version: 1, kind: 'job-alert-feedback-aggregate', items }, { now }), [items[0]]);
  assert.deepEqual(readAggregate({ version: 2, items }), []);
  assert.deepEqual(readAggregate(null), []);
});

test('fetchFeedback pages through the REST API and filters authors', async () => {
  const calls = [];
  const pages = [
    [...Array.from({ length: 99 }, (_, i) => issue({ number: i + 10, user: { login: `user${i}`, type: 'User' }, author_association: 'NONE' })), issue()],
    [issue({ number: 2, body: body(doc()) + body(doc()) }), issue({ number: 3, pull_request: {} }),
      issue({ number: 4, body: body(doc([item({ vote: 'down', at: '2026-11-30T11:00:00Z' }), item({ id: 'x' })])) })],
  ];
  const fetchImpl = async (url, { headers }) => {
    calls.push({ url: String(url), auth: headers.authorization });
    return { ok: true, json: async () => pages[Number(url.searchParams.get('page')) - 1] };
  };
  const { counts, items } = await fetchFeedback({ repository: 'coddddin/job-alert-hub', owner: 'coddddin', token: 't', now, fetchImpl });
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /labels=feedback&state=all&since=2026-11-01T00%3A00%3A00\.000Z&per_page=100&page=1$/);
  assert.equal(calls[0].auth, 'Bearer t');
  assert.deepEqual(counts, { issues: 102, accepted: 2, ignored: 99, rejected: 1, rejectedItems: 1 });
  assert.deepEqual(items.map(i => i.vote), ['down']);
});

test('fetchFeedback fails loudly on API errors and bad input', async () => {
  const ok = { repository: 'coddddin/job-alert-hub', owner: 'coddddin' };
  await assert.rejects(fetchFeedback({ ...ok, repository: 'a/b/../c', fetchImpl: async () => ({}) }), /invalid repository/);
  await assert.rejects(fetchFeedback({ ...ok, fetchImpl: async () => ({ ok: false, status: 403 }) }), /403/);
  await assert.rejects(fetchFeedback({ ...ok, fetchImpl: async () => ({ ok: true, json: async () => ({ message: 'x' }) }) }), /unexpected/);
  const seen = [];
  await fetchFeedback({ ...ok, fetchImpl: async (url, { headers }) => { seen.push(headers.authorization); return { ok: true, json: async () => [] }; } });
  assert.deepEqual(seen, [undefined]);
});

test('CLI writes only the validated aggregate and logs counts, not issue text', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'feedback-cli-'));
  // fetch를 가짜로 바꿔 네트워크 없이 CLI를 돌린다.
  const issues = [issue({ body: body(doc([item({ at: new Date().toISOString() })])) }), issue({ user: { login: 'attacker', type: 'User' }, author_association: 'NONE', body: '$(curl evil) <script>' })];
  const stub = path.join(dir, 'stub.mjs');
  writeFileSync(stub, `globalThis.fetch = async () => ({ ok: true, json: async () => ${JSON.stringify(issues)} });`);
  const out = path.join(dir, 'feedback.json');
  const env = { ...process.env, GITHUB_REPOSITORY: 'coddddin/job-alert-hub', GITHUB_REPOSITORY_OWNER: 'coddddin', GITHUB_TOKEN: '' };
  const log = execFileSync(process.execPath, ['--import', stub, path.join(import.meta.dirname, 'feedback.mjs'), '--out', out, '--days', '7'], { env, encoding: 'utf8' });
  assert.match(log, /feedback issues 2: owner 1, ignored 1, rejected 0; items 1/);
  assert.doesNotMatch(log, /curl|script/);
  const written = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(written.kind, 'job-alert-feedback-aggregate');
  assert.deepEqual(written.items.map(i => i.id), ['saramin:123']);
  assert.throws(() => execFileSync(process.execPath, [path.join(import.meta.dirname, 'feedback.mjs')], { env, stdio: 'pipe' }));
});
