/** 오른쪽 미리보기 패널은 이 폭 이상에서만 쓴다. 미만은 상세 팝업(dialog). styles.css의 미디어 쿼리와 같은 값. */
export const PANE_MIN_WIDTH = 1600;
export const PANE_QUERY = `(min-width: ${PANE_MIN_WIDTH}px)`;

/** 마우스를 올린 뒤 이 시간(ms)이 지나야 미리보기를 바꾼다. 지나가기만 할 때 깜빡이지 않게 한다. */
export const HOVER_DELAY_MS = 200;

export const isWide = width => width >= PANE_MIN_WIDTH;

/**
 * 목록이 바뀐 뒤 패널에 보일 공고. 닫아 둔 상태면 없음, 고른 공고가 아직 목록에 있으면 그대로,
 * 사라졌으면 `previousIds`(바뀌기 전 목록)가 있을 때 그 자리의 바로 다음(없으면 이전) 공고,
 * 없으면(정렬·필터·탭 변경) 첫 공고, 목록이 비었으면 없음(빈 상태 안내).
 */
export function keepSelection(selectedId, visibleIds, dismissed = false, previousIds = null) {
  if (dismissed) return null;
  if (visibleIds.includes(selectedId)) return selectedId;
  const at = previousIds ? previousIds.indexOf(selectedId) : -1;
  if (at >= 0) {
    const alive = id => visibleIds.includes(id);
    const next = previousIds.slice(at + 1).find(alive);
    if (next) return next;
    const before = previousIds.slice(0, at).findLast(alive);
    if (before) return before;
  }
  return visibleIds[0] ?? null;
}
