import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { listAuditLogs, listGroupMembers, listGroups, listWorkstations, registerCard, unbindCard } from '../api/endpoints';
import type { AuditLog, GroupMember } from '../api/types';
import { Button, EmptyState, Field, inputClass, Notice, PageHeader, selectClass, StatusPill } from '../components/ui';
import { errorMessage } from '../lib/errors';
import { formatDateTime, formatTime } from '../lib/time';

const POLL_MS = 2_000;

interface Done {
  cardId: string;
  member: GroupMember;
  swipe: AuditLog;
}

/** One desk, one class: people swipe one after the other, the admin clicks the name of whoever just did. */
export function CardDeskPage() {
  const [params, setParams] = useSearchParams();
  const groupId = params.get('group_id') ?? '';
  const workstationId = params.get('workstation_id') ?? '';
  const groups = useQuery({ queryKey: ['groups'], queryFn: listGroups });
  const workstations = useQuery({ queryKey: ['workstations'], queryFn: () => listWorkstations(), refetchInterval: 5_000 });
  const machine = workstations.data?.find((w) => w.id === workstationId);
  const choose = (change: Record<string, string>) => {
    const next = { group_id: groupId, workstation_id: workstationId, ...change };
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  };
  const failed = [groups, workstations].find((q) => q.isError);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link to="/cards" className="text-sm text-accent hover:underline">
          ← Thẻ
        </Link>
        <PageHeader title="Gắn thẻ cho cả nhóm" description="Từng người quẹt thẻ ở máy đã chọn, rồi bấm tên người đó để gắn." />
      </div>
      {failed && <Notice tone="danger">{errorMessage(failed.error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2 max-w-2xl">
        <Field htmlFor="desk-group" label="Nhóm">
          <select id="desk-group" value={groupId} onChange={(e) => choose({ group_id: e.target.value })} className={`w-full ${selectClass}`}>
            <option value="">Chọn nhóm</option>
            {groups.data?.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.member_count} người)
              </option>
            ))}
          </select>
        </Field>
        <Field htmlFor="desk-machine" label="Máy để quẹt thẻ">
          <select
            id="desk-machine"
            value={workstationId}
            onChange={(e) => choose({ workstation_id: e.target.value })}
            className={`w-full ${selectClass}`}
          >
            <option value="">Chọn máy</option>
            {workstations.data
              ?.filter((w) => w.status !== 'disabled')
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.mqtt_identity}
                  {w.connectivity === 'offline' ? ' (offline)' : ''}
                </option>
              ))}
          </select>
        </Field>
      </div>
      {machine?.connectivity === 'offline' && (
        <Notice tone="warn">Máy này đang offline nên lần quẹt chưa gửi về được. Chọn máy khác hoặc chờ máy kết nối lại.</Notice>
      )}
      {groupId && workstationId && <Desk key={`${groupId} ${workstationId}`} groupId={groupId} workstationId={workstationId} />}
    </div>
  );
}

function Desk({ groupId, workstationId }: { groupId: string; workstationId: string }) {
  const queryClient = useQueryClient();
  const membersKey = ['group-members', groupId, 'desk'];
  const swipesKey = ['audit-logs', 'desk', workstationId];
  const members = useQuery({ queryKey: membersKey, queryFn: () => listGroupMembers(groupId) });
  const swipes = useQuery({
    queryKey: swipesKey,
    queryFn: () => listAuditLogs({ reason: 'unknown_card', card_unowned: true, workstation_id: workstationId, limit: 50 }),
    refetchInterval: POLL_MS,
    gcTime: 0, // the first answer after opening the desk decides which swipes are old
  });

  // Swipes that were there before the desk opened, and swipes set aside. Compared by id: the clocks of the machine and of
  // this browser may differ.
  const [hidden, setHidden] = useState<Set<string> | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (swipes.data && hidden === null) setHidden(new Set(swipes.data.items.map((s) => s.id)));
  }, [swipes.data, hidden]);

  const all = [...(swipes.data?.items ?? [])].reverse();
  const queue = hidden === null ? [] : all.filter((s) => !hidden.has(s.id));
  // The oldest waiting swipe stays selected when others arrive, so the card never changes under the admin's cursor.
  const current = queue.find((s) => s.id === picked) ?? queue[0];

  const run = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      // Names stay locked until the list is up to date: a second click must not take the next person's card.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: membersKey }),
        queryClient.invalidateQueries({ queryKey: ['audit-logs'] }),
        queryClient.invalidateQueries({ queryKey: ['cards'] }),
        queryClient.invalidateQueries({ queryKey: ['user'] }),
      ]);
      inFlight.current = false;
      setBusy(false);
    }
  };
  const assign = (member: GroupMember, swipe: AuditLog) =>
    run(async () => {
      setDone(null);
      const card = await registerCard({ from_audit_entry_id: swipe.entry_id, user_id: member.id });
      setDone({ cardId: card.id, member, swipe });
      setPicked(null);
      setFilter('');
    });
  const undo = (d: Done) =>
    run(async () => {
      await unbindCard(d.cardId);
      setDone(null);
      setPicked(d.swipe.id);
    });

  if (members.isError) return <Notice tone="danger">{errorMessage(members.error)}</Notice>;
  if (!members.data) return <div className="py-8 text-center text-sm text-ink-muted">Đang tải…</div>;
  if (members.data.length === 0) return <EmptyState title="Nhóm chưa có ai">Thêm thành viên vào nhóm trước khi gắn thẻ.</EmptyState>;

  const active = members.data.filter((m) => m.status === 'active');
  const waiting = active.filter((m) => m.card_count === 0);
  const needle = filter.trim().toLocaleLowerCase('vi');
  const shown = waiting.filter((m) => `${m.external_id} ${m.full_name}`.toLocaleLowerCase('vi').includes(needle));
  const older = hidden === null ? 0 : all.length - queue.length;

  return (
    <div className="space-y-4">
      {error && <Notice tone="danger">{error}</Notice>}
      {swipes.isError && <Notice tone="danger">Không cập nhật được các lần quẹt: {errorMessage(swipes.error)}</Notice>}
      {done && (
        <Notice tone="ok">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Đã gắn thẻ quẹt lúc {formatTime(done.swipe.occurred_at, true)} cho {done.member.full_name} ({done.member.external_id}).
            </span>
            <Button size="sm" disabled={busy} onClick={() => undo(done)}>
              Hoàn tác
            </Button>
          </div>
        </Notice>
      )}

      <section aria-labelledby="desk-swipe" className="bg-surface border border-line rounded p-4 space-y-3">
        <h2 id="desk-swipe" className="text-base font-semibold text-ink">
          Thẻ vừa quẹt
        </h2>
        <div aria-live="polite" className="text-sm">
          {current ? (
            <div className="flex flex-wrap items-center gap-3">
              <StatusPill tone="info">Chờ gắn</StatusPill>
              <span className="tabular-nums">Quẹt lúc {formatTime(current.occurred_at, true)}. Bấm tên người vừa quẹt ở bên dưới.</span>
              <Button size="sm" disabled={busy} onClick={() => setHidden(new Set([...(hidden ?? []), current.id]))}>
                Bỏ qua thẻ này
              </Button>
            </div>
          ) : (
            <p className="text-ink-muted">Đang chờ người tiếp theo quẹt thẻ. Thẻ đã có chủ sẽ không hiện ở đây.</p>
          )}
        </div>
        {queue.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-muted">Đang chờ {queue.length} lần quẹt:</span>
            {queue.map((s) => (
              <Button
                key={s.id}
                size="sm"
                variant={s.id === current?.id ? 'primary' : 'secondary'}
                aria-pressed={s.id === current?.id}
                disabled={busy}
                onClick={() => setPicked(s.id)}
              >
                {formatTime(s.occurred_at, true)}
              </Button>
            ))}
          </div>
        )}
        {older > 0 && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
            {older} lần quẹt cũ hoặc đã bỏ qua, gần nhất lúc {formatDateTime(all.filter((s) => hidden?.has(s.id)).at(-1)!.occurred_at)}.
            <Button size="sm" variant="quiet" disabled={busy} onClick={() => setHidden(new Set())}>
              Hiện lại
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby="desk-people" className="bg-surface border border-line rounded p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="desk-people" className="text-base font-semibold text-ink">
            Chưa có thẻ{' '}
            <span className="text-sm font-normal text-ink-muted tabular-nums">
              ({active.length - waiting.length}/{active.length} người đã có thẻ)
            </span>
          </h2>
          <input
            type="search"
            aria-label="Lọc theo tên hoặc mã"
            placeholder="Lọc theo tên hoặc mã"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className={inputClass}
          />
        </div>
        {waiting.length === 0 ? (
          <p className="text-sm text-ink-muted">Cả nhóm đã có thẻ.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-ink-muted">Không có ai khớp.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
            {shown.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  disabled={!current || busy}
                  onClick={() => current && assign(m, current)}
                  className="w-full h-full rounded border border-control bg-surface px-3 py-2 text-left hover:border-accent hover:bg-accent-tint disabled:border-line disabled:hover:bg-surface disabled:cursor-not-allowed"
                >
                  <span className="block text-sm font-medium text-ink">{m.full_name}</span>
                  <span className="block text-xs text-ink-muted">{m.external_id}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
