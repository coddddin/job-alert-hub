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

test('👎로 빠지면 바로 다음, 마지막이면 이전 공고로 넘어간다', () => {
  assert.equal(keepSelection('b', ['a', 'c', 'd'], false, ['a', 'b', 'c', 'd']), 'c');
  assert.equal(keepSelection('d', ['a', 'b', 'c'], false, ['a', 'b', 'c', 'd']), 'c');
  assert.equal(keepSelection('a', ['b', 'c'], false, ['a', 'b', 'c']), 'b');
});

test('여러 개가 함께 빠져도 남은 가장 가까운 다음 공고를 고른다', () => {
  assert.equal(keepSelection('b', ['a', 'd'], false, ['a', 'b', 'c', 'd']), 'd');
  assert.equal(keepSelection('c', ['a'], false, ['a', 'b', 'c']), 'a');
});

test('이전 목록에 없거나 모두 사라졌으면 첫 공고·없음', () => {
  assert.equal(keepSelection('x', ['a', 'b'], false, ['p', 'q']), 'a');
  assert.equal(keepSelection('b', [], false, ['a', 'b']), null);
  assert.equal(keepSelection('b', ['a'], true, ['a', 'b']), null);
});
