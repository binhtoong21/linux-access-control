import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getHealth, listEnrollmentRequests, listSchedules, listWorkstations, listZones } from '../api/endpoints';
import type { Schedule, SystemHealth, WorkstationSummary } from '../api/types';
import { attentionItems } from '../lib/attention';
import { errorMessage } from '../lib/errors';
import { todayLocal } from '../lib/schedule';
import { formatDateTime, formatTime, readiness } from '../lib/time';
import { useNow } from '../lib/useNow';
import { dayMonth, minutesNow, occursOn, schedulesOfZone, toMinutes } from '../lib/week';
import { EmptyState, Notice, PageHeader, StatusPill } from '../components/ui';

const LIVE_MS = 5_000;
const SLOW_MS = 30_000;
const NAMES_SHOWN = 6;

export function OverviewPage() {
  const now = useNow(15_000);
  const workstations = useQuery({ queryKey: ['workstations'], queryFn: () => listWorkstations(), refetchInterval: LIVE_MS });
  const zones = useQuery({ queryKey: ['zones'], queryFn: listZones, refetchInterval: SLOW_MS });
  const schedules = useQuery({
    queryKey: ['schedules', { status: 'enabled' }],
    queryFn: () => listSchedules({ status: 'enabled' }),
    refetchInterval: SLOW_MS,
  });
  const pending = useQuery({ queryKey: ['enrollment-requests', 'pending'], queryFn: () => listEnrollmentRequests('pending'), refetchInterval: SLOW_MS });
  const health = useQuery({ queryKey: ['health'], queryFn: getHealth, refetchInterval: SLOW_MS });

  const machines = (workstations.data ?? []).filter((w) => w.status !== 'disabled');
  const items = attentionItems(machines, now);
  const pendingCount = pending.data?.length ?? 0;
  const failed = [workstations, zones, schedules, pending].find((q) => q.isError);
  const loaded = workstations.data && zones.data && schedules.data;
  const unassigned = machines.filter((w) => w.zone === null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Tổng quan"
        description={
          workstations.data
            ? `${machines.filter((w) => w.connectivity === 'online').length}/${machines.length} máy online, ${machines.filter((w) => w.current_session).length} máy đang có người dùng.`
            : 'Tình trạng các phòng lúc này.'
        }
      />

      <SystemNotices health={health.data} unreachable={health.isError} />
      {failed && (
        <Notice tone="danger">
          {errorMessage(failed.error)}
          {loaded && ' Số liệu bên dưới có thể đã cũ.'}
        </Notice>
      )}
      {!loaded && !failed && <div className="py-8 text-center text-sm text-ink-muted">Đang tải…</div>}

      {loaded && (
        <>
          <section aria-labelledby="attention-title" className="bg-surface border border-line rounded">
            <h2 id="attention-title" className="px-4 py-3 text-base font-semibold text-ink border-b border-line">
              Cần xử lý
            </h2>
            {items.length === 0 && pendingCount === 0 ? (
              <p className="px-4 py-3 text-sm text-ink-muted">Không có việc nào.</p>
            ) : (
              <ul>
                {pendingCount > 0 && (
                  <li className="px-4 py-2.5 border-b border-line last:border-b-0 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <StatusPill tone="info">Máy chờ duyệt</StatusPill>
                    <Link to="/enrollment" className="text-accent hover:underline">
                      {pendingCount} yêu cầu
                    </Link>
                  </li>
                )}
                {items.map((item) => (
                  <li key={item.key} className="px-4 py-2.5 border-b border-line last:border-b-0 text-sm">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <StatusPill tone={item.tone}>{item.label}</StatusPill>
                      {item.workstations.slice(0, NAMES_SHOWN).map((w) => (
                        <Link
                          key={w.id}
                          to={item.issues ? `/issues?workstation_id=${encodeURIComponent(w.id)}` : `/workstations/${encodeURIComponent(w.id)}`}
                          className="font-mono text-accent hover:underline"
                        >
                          {w.mqtt_identity}
                        </Link>
                      ))}
                      {item.workstations.length > NAMES_SHOWN && (
                        <span className="text-ink-muted">và {item.workstations.length - NAMES_SHOWN} máy khác</span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">{item.hint}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {zones.data!.length === 0 && machines.length === 0 && (
            <EmptyState title="Chưa có phòng và máy nào">Tạo zone trước, sau đó duyệt các máy gửi yêu cầu đăng ký.</EmptyState>
          )}
          {zones.data!.map((zone) => {
            const inZone = machines.filter((w) => w.zone?.id === zone.id);
            return (
              <Room
                key={zone.id}
                name={zone.name}
                zoneId={zone.id}
                machines={inZone}
                schedules={schedulesOfZone(schedules.data!, zone.id, new Set(inZone.map((w) => w.id)))}
                now={now}
              />
            );
          })}
          {unassigned.length > 0 && <Room name="Chưa xếp zone" machines={unassigned} schedules={[]} now={now} />}
        </>
      )}
    </div>
  );
}

function SystemNotices({ health, unreachable }: { health?: SystemHealth; unreachable: boolean }) {
  if (unreachable) {
    return <Notice tone="danger">Máy chủ hoặc cơ sở dữ liệu không trả lời. Các máy vẫn nhận thẻ theo dữ liệu đã có.</Notice>;
  }
  if (!health) return null;
  return (
    <>
      {health.mqtt === 'down' && (
        <Notice tone="danger" title="Máy chủ mất kết nối với broker">
          Các máy sẽ lần lượt hiện Offline dù vẫn đang chạy, và chưa nhận được thay đổi mới. Máy vẫn nhận thẻ theo dữ liệu đã có. Kiểm tra dịch
          vụ <code className="font-mono text-xs">mosquitto</code> trên máy chủ.
        </Notice>
      )}
      {health.warnings.includes('crl_expiring') && (
        <Notice tone="warn" title="Danh sách thu hồi chứng chỉ sắp hết hạn">
          Hạn {formatDateTime(health.crl_next_update)}. Quá hạn thì broker từ chối mọi máy. Khởi động lại dịch vụ{' '}
          <code className="font-mono text-xs">nfc-server</code> để tạo lại.
        </Notice>
      )}
    </>
  );
}

function Room({
  name,
  zoneId,
  machines,
  schedules,
  now,
}: {
  name: string;
  zoneId?: string;
  machines: WorkstationSummary[];
  schedules: Schedule[];
  now: number;
}) {
  const today = todayLocal(new Date(now));
  const minute = minutesNow(now);
  const todays = schedules.filter((s) => occursOn(s, today)).sort((a, b) => a.start_time.localeCompare(b.start_time));
  const running = todays.filter((s) => toMinutes(s.start_time) <= minute && minute < toMinutes(s.end_time));
  const later = todays.filter((s) => toMinutes(s.start_time) > minute);
  const next = later.filter((s) => s.start_time === later[0].start_time);

  return (
    <section aria-label={name} className="bg-surface border border-line rounded">
      <div className="px-4 py-3 border-b border-line flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-ink">{name}</h2>
        <div className="text-sm text-ink-muted tabular-nums">
          {machines.filter((w) => w.connectivity === 'online').length}/{machines.length} online,{' '}
          {machines.filter((w) => w.current_session).length} đang dùng
          {zoneId && (
            <>
              <Link to={`/workstations?zone_id=${encodeURIComponent(zoneId)}`} className="ml-4 text-accent hover:underline">
                Danh sách máy
              </Link>
              <Link to={`/schedules?view=week&zone_id=${encodeURIComponent(zoneId)}`} className="ml-4 text-accent hover:underline">
                Lịch tuần
              </Link>
            </>
          )}
        </div>
      </div>
      {zoneId && (
        <dl className="px-4 py-3 border-b border-line text-sm grid grid-cols-[96px_1fr] gap-y-1">
          <dt className="text-ink-muted">Đang diễn ra</dt>
          <dd>
            <ScheduleLine schedules={running} empty="Không có lịch" running />
          </dd>
          <dt className="text-ink-muted">Tiếp theo</dt>
          <dd>
            <ScheduleLine schedules={next} empty="Hôm nay không còn lịch nào" />
          </dd>
        </dl>
      )}
      {machines.length === 0 ? (
        <p className="px-4 py-3 text-sm text-ink-muted">Chưa có máy trong zone này.</p>
      ) : (
        <ul className="p-4 grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-2">
          {machines.map((w) => (
            <MachineTile key={w.id} workstation={w} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ScheduleLine({ schedules, empty, running = false }: { schedules: Schedule[]; empty: string; running?: boolean }) {
  if (schedules.length === 0) return <span className="text-ink-muted">{empty}</span>;
  return (
    <ul>
      {schedules.map((s) => (
        <li key={s.id}>
          <span className="tabular-nums">
            {s.start_time}–{s.end_time}
          </span>{' '}
          <Link to={`/schedules/${encodeURIComponent(s.id)}/edit`} className="text-accent hover:underline">
            {s.name}
          </Link>
          <span className="text-ink-muted">
            {' '}
            ({s.subject.name}
            {s.target.type === 'workstation' && `, chỉ máy ${s.target.name}`})
          </span>
          {running && (
            <Link to={`/schedules/${encodeURIComponent(s.id)}/usage`} state={{ back: '/' }} className="ml-3 text-accent hover:underline">
              Ai đã vào
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

function MachineTile({ workstation: w, now }: { workstation: WorkstationSummary; now: number }) {
  const state = readiness(w, now);
  const refuses = state === 'lease_expired' || state === 'no_data' || state === 'clock_invalid';
  const offline = w.connectivity === 'offline';
  const session = w.current_session;
  const overdue = session !== null && new Date(session.expires_at).getTime() < now;
  const expiryDay = session ? todayLocal(new Date(session.expires_at)) : '';
  const sameDay = expiryDay === todayLocal(new Date(now));
  const border = refuses || overdue ? 'border-danger' : session ? 'border-accent' : 'border-line';
  const background = session && !offline ? 'bg-accent-tint' : offline ? 'bg-canvas' : 'bg-surface';

  return (
    <li>
      <Link
        to={`/workstations/${encodeURIComponent(w.id)}`}
        title={session ? `${session.user.external_id} — ${session.user.full_name}` : undefined}
        className={`block h-full rounded border ${border} ${background} px-2.5 py-1.5 hover:border-accent`}
      >
        <div className="font-mono text-xs text-ink-muted truncate">{w.mqtt_identity}</div>
        <div className={`text-sm truncate ${session ? 'text-ink font-medium' : 'text-ink-muted'}`}>
          {session ? session.user.full_name : refuses ? 'Không nhận thẻ' : offline ? 'Offline' : 'Trống'}
        </div>
        <div className={`text-xs truncate ${refuses || overdue ? 'text-danger' : 'text-ink-muted'}`}>
          {session
            ? `${overdue ? 'quá giờ từ' : 'đến'} ${sameDay ? '' : `${dayMonth(expiryDay)} `}${formatTime(session.expires_at)}${offline ? ', offline' : ''}`
            : refuses
              ? { lease_expired: 'Hết hạn tin cậy', no_data: 'Chưa có dữ liệu', clock_invalid: 'Đồng hồ sai' }[state as 'lease_expired']
              : offline
                ? state === 'offline_ok'
                  ? 'Còn dữ liệu'
                  : 'Không rõ hạn dữ liệu'
                : ' '}
        </div>
      </Link>
    </li>
  );
}
