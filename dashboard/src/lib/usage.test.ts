import { describe, expect, it } from 'vitest';
import type { Schedule, Session } from '../api/types';
import { toCsv } from './csv';
import { usageRows, windowOf } from './usage';
import { nextOccurrence } from './week';

const schedule = (change: Partial<Schedule> = {}) =>
  ({ valid_from: '2026-09-01', valid_to: '2026-12-31', days_of_week: ['MONDAY', 'THURSDAY'], start_time: '07:30', end_time: '11:30', ...change }) as Schedule;
const person = (n: number) => ({ id: `u-${n}`, external_id: `SV00${n}`, full_name: `P${n}` });
const session = (id: string, n: number, started_at: string) => ({ id, user: person(n), started_at }) as Session;

describe('usage of a schedule', () => {
  it('turns the hours of a day in Vietnam into instants, midnight included', () => {
    expect(windowOf(schedule(), '2026-12-28')).toEqual({ from: '2026-12-28T00:30:00.000Z', to: '2026-12-28T04:30:00.000Z' });
    expect(windowOf(schedule({ start_time: '20:00', end_time: '24:00' }), '2026-12-28').to).toBe('2026-12-28T17:00:00.000Z');
  });

  it('steps between occurrences and stops at the ends of the validity period', () => {
    expect(nextOccurrence(schedule(), '2026-12-28', -1)).toBe('2026-12-24');
    expect(nextOccurrence(schedule(), '2026-12-28', 1)).toBe('2026-12-31');
    expect(nextOccurrence(schedule(), '2026-12-31', 1)).toBeNull();
    expect(nextOccurrence(schedule(), '2027-05-01', -1)).toBe('2026-12-31');
    expect(nextOccurrence(schedule(), '2026-01-01', 1)).toBe('2026-09-03');
    expect(nextOccurrence(schedule(), '2026-01-01', -1)).toBeNull();
  });

  it('gives everyone of the schedule a row, every session a row, and keeps the others apart', () => {
    const { expected, others } = usageRows(
      [person(2), person(1)],
      [session('b', 1, '2026-12-28T03:00:00Z'), session('a', 1, '2026-12-28T01:00:00Z'), session('c', 9, '2026-12-28T01:00:00Z')],
    );
    expect(expected.map((r) => [r.person.id, r.session?.id ?? null])).toEqual([['u-1', 'a'], ['u-1', 'b'], ['u-2', null]]);
    expect(others.map((r) => r.session?.id)).toEqual(['c']);
  });

  it('writes CSV that a spreadsheet neither splits wrongly nor runs as a formula', () => {
    expect(toCsv([['Mã', 'Họ tên'], ['SV1', 'A; "B"'], ['=1+1', '-']])).toBe('\uFEFFMã;Họ tên\r\nSV1;"A; ""B"""\r\n\'=1+1;\'-\r\n');
  });
});
