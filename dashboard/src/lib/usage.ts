import type { Schedule, Session, User } from '../api/types';
import { addDays } from './week';

export type Person = Pick<User, 'id' | 'external_id' | 'full_name'>;

export interface UsageRow {
  person: Person;
  /** null: no session of this person was reported for that time. */
  session: Session | null;
}

/** The schedule's window on one day, as instants. Vietnam has no daylight saving time. */
export function windowOf(schedule: Schedule, date: string): { from: string; to: string } {
  const at = (time: string) => new Date(time === '24:00' ? `${addDays(date, 1)}T00:00:00+07:00` : `${date}T${time}:00+07:00`).toISOString();
  return { from: at(schedule.start_time), to: at(schedule.end_time) };
}

/** One row per session, people in order of their id; people of the schedule without a session get a row too. */
export function usageRows(expected: Person[], sessions: Session[]): { expected: UsageRow[]; others: UsageRow[] } {
  const byPerson = new Map<string, Session[]>();
  for (const s of [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    byPerson.set(s.user.id, [...(byPerson.get(s.user.id) ?? []), s]);
  }
  const rows = (people: Person[]): UsageRow[] =>
    [...people]
      .sort((a, b) => a.external_id.localeCompare(b.external_id))
      .flatMap((person): UsageRow[] => byPerson.get(person.id)?.map((session) => ({ person, session })) ?? [{ person, session: null }]);
  const ids = new Set(expected.map((p) => p.id));
  const others = [...byPerson].filter(([id]) => !ids.has(id)).map(([, list]) => list[0].user);
  return { expected: rows(expected), others: rows(others) };
}
