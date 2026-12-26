import { describe, expect, it } from 'vitest';
import type { AuditLog, Schedule, UserDetail, WorkstationSummary } from '../api/types';
import { accessNow, scheduleState, swipeHint } from './access';

const at = (time: string) => Date.parse(`2026-12-28T${time}:00+07:00`); // a Monday
const schedule = (id: string, change: Partial<Schedule> = {}) =>
  ({
    id,
    status: 'enabled',
    target: { type: 'zone', id: 'z-1', name: 'Lab A' },
    valid_from: '2026-09-01',
    valid_to: null,
    days_of_week: ['MONDAY'],
    start_time: '07:30',
    end_time: '11:30',
    ...change,
  }) as Schedule;
const user = (change: Partial<UserDetail> = {}) => ({ id: 'u', status: 'active', cards: [{ id: 'c', status: 'active' }], groups: [], ...change }) as UserDetail;
const swipe = (reason: string, time = '09:00', change: Partial<AuditLog> = {}) =>
  ({ outcome: 'denied', reason, occurred_at: new Date(at(time)).toISOString(), card: { id: 'c' }, workstation: { id: 'w', zone: { id: 'z-1' } }, ...change }) as AuditLog;

describe('schedule state', () => {
  it('opens at the first minute and is closed at the last one, as the machine decides', () => {
    const s = schedule('a');
    expect(['07:29', '07:30', '11:29', '11:30'].map((t) => scheduleState(s, at(t)))).toEqual(['enabled', 'running', 'running', 'enabled']);
  });

  it('tells off, over and not started apart', () => {
    expect(scheduleState(schedule('a', { status: 'disabled' }), at('09:00'))).toBe('disabled');
    expect(scheduleState(schedule('a', { valid_to: '2026-12-27' }), at('09:00'))).toBe('ended');
    expect(scheduleState(schedule('a', { valid_to: '2026-12-28' }), at('09:00'))).toBe('running');
    expect(scheduleState(schedule('a', { valid_from: '2026-12-29' }), at('09:00'))).toBe('upcoming');
  });
});

describe('access right now', () => {
  it('lists what blocks the person everywhere', () => {
    expect(accessNow(user({ status: 'inactive', cards: [] }), [schedule('a', { status: 'disabled' })], at('09:00')).blockers).toHaveLength(3);
    expect(accessNow(user({ cards: [{ id: 'c', status: 'disabled', uid_length: 4, created_at: '' }] }), [schedule('a')], at('09:00')).blockers).toEqual([
      'Mọi thẻ đang bị khóa.',
    ]);
  });

  it('gives the open windows, and the nearest one to come with everything starting then', () => {
    const list = [
      schedule('now'),
      schedule('later', { start_time: '13:00', end_time: '15:00' }),
      schedule('same', { start_time: '13:00', end_time: '16:00' }),
      schedule('tomorrow', { days_of_week: ['TUESDAY'] }),
      schedule('off', { status: 'disabled' }),
    ];
    const morning = accessNow(user(), list, at('09:00'));
    expect(morning.blockers).toEqual([]);
    expect(morning.running.map((s) => s.id)).toEqual(['now']);
    expect(morning.next).toMatchObject({ date: '2026-12-28', schedules: [{ id: 'later' }, { id: 'same' }] });
    expect(accessNow(user(), list, at('16:30')).next).toMatchObject({ date: '2026-12-29', schedules: [{ id: 'tomorrow' }] });
  });

  it('finds the first day of a schedule that has not started, and nothing after its last', () => {
    expect(accessNow(user(), [schedule('a', { valid_from: '2027-01-10' })], at('09:00')).next?.date).toBe('2027-01-11');
    expect(accessNow(user(), [schedule('a', { valid_to: '2026-12-28' })], at('12:00')).next).toBeNull();
  });
});

describe('hint on a refused swipe', () => {
  it('names the hours of that day at that machine', () => {
    const list = [schedule('a'), schedule('b', { start_time: '17:30', end_time: '20:30' }), schedule('other', { target: { type: 'zone', id: 'z-2', name: '' }, start_time: '13:00', end_time: '14:00' })];
    expect(swipeHint(swipe('out_of_schedule', '13:05'), user(), list)).toBe('Theo lịch hiện tại, ngày đó ở máy này là 07:30–11:30, 17:30–20:30.');
    expect(swipeHint(swipe('out_of_schedule', '13:05'), user(), [schedule('t', { days_of_week: ['TUESDAY'] })])).toContain('không có buổi nào');
  });

  it('says when the schedule has been put right since', () => {
    expect(swipeHint(swipe('out_of_schedule'), user(), [schedule('a')])).toContain('quẹt lại sẽ được');
    expect(swipeHint(swipe('unknown_card'), user(), [schedule('a', { target: { type: 'workstation', id: 'w', name: '' } })])).toContain('quẹt lại sẽ được');
  });

  it('goes by the zone the machine stands in now', () => {
    const moved = { id: 'w', zone: { id: 'z-2', name: 'Lab B' } } as WorkstationSummary;
    expect(swipeHint(swipe('no_schedule'), user(), [schedule('a')], moved)).toBe('Hiện không có lịch nào của người này ở máy này.');
    expect(swipeHint(swipe('no_schedule'), user(), [schedule('a')], { ...moved, zone: null })).toBe('Hiện không có lịch nào của người này ở máy này.');
  });

  it('knows whether the card is still locked', () => {
    const locked = user({ cards: [{ id: 'c', status: 'disabled', uid_length: 4, created_at: '' }] });
    expect(swipeHint(swipe('card_disabled'), locked, [])).toContain('Mở khóa ở mục Thẻ');
    expect(swipeHint(swipe('card_disabled'), user(), [])).toContain('đã mở khóa');
    expect(swipeHint(swipe('card_disabled'), user({ cards: [] }), [])).toContain('không còn thuộc');
  });

  it('is silent on swipes that worked', () => {
    expect(swipeHint(swipe('granted', '09:00', { outcome: 'granted' }), user(), [])).toBeNull();
  });
});
