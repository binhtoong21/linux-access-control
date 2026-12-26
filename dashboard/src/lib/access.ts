import type { AuditLog, Schedule, UserDetail, WorkstationSummary } from '../api/types';
import { todayLocal } from './schedule';
import { minutesNow, nextOccurrence, occursOn, toMinutes } from './week';

export type ScheduleState = 'running' | 'enabled' | 'upcoming' | 'ended' | 'disabled';

export function scheduleState(s: Schedule, now: number): ScheduleState {
  const today = todayLocal(new Date(now));
  if (s.status === 'disabled') return 'disabled';
  if (s.valid_to !== null && s.valid_to < today) return 'ended';
  if (s.valid_from > today) return 'upcoming';
  return opensAt(s, now) ? 'running' : 'enabled';
}

/** Whether the window [start, end) of the schedule contains this moment; its enabled/disabled status is not looked at. */
function opensAt(s: Schedule, at: number): boolean {
  const minute = minutesNow(at);
  return occursOn(s, todayLocal(new Date(at))) && toMinutes(s.start_time) <= minute && minute < toMinutes(s.end_time);
}

export interface Access {
  /** Reasons every machine refuses this person, whatever the time. */
  blockers: string[];
  running: Schedule[];
  /** The next time a window opens; null when none does. */
  next: { date: string; schedules: Schedule[] } | null;
}

/** What the stored data allows this person right now. A machine decides on its own copy, which can be older. */
export function accessNow(user: UserDetail, schedules: Schedule[], now: number): Access {
  const today = todayLocal(new Date(now));
  const usable = schedules.filter((s) => ['running', 'enabled', 'upcoming'].includes(scheduleState(s, now)));
  const blockers: string[] = [];
  if (user.status !== 'active') blockers.push('Người này đang bị vô hiệu hóa.');
  if (user.cards.length === 0) blockers.push('Chưa có thẻ nào.');
  else if (user.cards.every((c) => c.status !== 'active')) blockers.push('Mọi thẻ đang bị khóa.');
  if (usable.length === 0) blockers.push('Không có lịch nào còn hiệu lực.');

  const openings = usable.flatMap((schedule) => {
    const laterToday = occursOn(schedule, today) && toMinutes(schedule.start_time) > minutesNow(now);
    const date = laterToday ? today : nextOccurrence(schedule, today, 1);
    return date ? [{ date, schedule, key: `${date} ${schedule.start_time}` }] : [];
  });
  const first = openings.map((o) => o.key).sort()[0];
  const soonest = openings.filter((o) => o.key === first);
  return {
    blockers,
    running: usable.filter((s) => opensAt(s, now)),
    next: soonest.length > 0 ? { date: soonest[0].date, schedules: soonest.map((o) => o.schedule) } : null,
  };
}

const NOW_ALLOWED = 'quẹt lại sẽ được khi máy đã nhận thay đổi.';

/**
 * What to do about a refused swipe, checked against the data as it is now. Null when the reason already says it all.
 * `machine` is the workstation's current state: schedules follow its current zone, not the one at the time of the swipe.
 */
export function swipeHint(log: AuditLog, user: UserDetail, schedules: Schedule[], machine?: WorkstationSummary): string | null {
  if (log.outcome !== 'denied') return null;
  const at = new Date(log.occurred_at).getTime();
  switch (log.reason) {
    case 'unknown_card':
    case 'no_schedule':
    case 'out_of_schedule': {
      if (!log.workstation) return null;
      const id = log.workstation.id;
      const zoneId = machine ? machine.zone?.id : log.workstation.zone?.id;
      const here = schedules.filter(
        (s) => s.status === 'enabled' && (s.target.type === 'workstation' ? s.target.id === id : s.target.id === zoneId),
      );
      if (here.length === 0) return 'Hiện không có lịch nào của người này ở máy này.';
      if (here.some((s) => opensAt(s, at))) return `Lịch hiện tại có khung giờ này, ${NOW_ALLOWED}`;
      const day = todayLocal(new Date(at));
      const windows = here
        .filter((s) => occursOn(s, day))
        .map((s) => `${s.start_time}–${s.end_time}`)
        .sort();
      return windows.length > 0
        ? `Theo lịch hiện tại, ngày đó ở máy này là ${[...new Set(windows)].join(', ')}.`
        : 'Theo lịch hiện tại, ngày đó không có buổi nào ở máy này.';
    }
    case 'card_disabled': {
      const card = user.cards.find((c) => c.id === log.card?.id);
      if (!card) return 'Thẻ này không còn thuộc người này.';
      return card.status === 'active' ? `Thẻ hiện đã mở khóa, ${NOW_ALLOWED}` : 'Mở khóa ở mục Thẻ bên dưới.';
    }
    case 'user_inactive':
      return user.status === 'active' ? `Người này hiện đang hoạt động, ${NOW_ALLOWED}` : 'Kích hoạt lại ở đầu trang.';
    case 'data_stale':
      return 'Máy từ chối mọi thẻ, không riêng người này.';
    case 'workstation_busy':
      return 'Người này được phép vào, nhưng máy đang có người khác.';
    case 'ambiguous_profile':
      return 'Hai lịch cùng giờ yêu cầu hai tài khoản khác nhau, sửa để chỉ còn một.';
    case 'profile_disabled':
    case 'profile_not_found':
      return `Kiểm tra tài khoản ${log.target_os_username ?? 'mặc định'} ở trang của máy.`;
    default:
      return null;
  }
}
