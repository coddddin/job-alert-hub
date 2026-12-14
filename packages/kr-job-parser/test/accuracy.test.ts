import { describe, expect, it } from 'vitest';
import { parseDeadline, parseExperience, parseLocation, type IsoDate } from '../src/index.js';
import labeled from './fixtures/labeled.json' with { type: 'json' };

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

const measure = (): Record<'experience' | 'location' | 'deadline', FieldResult> => {
  const today = labeled.today as IsoDate;
  const result: Record<string, FieldResult> = {
    experience: { total: 0, correct: 0, mismatches: [] },
    location: { total: 0, correct: 0, mismatches: [] },
    deadline: { total: 0, correct: 0, mismatches: [] },
  };
  const check = (field: string, id: string, actual: unknown, expected: unknown) => {
    const r = result[field];
    if (!r) throw new Error(`unknown field ${field}`);
    r.total += 1;
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
      r.correct += 1;
    } else {
      r.mismatches.push(
        `${id} ${field}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
      );
    }
  };
  for (const sample of labeled.samples) {
    check('experience', sample.id, parseExperience(sample.experience.raw), sample.experience.expected);
    check('location', sample.id, parseLocation(sample.location.raw).places, sample.location.expected);
    check(
      'deadline',
      sample.id,
      parseDeadline(sample.deadline.raw, { today }),
      sample.deadline.expected,
    );
  }
  return result as Record<'experience' | 'location' | 'deadline', FieldResult>;
};

describe('정확도 측정 (정답 표본)', () => {
  it('표본 형식과 측정 로직이 동작한다', () => {
    const result = measure();
    for (const field of Object.values(result)) {
      expect(field.total).toBe(labeled.samples.length);
      expect(field.mismatches).toEqual([]);
    }
    if (labeled.samples.length >= MIN_SAMPLES_TO_REPORT) {
      const summary = Object.entries(result)
        .map(([field, r]) => `${field} ${r.correct}/${r.total} (${((r.correct / r.total) * 100).toFixed(1)}%)`)
        .join(', ');
      console.info(`accuracy over ${labeled.samples.length} labeled samples: ${summary}`);
    }
  });
});
