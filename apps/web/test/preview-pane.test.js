import assert from 'node:assert/strict';
import test from 'node:test';
import { HOVER_DELAY_MS, isWide, keepSelection, PANE_MIN_WIDTH, PANE_QUERY } from '../lib/preview-pane.js';

test('1600px 이상에서만 패널을 쓴다', () => {
  assert.equal(PANE_QUERY, '(min-width: 1600px)');
  assert.equal(isWide(PANE_MIN_WIDTH), true);
  assert.equal(isWide(1599), false);
  assert.equal(isWide(1920), true);
});

test('마우스 올리기 지연은 150~250ms', () => {
  assert.ok(HOVER_DELAY_MS >= 150 && HOVER_DELAY_MS <= 250);
});

test('고른 공고가 목록에 있으면 유지한다', () => {
  assert.equal(keepSelection('b', ['a', 'b', 'c']), 'b');
});

test('고른 공고가 사라지면 첫 공고, 고른 게 없어도 첫 공고', () => {
  assert.equal(keepSelection('x', ['a', 'b']), 'a');
  assert.equal(keepSelection(null, ['a', 'b']), 'a');
});

test('목록이 비면 선택 없음', () => {
  assert.equal(keepSelection('a', []), null);
});

test('닫아 둔 상태에서는 선택하지 않는다', () => {
  assert.equal(keepSelection('a', ['a'], true), null);
});
