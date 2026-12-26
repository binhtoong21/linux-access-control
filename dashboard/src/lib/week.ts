import type { DayOfWeek, Schedule } from '../api/types';

// Dates are plain local days ("YYYY-MM-DD", Asia/Ho_Chi_Minh); arithmetic runs in UTC so that no clock change shifts them.
const DAY_ORDER: DayOfWeek[] = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

const parse = (date: string): Date => new Date(`${date}T00:00:00Z`);

export function isDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = parse(value);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

export function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): DayOfWeek {
  return DAY_ORDER[parse(date).getUTCDay()];
}

/** The Monday of the week `date` is in. */
export function weekStart(date: string): string {
  return addDays(date, -((parse(date).getUTCDay() + 6) % 7));
}

export function dayMonth(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** "07:30" → 450; "24:00" → 1440. */
export function toMinutes(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Minutes since midnight in Asia/Ho_Chi_Minh, which has no daylight saving time. */
export function minutesNow(now: number): number {
  return (Math.floor(now / 60_000) + 7 * 60) % 1440;
}

export function occursOn(s: Schedule, date: string): boolean {
  return s.valid_from <= date && (s.valid_to === null || date <= s.valid_to) && s.days_of_week.includes(dayOfWeek(date));
}

/** The nearest day the schedule takes place, `step` days at a time, `from` itself excluded. */
export function nextOccurrence(schedule: Schedule, from: string, step: 1 | -1): string | null {
  // Outside the validity period, start looking from its edge.
  let date = from;
  if (step === 1 && date < schedule.valid_from) date = addDays(schedule.valid_from, -1);
  if (step === -1 && schedule.valid_to !== null && date > schedule.valid_to) date = addDays(schedule.valid_to, 1);
  for (let i = 0; i < 7; i++) {
    date = addDays(date, step);
    if (occursOn(schedule, date)) return date;
  }
  return null;
}

export interface PlacedSchedule {
  schedule: Schedule;
  start: number;
  end: number;
  lane: number;
  lanes: number;
}

/** Puts overlapping schedules of one day side by side; schedules that only touch (11:30 / 11:30) do not overlap. */
export function placeDay(schedules: Schedule[]): PlacedSchedule[] {
  const items = schedules
    .map((schedule) => ({ schedule, start: toMinutes(schedule.start_time), end: toMinutes(schedule.end_time), lane: 0, lanes: 1 }))
    .sort((a, b) => a.start - b.start || b.end - a.end || a.schedule.name.localeCompare(b.schedule.name));
  let cluster: PlacedSchedule[] = [];
  let laneEnds: number[] = [];
  const close = () => {
    for (const item of cluster) item.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
  };
  for (const item of items) {
    if (laneEnds.length > 0 && laneEnds.every((end) => end <= item.start)) close();
    const free = laneEnds.findIndex((end) => end <= item.start);
    item.lane = free === -1 ? laneEnds.length : free;
    laneEnds[item.lane] = item.end;
    cluster.push(item);
  }
  close();
  return items;
}

/** Schedules of a zone and of the single machines standing in it. */
export function schedulesOfZone(schedules: Schedule[], zoneId: string, workstationIds: Set<string>): Schedule[] {
  return schedules.filter((s) => (s.target.type === 'zone' ? s.target.id === zoneId : workstationIds.has(s.target.id)));
}
