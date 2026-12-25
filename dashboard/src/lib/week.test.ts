import { describe, expect, it } from 'vitest';
import type { Schedule } from '../api/types';
import { addDays, dayOfWeek, isDate, minutesNow, occursOn, placeDay, schedulesOfZone, weekStart } from './week';

const schedule = (id: string, start_time: string, end_time: string, change: Partial<Schedule> = {}): Schedule => ({
  id,
  name: id,
  subject: { type: 'group', id: 'g', name: 'G' },
  target: { type: 'zone', id: 'z-1', name: 'Lab' },
  valid_from: '2026-09-01',
  valid_to: null,
  days_of_week: ['MONDAY'],
  start_time,
  end_time,
  target_os_username: null,
  status: 'enabled',
  created_at: '',
  updated_at: '',
  ...change,
});
const lanes = (list: Schedule[]) => Object.fromEntries(placeDay(list).map((p) => [p.schedule.id, `${p.lane + 1}/${p.lanes}`]));

describe('week', () => {
  it('finds the Monday, across months and years, for every day of the week', () => {
    expect(weekStart('2026-12-28')).toBe('2026-12-28');
    expect(weekStart('2027-01-03')).toBe('2026-12-28'); // Sunday belongs to the week before
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(dayOfWeek('2026-12-26')).toBe('SATURDAY');
  });

  it('accepts only real dates', () => {
    expect(['2026-02-28', '2026-02-30', '2026-2-3', '', null].map(isDate)).toEqual([true, false, false, false, false]);
  });

  it('gives the minute of the day in Vietnam', () => {
    expect(minutesNow(Date.parse('2026-12-26T00:30:00Z'))).toBe(7 * 60 + 30);
    expect(minutesNow(Date.parse('2026-12-26T18:00:00Z'))).toBe(60);
  });

  it('applies a schedule on its days within its validity, both ends included', () => {
    const s = schedule('a', '07:30', '11:30', { valid_from: '2026-12-07', valid_to: '2026-12-21' });
    expect(['2026-11-30', '2026-12-07', '2026-12-08', '2026-12-21', '2026-12-28'].map((d) => occursOn(s, d))).toEqual([false, true, false, true, false]);
  });

  it('puts overlapping schedules side by side and gives the rest the full width', () => {
    expect(
      lanes([schedule('a', '07:00', '09:00'), schedule('b', '08:00', '10:00'), schedule('c', '09:00', '11:00'), schedule('d', '11:00', '12:00')]),
    ).toEqual({ a: '1/2', b: '2/2', c: '1/2', d: '1/1' });
    expect(lanes([schedule('a', '20:00', '24:00'), schedule('b', '20:00', '22:00'), schedule('c', '21:00', '24:00')])).toEqual({ a: '1/3', b: '2/3', c: '3/3' });
    expect(placeDay([])).toEqual([]);
  });

  it('collects the schedules of a zone and of the machines in it', () => {
    const list = [
      schedule('zone', '07:00', '08:00'),
      schedule('other', '07:00', '08:00', { target: { type: 'zone', id: 'z-2', name: 'B' } }),
      schedule('machine', '07:00', '08:00', { target: { type: 'workstation', id: 'w-1', name: 'a' } }),
      schedule('elsewhere', '07:00', '08:00', { target: { type: 'workstation', id: 'w-9', name: 'b' } }),
    ];
    expect(schedulesOfZone(list, 'z-1', new Set(['w-1'])).map((s) => s.id)).toEqual(['zone', 'machine']);
  });
});
