import React from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getSchedule, listGroupMembers, listSessions, listWorkstations } from '../../api/endpoints';
import type { Schedule, Session } from '../../api/types';
import { Button, EmptyRow, inputClass, Notice, PageHeader, StatusPill, Table, TD, TH, THead, TR } from '../../components/ui';
import { downloadCsv } from '../../lib/csv';
import { errorMessage } from '../../lib/errors';
import { endReasonLabel } from '../../lib/labels';
import { DAYS, todayLocal } from '../../lib/schedule';
import { formatTime } from '../../lib/time';
import { nextOccurrence, type Person, type UsageRow, usageRows, windowOf } from '../../lib/usage';
import { useNow } from '../../lib/useNow';
import { dayMonth, dayOfWeek, isDate, occursOn } from '../../lib/week';

const PAGE = 200;

/** Every session in the window. A room holds tens of machines, so this is one page unless something is very wrong. */
async function sessionsDuring(schedule: Schedule, date: string): Promise<Session[]> {
  const where = schedule.target.type === 'zone' ? { zone_id: schedule.target.id } : { workstation_id: schedule.target.id };
  const all: Session[] = [];
  let cursor: string | undefined;
  do {
    const page = await listSessions({ ...where, ...windowOf(schedule, date), limit: PAGE, cursor });
    all.push(...page.items);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return all;
}

async function expectedPeople(schedule: Schedule): Promise<Person[]> {
  const { subject } = schedule;
  if (subject.type === 'group') return listGroupMembers(subject.id);
  return [{ id: subject.id, external_id: subject.external_id ?? '', full_name: subject.name }];
}

export function ScheduleUsagePage() {
  const { id = '' } = useParams<{ id: string }>();
  const { data: schedule, isError, error } = useQuery({ queryKey: ['schedules', id], queryFn: () => getSchedule(id) });
  if (isError) return <Notice tone="danger">{errorMessage(error)}</Notice>;
  if (!schedule) return <Notice tone="info">Đang tải…</Notice>;
  return <Usage schedule={schedule} />;
}

function Usage({ schedule }: { schedule: Schedule }) {
  const back = (useLocation().state as { back?: string } | null)?.back ?? '/schedules';
  const [params, setParams] = useSearchParams();
  const now = useNow();
  const today = todayLocal(new Date(now));
  const asked = params.get('date');
  const date = isDate(asked)
    ? asked
    : occursOn(schedule, today)
      ? today
      : (nextOccurrence(schedule, today, -1) ?? nextOccurrence(schedule, today, 1) ?? today);
  const { from, to } = windowOf(schedule, date);
  const started = Date.parse(from) <= now;
  const running = started && now < Date.parse(to);

  const people = useQuery({
    queryKey: ['schedule-people', schedule.subject.type, schedule.subject.id],
    queryFn: () => expectedPeople(schedule),
  });
  const sessions = useQuery({
    queryKey: ['sessions', 'during', schedule.id, schedule.updated_at, date],
    queryFn: () => sessionsDuring(schedule, date),
    enabled: started,
    refetchInterval: running ? 10_000 : false,
  });
  const workstations = useQuery({ queryKey: ['workstations'], queryFn: () => listWorkstations(), refetchInterval: running ? 10_000 : false });

  const show = (day: string) => setParams({ date: day }, { replace: true, state: { back } });
  const previous = nextOccurrence(schedule, date, -1);
  const next = nextOccurrence(schedule, date, 1);
  const rows = people.data && sessions.data ? usageRows(people.data, sessions.data) : null;
  const came = rows ? new Set(rows.expected.filter((r) => r.session).map((r) => r.person.id)).size : 0;
  const offline = (workstations.data ?? []).filter(
    (w) =>
      w.status !== 'disabled' &&
      w.connectivity === 'offline' &&
      (schedule.target.type === 'zone' ? w.zone?.id === schedule.target.id : w.id === schedule.target.id),
  );
  const failed = [people, sessions].find((q) => q.isError);
  const dayLabel = DAYS.find((d) => d.day === dayOfWeek(date))!.label;

  const exportCsv = () => {
    if (!rows) return;
    const line = (r: UsageRow, group: string) => [
      r.person.external_id,
      r.person.full_name,
      group,
      r.session?.workstation.mqtt_identity ?? '',
      r.session ? clock(r.session.started_at, date) : '',
      r.session?.ended_at ? clock(r.session.ended_at, date) : '',
      r.session ? endNote(r.session, now) : 'Chưa ghi nhận',
    ];
    downloadCsv(`su-dung-may-${date}-${schedule.start_time.replace(':', '')}.csv`, [
      ['Mã', 'Họ tên', 'Thuộc lịch', 'Máy', 'Giờ vào', 'Giờ ra', 'Ghi chú'],
      ...rows.expected.map((r) => line(r, 'Có')),
      ...rows.others.map((r) => line(r, 'Không')),
    ]);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link to={back} className="text-sm text-accent hover:underline">
          ← {back === '/schedules' ? 'Danh sách lịch' : back === '/' ? 'Tổng quan' : 'Lịch tuần'}
        </Link>
        <PageHeader
          title={`Ai đã dùng máy: ${schedule.name}`}
          description={`${schedule.subject.name}, ${schedule.target.name}, ${schedule.start_time}–${schedule.end_time}`}
          actions={
            <Button variant="primary" disabled={!rows} onClick={exportCsv}>
              Xuất CSV
            </Button>
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={!previous} onClick={() => previous && show(previous)}>
          Buổi trước
        </Button>
        <input
          type="date"
          aria-label="Ngày"
          value={date}
          onChange={(e) => isDate(e.target.value) && show(e.target.value)}
          className={inputClass}
        />
        <Button size="sm" disabled={!next} onClick={() => next && show(next)}>
          Buổi sau
        </Button>
        <h2 className="text-base font-semibold text-ink tabular-nums">
          {dayLabel} {dayMonth(date)}
        </h2>
        {running && <StatusPill tone="info">Đang diễn ra</StatusPill>}
        {rows && (
          <p className="text-sm text-ink tabular-nums ml-auto">
            {came}/{people.data!.length} người đã vào máy
          </p>
        )}
      </div>

      {!occursOn(schedule, date) && <Notice tone="warn">Theo lịch hiện tại, ngày này không có buổi. Danh sách tính trong cùng khung giờ.</Notice>}
      {failed && <Notice tone="danger">{errorMessage(failed.error)}</Notice>}
      {!started && <Notice tone="info">Buổi này chưa bắt đầu.</Notice>}
      {started && offline.length > 0 && (
        <Notice tone="warn">
          {offline.length} máy đang offline ({offline.slice(0, 5).map((w) => w.mqtt_identity).join(', ')}
          {offline.length > 5 && ', …'}). Phiên trên các máy này có thể chưa được gửi về, danh sách sẽ tự đủ khi máy kết nối lại.
        </Notice>
      )}
      {started && !rows && !failed && <div className="py-8 text-center text-sm text-ink-muted">Đang tải…</div>}

      {rows && (
        <>
          <UsageTable rows={rows.expected} date={date} now={now} empty="Lịch này chưa có người nào" />
          {rows.others.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-base font-semibold text-ink">Người khác dùng máy trong giờ này</h2>
              <UsageTable rows={rows.others} date={date} now={now} empty="" />
            </section>
          )}
          <p className="text-xs text-ink-muted">
            Ghi theo thẻ đã quẹt, thẻ có thể cho mượn nên không thay cho điểm danh. Danh sách người lấy theo thành viên hiện tại của lịch.
          </p>
        </>
      )}
    </div>
  );
}

function UsageTable({ rows, date, now, empty }: { rows: UsageRow[]; date: string; now: number; empty: string }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Người dùng</TH>
          <TH>Máy</TH>
          <TH>Giờ vào</TH>
          <TH>Giờ ra</TH>
          <TH>Ghi chú</TH>
        </TR>
      </THead>
      <tbody>
        {rows.length === 0 && <EmptyRow colSpan={5}>{empty}</EmptyRow>}
        {rows.map(({ person, session }) => (
          <TR key={session?.id ?? person.id}>
            <TD>
              <Link to={`/users/${encodeURIComponent(person.id)}`} className="text-accent hover:underline">
                {person.full_name}
              </Link>{' '}
              <span className="text-ink-muted">({person.external_id})</span>
            </TD>
            <TD className="font-mono text-xs">{session?.workstation.mqtt_identity ?? <span className="text-ink-muted">—</span>}</TD>
            <TD className="tabular-nums">{session ? clock(session.started_at, date) : <span className="text-ink-muted">—</span>}</TD>
            <TD className="tabular-nums">{session?.ended_at ? clock(session.ended_at, date) : <span className="text-ink-muted">—</span>}</TD>
            <TD className="text-ink-muted">{session ? endNote(session, now) : 'Chưa ghi nhận'}</TD>
          </TR>
        ))}
      </tbody>
    </Table>
  );
}

/** The day is written out only when it is not the day of the list (a session left open from the evening before). */
function clock(iso: string, date: string): string {
  const day = todayLocal(new Date(iso));
  return day === date ? formatTime(iso) : `${dayMonth(day)} ${formatTime(iso)}`;
}

function endNote(session: Session, now: number): string {
  if (session.ended_at) {
    const reason = endReasonLabel(session.end_reason);
    return session.end_source === 'reported' || session.end_source === null ? reason : `${reason} (giờ ra ước lượng)`.trim();
  }
  return Date.parse(session.expires_at) > now ? 'Đang dùng' : 'Máy chưa báo giờ ra';
}
