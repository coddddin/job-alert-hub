/**
 * 정답을 직접 단 공고 표본.
 *
 * source가 readme-example인 항목은 형식 예시이며 정확도 수치로 인용하지 않는다.
 * 실제 표본은 북마클릿 신고 내보내기나 수집 공고 수작업 라벨링으로
 * 50~100건을 채운다. 절차는 docs/ACCURACY_MEASUREMENT.md 참고.
 */
export const LABELED_TODAY = '2026-11-03';

export interface LabeledSample {
  id: string;
  source: string;
  experience: { raw: string; expected: unknown };
  location: { raw: string; expected: unknown };
  deadline: { raw: string; expected: unknown };
}

export const LABELED_SAMPLES: readonly LabeledSample[] = [
  {
    id: 'example-1',
    source: 'readme-example',
    experience: {
      raw: '경력 3년↑',
      expected: { kind: 'experienced', range: { min: { years: 3, inclusive: true } } },
    },
    location: { raw: '전남광주', expected: [{ sido: '광주' }, { sido: '전남' }] },
    deadline: { raw: '20261117', expected: { kind: 'date', date: '2026-11-17' } },
  },
  {
    id: 'example-2',
    source: 'readme-example',
    experience: { raw: '신입', expected: { kind: 'new' } },
    location: { raw: '서울특별시 강남구', expected: [{ sido: '서울', sigungu: '강남구' }] },
    deadline: { raw: '~11/17(화)', expected: { kind: 'date', date: '2026-11-17' } },
  },
];
