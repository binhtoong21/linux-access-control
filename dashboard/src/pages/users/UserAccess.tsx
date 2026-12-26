import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { listAuditLogs, listSchedules, listWorkstations } from '../../api/endpoints';
import type { Schedule, UserDetail } from '../../api/types';
import { accessNow, scheduleState, swipeHint, type Access, type ScheduleState } from '../../lib/access';
import { errorMessage } from '../../lib/errors';
import { outcomeLabel, reasonLabel } from '../../lib/labels';
import { DAYS, formatDays, formatValidity, todayLocal } from '../../lib/schedule';
import { formatDateTime } from '../../lib/time';
import { useNow } from '../../lib/useNow';
import { dayMonth, dayOfWeek } from '../../lib/week';
import { EmptyRow, Notice, StatusPill, Table, TD, TH, THead, TR } from '../../components/ui';

const SWIPES_SHOWN = 5;
const LIVE_MS = 5_000;

const STATES: Record<ScheduleState, { label: string; tone: 'ok' | 'info' | 'neutral' | 'warn' }> = {
  running: { label: 'Đang diễn ra', tone: 'ok' },
  enabled: { label: 'Đang bật', tone: 'info' },
  upcoming: { label: 'Chưa bắt đầu', tone: 'neutral' },
  disabled: { label: 'Đang tắt', tone: 'warn' },
  ended: { label: 'Đã hết hạn', tone: 'neutral' },
};
const STATE_ORDER = Object.keys(STATES) as ScheduleState[];

const OUTCOME_TONES: Record<string, 'ok' | 'info' | 'danger'> = { granted: 'ok', noop: 'info' };

/** Answers "why can this person not log in": what they are allowed now, by which schedules, and how the last swipes went. */
export function UserAccess({ user }: { user: UserDetail }) {
  const now = useNow(15_000);
  const schedules = useQuery({ queryKey: ['schedules', { user_id: user.id }], queryFn: () => listSchedules({ user_id: user.id }) });
  const swipes = useQuery({
    queryKey: ['audit-logs', { user_id: user.id, limit: SWIPES_SHOWN }],
    queryFn: () => listAuditLogs({ user_id: user.id, limit: SWIPES_SHOWN }),
    refetchInterval: LIVE_MS,
  });
  const workstations = useQuery({ queryKey: ['workstations'], queryFn: () => listWorkstations(), refetchInterval: LIVE_MS });

  const rows = (schedules.data ?? [])
    .map((schedule) => ({ schedule, state: scheduleState(schedule, now) }))
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
  const today = todayLocal(new Date(now));

  return (
    <>
      <section aria-labelledby="access-title" className="bg-surface border border-line rounded p-6 space-y-4">
        <h2 id="access-title" className="text-base font-semibold text-ink">
          Quyền vào máy
        </h2>
        {schedules.isError && <Notice tone="danger">{errorMessage(schedules.error)}</Notice>}
        {schedules.isLoading && <p className="text-sm text-ink-muted">Đang tải…</p>}
        {schedules.data && (
          <>
            <AccessSummary access={accessNow(user, schedules.data, now)} today={today} />
            <Table>
              <THead>
                <TR>
                  <TH>Lịch</TH>
                  <TH>Áp dụng qua</TH>
                  <TH>Ở đâu</TH>
                  <TH>Khi nào</TH>
                  <TH>Trạng thái</TH>
                </TR>
              </THead>
              <tbody>
                {rows.length === 0 ? (
                  <EmptyRow colSpan={5}>Chưa có lịch nào cho người này hoặc nhóm của họ</EmptyRow>
                ) : (
                  rows.map(({ schedule: s, state }) => (
                    <TR key={s.id}>
                      <TD>
                        <Link to={`/schedules/${encodeURIComponent(s.id)}/edit`} className="text-accent hover:underline">
                          {s.name}
                        </Link>
                      </TD>
                      <TD>
                        {s.subject.type === 'group' ? (
                          <Link to={`/groups/${encodeURIComponent(s.subject.id)}`} className="text-accent hover:underline">
                            {s.subject.name}
                          </Link>
                        ) : (
                          'Riêng người này'
                        )}
                      </TD>
                      <TD>
                        <TargetName schedule={s} />
                      </TD>
                      <TD>
                        <div className="tabular-nums">
                          {formatDays(s.days_of_week)}, {s.start_time}–{s.end_time}
                        </div>
                        <div className="text-xs text-ink-muted">{formatValidity(s.valid_from, s.valid_to)}</div>
                      </TD>
                      <TD>
                        <StatusPill tone={STATES[state].tone}>{STATES[state].label}</StatusPill>
                      </TD>
                    </TR>
                  ))
                )}
              </tbody>
            </Table>
          </>
        )}
      </section>

      <section aria-labelledby="swipes-title" className="bg-surface border border-line rounded p-6 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="swipes-title" className="text-base font-semibold text-ink">
            Quẹt thẻ gần đây
          </h2>
          <Link to={`/history?user_id=${encodeURIComponent(user.id)}`} className="text-sm text-accent hover:underline">
            Xem tất cả
          </Link>
        </div>
        {swipes.isError && <Notice tone="danger">{errorMessage(swipes.error)}</Notice>}
        {swipes.isLoading && <p className="text-sm text-ink-muted">Đang tải…</p>}
        {swipes.data && (
          <Table>
            <THead>
              <TR>
                <TH>Thời điểm</TH>
                <TH>Máy</TH>
                <TH>Kết quả</TH>
                <TH>Lý do</TH>
              </TR>
            </THead>
            <tbody>
              {swipes.data.items.length === 0 ? (
                <EmptyRow colSpan={4}>Chưa có lần quẹt nào được gửi về</EmptyRow>
              ) : (
                swipes.data.items.map((log) => {
                  const machine = workstations.data?.find((w) => w.id === log.workstation?.id);
                  const hint = schedules.data ? swipeHint(log, user, schedules.data, machine) : null;
                  const behind = log.outcome === 'denied' && machine && machine.status !== 'disabled' && machine.sync.state !== 'in_sync';
                  return (
                    <TR key={log.id}>
                      <TD className="whitespace-nowrap tabular-nums">{formatDateTime(log.occurred_at)}</TD>
                      <TD className="whitespace-nowrap font-mono text-xs">
                        {log.workstation ? (
                          <Link to={`/workstations/${encodeURIComponent(log.workstation.id)}`} className="text-accent hover:underline">
                            {log.workstation.mqtt_identity}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </TD>
                      <TD className="whitespace-nowrap">
                        <StatusPill tone={OUTCOME_TONES[log.outcome] ?? 'danger'}>{outcomeLabel(log.outcome)}</StatusPill>
                      </TD>
                      <TD>
                        {reasonLabel(log.reason, log.detail, log.user !== null)}
                        {hint && <div className="text-xs text-ink-muted">{hint}</div>}
                        {behind && <div className="text-xs text-warn">Máy này chưa nhận thay đổi mới nhất về lịch và thẻ.</div>}
                      </TD>
                    </TR>
                  );
                })
              )}
            </tbody>
          </Table>
        )}
        <p className="text-xs text-ink-muted">
          Lần quẹt ở máy đang offline chỉ hiện khi máy kết nối lại. Thẻ quẹt trước khi gắn cho người này không nằm ở đây.
        </p>
      </section>
    </>
  );
}

function TargetName({ schedule: s }: { schedule: Schedule }) {
  return s.target.type === 'workstation' ? <span className="font-mono text-xs">{s.target.name}</span> : <>{s.target.name}</>;
}

function Windows({ schedules }: { schedules: Schedule[] }) {
  return (
    <ul>
      {schedules.map((s) => (
        <li key={s.id} className="tabular-nums">
          <TargetName schedule={s} />, {s.start_time}–{s.end_time} ({s.name})
        </li>
      ))}
    </ul>
  );
}

function AccessSummary({ access: { blockers, running, next }, today }: { access: Access; today: string }) {
  if (blockers.length > 0) {
    return (
      <Notice tone="danger" title="Hiện không vào được máy nào">
        <ul>
          {blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </Notice>
    );
  }
  if (running.length > 0) {
    return (
      <Notice tone="ok" title="Lúc này được vào">
        <Windows schedules={running} />
      </Notice>
    );
  }
  const day = next && (next.date === today ? 'hôm nay' : `${DAYS.find((d) => d.day === dayOfWeek(next.date))!.label} ${dayMonth(next.date)}`);
  return (
    <Notice tone="info" title="Lúc này ngoài giờ của mọi lịch">
      {next ? (
        <>
          Lần tới, {day}:
          <Windows schedules={next.schedules} />
        </>
      ) : (
        'Không còn buổi nào sắp tới.'
      )}
    </Notice>
  );
}
