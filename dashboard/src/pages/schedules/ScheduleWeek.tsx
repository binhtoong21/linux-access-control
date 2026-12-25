import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { listSchedules, listWorkstations, listZones } from '../../api/endpoints';
import type { Schedule } from '../../api/types';
import { WeekGrid } from '../../components/WeekGrid';
import { Button, Dialog, EmptyState, Field, inputClass, Notice, selectClass, StatusPill } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { formatDays, formatValidity, todayLocal } from '../../lib/schedule';
import { useNow } from '../../lib/useNow';
import { addDays, dayMonth, isDate, occursOn, schedulesOfZone, weekStart } from '../../lib/week';

export function ScheduleWeek() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = todayLocal(new Date(useNow()));
  const thisWeek = weekStart(today);
  const asked = params.get('week');
  const monday = isDate(asked) ? weekStart(asked) : thisWeek;

  const zones = useQuery({ queryKey: ['zones'], queryFn: listZones });
  const workstations = useQuery({ queryKey: ['workstations'], queryFn: () => listWorkstations() });
  const schedules = useQuery({ queryKey: ['schedules', {}], queryFn: () => listSchedules() });
  const [opened, setOpened] = useState<{ schedule: Schedule; date: string } | null>(null);
  const [copyDate, setCopyDate] = useState('');

  const zone = zones.data?.find((z) => z.id === params.get('zone_id')) ?? zones.data?.[0];
  const show = (zoneId: string | undefined, week: string) =>
    setParams({ view: 'week', ...(zoneId ? { zone_id: zoneId } : {}), week }, { replace: true });
  const back = `/schedules?${new URLSearchParams({ view: 'week', ...(zone ? { zone_id: zone.id } : {}), week: monday })}`;
  const goTo = (path: string, query: Record<string, string> = {}) => {
    const qs = new URLSearchParams(query).toString();
    navigate(qs ? `${path}?${qs}` : path, { state: { back } });
  };

  const failed = [zones, workstations, schedules].find((q) => q.isError);
  if (failed) return <Notice tone="danger">{errorMessage(failed.error)}</Notice>;
  if (!zones.data || !workstations.data || !schedules.data) return <Notice tone="info">Đang tải…</Notice>;
  if (!zone) return <EmptyState title="Chưa có zone nào">Tạo zone rồi xếp máy vào zone để xem lịch theo tuần.</EmptyState>;

  const machines = new Set(workstations.data.filter((w) => w.zone?.id === zone.id).map((w) => w.id));
  const inZone = schedulesOfZone(schedules.data, zone.id, machines);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const empty = !inZone.some((s) => week.some((d) => occursOn(s, d)));
  const s = opened?.schedule;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Zone" value={zone.id} onChange={(e) => show(e.target.value, monday)} className={selectClass}>
          {zones.data.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-1">
          <Button size="sm" onClick={() => show(zone.id, addDays(monday, -7))}>
            Tuần trước
          </Button>
          <Button size="sm" disabled={monday === thisWeek} onClick={() => show(zone.id, thisWeek)}>
            Tuần này
          </Button>
          <Button size="sm" onClick={() => show(zone.id, addDays(monday, 7))}>
            Tuần sau
          </Button>
        </div>
        <h2 className="text-base font-semibold text-ink tabular-nums">
          {dayMonth(monday)} – {dayMonth(week[6])}/{week[6].slice(0, 4)}
        </h2>
        <p className="text-xs text-ink-muted ml-auto">
          {empty ? 'Tuần này không có lịch ở zone này. ' : ''}Bấm vào giờ trống để thêm lịch, bấm vào lịch để xem.
        </p>
      </div>

      <WeekGrid
        monday={monday}
        today={today}
        schedules={inZone}
        onOpen={(schedule, date) => {
          setCopyDate('');
          setOpened({ schedule, date });
        }}
        onAdd={(date, start, end) => goTo('/schedules/new', { zone_id: zone.id, date, start, end })}
      />

      <Dialog
        open={opened !== null}
        onClose={() => setOpened(null)}
        title={s?.name ?? ''}
        footer={
          <>
            <Button onClick={() => setOpened(null)}>Đóng</Button>
            <Button onClick={() => s && goTo(`/schedules/${encodeURIComponent(s.id)}/usage`, { date: opened!.date })}>Ai đã dùng máy</Button>
            <Button variant="primary" onClick={() => s && goTo(`/schedules/${encodeURIComponent(s.id)}/edit`)}>
              Sửa lịch
            </Button>
          </>
        }
      >
        {s && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-[88px_1fr] gap-y-1.5">
              <dt className="text-ink-muted">Ai</dt>
              <dd>{s.subject.type === 'group' ? `Nhóm ${s.subject.name}` : `${s.subject.external_id ?? ''} ${s.subject.name}`.trim()}</dd>
              <dt className="text-ink-muted">Ở đâu</dt>
              <dd>{s.target.type === 'zone' ? `Zone ${s.target.name}` : `Máy ${s.target.name}`}</dd>
              <dt className="text-ink-muted">Giờ</dt>
              <dd className="tabular-nums">
                {s.start_time}–{s.end_time}, {formatDays(s.days_of_week)}
              </dd>
              <dt className="text-ink-muted">Hiệu lực</dt>
              <dd className="tabular-nums">{formatValidity(s.valid_from, s.valid_to)}</dd>
              <dt className="text-ink-muted">Trạng thái</dt>
              <dd>{s.status === 'enabled' ? <StatusPill tone="ok">Đang bật</StatusPill> : <StatusPill tone="neutral">Đã tắt</StatusPill>}</dd>
            </dl>
            <div className="border-t border-line pt-4 flex items-end gap-3">
              <Field htmlFor="copy-date" label="Nhân bản cho buổi bù ngày">
                <input id="copy-date" type="date" value={copyDate} onChange={(e) => setCopyDate(e.target.value)} className={inputClass} />
              </Field>
              <Button disabled={!isDate(copyDate)} onClick={() => goTo('/schedules/new', { copy: s.id, date: copyDate })}>
                Nhân bản
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
