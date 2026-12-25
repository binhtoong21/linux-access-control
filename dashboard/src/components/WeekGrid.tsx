import React from 'react';
import type { Schedule } from '../api/types';
import { DAYS } from '../lib/schedule';
import { addDays, dayMonth, occursOn, placeDay, toMinutes, toTime } from '../lib/week';

const HOUR_PX = 44;
const FIRST_HOUR = 7;
const LAST_HOUR = 18;

export interface WeekGridProps {
  /** Monday, "YYYY-MM-DD". */
  monday: string;
  today: string;
  schedules: Schedule[];
  onOpen: (schedule: Schedule, date: string) => void;
  /** An empty hour was clicked. */
  onAdd: (date: string, start: string, end: string) => void;
}

/** One room, one week: days across, hours down. Hours outside 7-18 appear only when a schedule needs them. */
export function WeekGrid({ monday, today, schedules, onOpen, onAdd }: WeekGridProps) {
  const days = DAYS.map(({ label }, i) => {
    const date = addDays(monday, i);
    return { label, date, placed: placeDay(schedules.filter((s) => occursOn(s, date))) };
  });
  const shown = days.flatMap((d) => d.placed);
  const firstHour = Math.min(FIRST_HOUR, ...shown.map((p) => Math.floor(p.start / 60)));
  const lastHour = Math.max(LAST_HOUR, ...shown.map((p) => Math.ceil(p.end / 60)));
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i);
  const px = (minutes: number) => ((minutes - firstHour * 60) / 60) * HOUR_PX;

  return (
    <div className="overflow-x-auto border border-line bg-surface rounded">
      <div className="min-w-[860px] grid grid-cols-[48px_repeat(7,minmax(0,1fr))] tabular-nums">
        <div className="border-b border-line" />
        {days.map((d) => (
          <div
            key={d.date}
            aria-current={d.date === today ? 'date' : undefined}
            className={`py-2 text-center text-xs border-b border-l border-line ${
              d.date === today ? 'bg-accent-tint text-accent font-semibold' : 'text-ink-muted font-medium'
            }`}
          >
            {d.label} {dayMonth(d.date)}
          </div>
        ))}

        <div aria-hidden="true">
          {hours.map((h) => (
            <div key={h} style={{ height: HOUR_PX }} className="pr-2 pt-0.5 text-right text-xs text-ink-muted">
              {toTime(h * 60)}
            </div>
          ))}
        </div>
        {days.map((d) => (
          <div key={d.date} role="group" aria-label={`${d.label} ${dayMonth(d.date)}`} className="relative border-l border-line">
            {hours.map((h) => (
              // Mouse shortcut only: keyboard users have the "Thêm lịch" button, 80 extra tab stops would be in the way.
              <button
                key={h}
                type="button"
                tabIndex={-1}
                aria-label={`Thêm lịch ${d.label} ${toTime(h * 60)}`}
                title="Thêm lịch"
                style={{ height: HOUR_PX }}
                onClick={() => onAdd(d.date, toTime(h * 60), endOfSlot(h * 60, d.placed.map((p) => p.schedule)))}
                className="block w-full border-b border-line hover:bg-canvas"
              />
            ))}
            {d.placed.map(({ schedule: s, start, end, lane, lanes }) => {
              const off = s.status === 'disabled';
              const where = s.target.type === 'workstation' ? `Máy ${s.target.name}` : null;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onOpen(s, d.date)}
                  title={`${s.name}\n${s.start_time}–${s.end_time}\n${s.subject.name}${where ? `\n${where}` : ''}${off ? '\nĐã tắt' : ''}`}
                  style={{
                    top: px(start) + 1,
                    height: Math.max(px(end) - px(start) - 2, 18),
                    left: `calc(${(lane / lanes) * 100}% + 2px)`,
                    width: `calc(${100 / lanes}% - 4px)`,
                  }}
                  className={`absolute overflow-hidden rounded border border-l-[3px] px-1.5 py-0.5 text-left text-xs flex flex-col justify-start ${
                    off
                      ? 'border-dashed border-control bg-canvas text-ink-muted'
                      : 'border-accent bg-accent-tint text-ink hover:bg-surface'
                  }`}
                >
                  <span className="font-medium line-clamp-2 break-words">{s.name}</span>
                  <span className="text-ink-muted shrink-0">
                    {s.start_time}–{s.end_time}
                  </span>
                  <span className="truncate shrink-0">{s.subject.name}</span>
                  {where && <span className="truncate shrink-0">{where}</span>}
                  {off && <span className="truncate shrink-0">Đã tắt</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Two hours, or less when the next schedule of the day starts before that. */
function endOfSlot(start: number, schedules: Schedule[]): string {
  const next = schedules.map((s) => toMinutes(s.start_time)).filter((m) => m > start);
  return toTime(Math.min(start + 120, 1440, ...next));
}
