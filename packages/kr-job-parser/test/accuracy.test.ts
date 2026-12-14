import { describe, expect, it } from 'vitest';
import { parseDeadline, parseExperience, parseLocation, type IsoDate } from '../src/index.js';
import { LABELED_SAMPLES, LABELED_TODAY } from './fixtures/labeled.js';

/**
 * 정확도 측정 하네스.
 *
 * 해석률(unknown이 아닌 비율)과 달리, 정답을 직접 단 표본과 비교해
 * 필드별 정확도를 계산한다. 표본이 적을 때는 수치를 인용하지 않는다.
 * 표본 수집·라벨링 절차는 docs/ACCURACY_MEASUREMENT.md 참고.
 */
const MIN_SAMPLES_TO_REPORT = 50;

interface FieldResult {
  total: number;
  correct: number;
  mismatches: string[];
}

type Field = 'experience' | 'location' | 'deadline';

const measure = (): Record<Field, FieldResult> => {
  const today = LABELED_TODAY as IsoDate;
  const result: Record<Field, FieldResult> = {
    experience: { total: 0, correct: 0, mismatches: [] },
    location: { total: 0, correct: 0, mismatches: [] },
    deadline: { total: 0, correct: 0, mismatches: [] },
  };
  const check = (field: Field, id: string, actual: unknown, expected: unknown) => {
    const r = result[field];
    r.total += 1;
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
      r.correct += 1;
    } else {
      r.mismatches.push(
        `${id} ${field}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  };
  for (const sample of LABELED_SAMPLES) {
    check(
      'experience',
      sample.id,
      parseExperience(sample.experience.raw),
      sample.experience.expected,
    );
    check(
      'location',
      sample.id,
      parseLocation(sample.location.raw).places,
      sample.location.expected,
    );
    check(
      'deadline',
      sample.id,
      parseDeadline(sample.deadline.raw, { today }),
      sample.deadline.expected,
    );
  }
  return result;
};

describe('정확도 측정 (정답 표본)', () => {
  it('표본 형식과 측정 로직이 동작한다', () => {
    const result = measure();
    for (const field of Object.values(result)) {
      expect(field.total).toBe(LABELED_SAMPLES.length);
      expect(field.mismatches).toEqual([]);
    }
    if (LABELED_SAMPLES.length >= MIN_SAMPLES_TO_REPORT) {
      const summary = Object.entries(result)
        .map(
          ([field, r]) =>
            `${field} ${String(r.correct)}/${String(r.total)} (${((r.correct / r.total) * 100).toFixed(1)}%)`,
        )
        .join(', ');
      console.info(
        `accuracy over ${String(LABELED_SAMPLES.length)} labeled samples: ${summary}`,
      );
    }
  });
});
