import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { changeMyPassword, createAdmin, getHealth, listAdmins, setAdminEnabled } from '../api/endpoints';
import { ApiError } from '../api/client';
import type { AdminAccount, SystemHealth } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { SystemNotices } from '../components/SystemNotices';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Field,
  fieldDescribedBy,
  inputClass,
  Notice,
  PageHeader,
  StatusPill,
  Table,
  TD,
  TH,
  THead,
  TR,
} from '../components/ui';
import { errorMessage } from '../lib/errors';
import { formatDateTime } from '../lib/time';

// The server's rule (admin-accounts.ts); it checks again.
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;
const PASSWORD_HINT = `Từ ${PASSWORD_MIN} đến ${PASSWORD_MAX} ký tự.`;
// observability.md: more pending changes than this means the worker is stuck.
const BACKLOG_WARN = 100;

const passwordError = (value: string): string | undefined =>
  value.length > 0 && (value.length < PASSWORD_MIN || value.length > PASSWORD_MAX) ? `Mật khẩu cần từ ${PASSWORD_MIN} đến ${PASSWORD_MAX} ký tự.` : undefined;

export function SystemPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Hệ thống" description="Tình trạng máy chủ và tài khoản quản trị" />
      <ServerStatus />
      <Admins />
      <MyPassword />
    </div>
  );
}

function Section({ id, title, actions, children }: { id: string; title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="bg-surface border border-line rounded p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-base font-semibold text-ink">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function ServerStatus() {
  const health = useQuery({ queryKey: ['health'], queryFn: getHealth, refetchInterval: 10_000 });
  return (
    <Section id="server-title" title="Máy chủ">
      <SystemNotices health={health.isError ? undefined : health.data} unreachable={health.isError} />
      {health.isLoading && <p className="text-sm text-ink-muted">Đang tải…</p>}
      {health.data && !health.isError && <HealthRows health={health.data} />}
    </Section>
  );
}

function HealthRows({ health: h }: { health: SystemHealth }) {
  const backlog = h.outbox_backlog;
  return (
    <dl className="grid grid-cols-1 sm:grid-cols-[220px_1fr] gap-x-4 gap-y-2 text-sm">
      <dt className="text-ink-muted">Cơ sở dữ liệu</dt>
      <dd>
        <StatusPill tone={h.db === 'ok' ? 'ok' : 'danger'}>{h.db === 'ok' ? 'Hoạt động' : 'Không trả lời'}</StatusPill>
      </dd>
      <dt className="text-ink-muted">Kết nối tới broker MQTT</dt>
      <dd>
        <StatusPill tone={{ ok: 'ok', down: 'danger', disabled: 'neutral' }[h.mqtt] as 'ok' | 'danger' | 'neutral'}>
          {{ ok: 'Hoạt động', down: 'Mất kết nối', disabled: 'Không cấu hình' }[h.mqtt]}
        </StatusPill>
      </dd>
      <dt className="text-ink-muted">Dữ liệu gửi cho các máy</dt>
      <dd>
        {h.warnings.includes('snapshot_build_failed') ? (
          <>
            <StatusPill tone="danger">Có máy chưa tạo được dữ liệu mới</StatusPill>{' '}
            <Link to="/" className="ml-2 text-accent hover:underline">
              Xem máy nào
            </Link>
          </>
        ) : (
          <StatusPill tone="ok">Hoạt động</StatusPill>
        )}
      </dd>
      <dt className="text-ink-muted">Thay đổi đang chờ xử lý</dt>
      <dd className="tabular-nums">
        {backlog === null ? 'Không đọc được' : backlog}
        {backlog !== null && backlog > BACKLOG_WARN && <span className="ml-2 text-warn">Nhiều bất thường, xem log của dịch vụ nfc-server.</span>}
      </dd>
      <dt className="text-ink-muted">Hạn danh sách thu hồi chứng chỉ</dt>
      <dd className="tabular-nums">{h.crl_next_update ? formatDateTime(h.crl_next_update) : 'Chưa tạo'}</dd>
      <dt className="text-ink-muted">Phiên bản</dt>
      <dd className="font-mono text-xs leading-5">{h.version}</dd>
    </dl>
  );
}

function Admins() {
  const { admin: me } = useAuth();
  const queryClient = useQueryClient();
  const admins = useQuery({ queryKey: ['admins'], queryFn: listAdmins });
  const [adding, setAdding] = useState(false);
  const [toDisable, setToDisable] = useState<AdminAccount | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = () => queryClient.invalidateQueries({ queryKey: ['admins'] });

  const enable = async (account: AdminAccount) => {
    setError(null);
    setEnabling(true);
    try {
      await setAdminEnabled(account.id, true);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setEnabling(false);
    }
  };

  return (
    <Section
      id="admins-title"
      title="Tài khoản quản trị"
      actions={
        <Button size="sm" onClick={() => setAdding(true)}>
          Thêm tài khoản
        </Button>
      }
    >
      <p className="text-sm text-ink-muted">
        Mọi tài khoản có quyền như nhau. Nên có ít nhất hai tài khoản: người quên mật khẩu không tự lấy lại được, cần người khác tạo tài khoản mới.
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      {admins.isError && <Notice tone="danger">{errorMessage(admins.error)}</Notice>}
      {admins.isLoading && <p className="text-sm text-ink-muted">Đang tải…</p>}
      {admins.data && (
        <Table>
          <THead>
            <TR>
              <TH>Tên đăng nhập</TH>
              <TH>Tên hiển thị</TH>
              <TH>Ngày tạo</TH>
              <TH>Trạng thái</TH>
              <TH className="text-right">Thao tác</TH>
            </TR>
          </THead>
          <tbody>
            {admins.data.map((a) => (
              <TR key={a.id}>
                <TD className="font-medium">
                  {a.username}
                  {a.id === me?.id && <span className="font-normal text-ink-muted"> (bạn)</span>}
                </TD>
                <TD>{a.display_name}</TD>
                <TD className="text-ink-muted tabular-nums">{formatDateTime(a.created_at)}</TD>
                <TD>
                  <StatusPill tone={a.status === 'active' ? 'ok' : 'neutral'}>{a.status === 'active' ? 'Đang hoạt động' : 'Đã vô hiệu hóa'}</StatusPill>
                </TD>
                <TD className="text-right">
                  {a.status === 'disabled' && (
                    <Button size="sm" onClick={() => enable(a)} disabled={enabling}>
                      Kích hoạt lại
                    </Button>
                  )}
                  {/* Disabling yourself would sign you out at once, with no way back in. */}
                  {a.status === 'active' && a.id !== me?.id && (
                    <Button size="sm" onClick={() => setToDisable(a)}>
                      Vô hiệu hóa
                    </Button>
                  )}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {adding && <AddAdminDialog onClose={() => setAdding(false)} onAdded={reload} />}
      <ConfirmDialog
        open={toDisable !== null}
        title={`Vô hiệu hóa tài khoản ${toDisable?.username ?? ''}?`}
        message={`${toDisable?.display_name ?? ''} bị đăng xuất ngay và không đăng nhập lại được cho tới khi tài khoản được kích hoạt lại.`}
        confirmLabel="Vô hiệu hóa"
        tone="danger"
        onConfirm={async () => {
          await setAdminEnabled(toDisable!.id, false);
          await reload();
          setToDisable(null);
        }}
        onCancel={() => setToDisable(null)}
      />
    </Section>
  );
}

function AddAdminDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => Promise<void> }) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = passwordError(password);
  const ready = username.trim() !== '' && displayName.trim() !== '' && password !== '' && !invalid;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await createAdmin({ username: username.trim(), display_name: displayName.trim(), password });
      await onAdded();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'DUPLICATE' ? 'Tên đăng nhập này đã có.' : errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={saving ? () => {} : onClose}
      title="Thêm tài khoản quản trị"
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Hủy
          </Button>
          <Button type="submit" form="add-admin" variant="primary" disabled={!ready} loading={saving}>
            Thêm
          </Button>
        </>
      }
    >
      <form id="add-admin" onSubmit={submit} className="space-y-4">
        {error && <Notice tone="danger">{error}</Notice>}
        <Field label="Tên đăng nhập" htmlFor="admin-username">
          <input
            id="admin-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            maxLength={64}
            autoComplete="off"
            className={`w-full ${inputClass}`}
          />
        </Field>
        <Field label="Tên hiển thị" htmlFor="admin-display-name">
          <input
            id="admin-display-name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={255}
            autoComplete="off"
            className={`w-full ${inputClass}`}
          />
        </Field>
        <Field label="Mật khẩu ban đầu" htmlFor="admin-password" hint={`${PASSWORD_HINT} Người nhận nên đổi lại ở trang này.`} error={invalid}>
          <input
            id="admin-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            aria-describedby={fieldDescribedBy('admin-password', { hint: true, error: invalid })}
            className={`w-full ${inputClass}`}
          />
        </Field>
      </form>
    </Dialog>
  );
}

function MyPassword() {
  const { admin } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [wrongCurrent, setWrongCurrent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = passwordError(next);
  const mismatch = repeat.length > 0 && repeat !== next ? 'Hai lần nhập không giống nhau.' : undefined;
  const ready = current !== '' && next !== '' && !invalid && repeat === next;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setDone(false);
    setError(null);
    setWrongCurrent(false);
    try {
      await changeMyPassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setDone(true);
    } catch (err) {
      const fields = err instanceof ApiError && Array.isArray(err.details) ? (err.details as { field?: string }[]) : [];
      if (fields.some((d) => d.field === 'current_password')) setWrongCurrent(true);
      else setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const wrong = wrongCurrent ? 'Mật khẩu hiện tại không đúng.' : undefined;
  return (
    <Section id="password-title" title="Mật khẩu của bạn">
      <form onSubmit={submit} className="space-y-4 max-w-sm">
        {/* Lets a password manager know which account this is. */}
        <input type="text" value={admin?.username ?? ''} autoComplete="username" readOnly hidden />
        <Field label="Mật khẩu hiện tại" htmlFor="password-current" error={wrong}>
          <input
            id="password-current"
            type="password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
              setWrongCurrent(false);
            }}
            maxLength={PASSWORD_MAX}
            autoComplete="current-password"
            aria-describedby={fieldDescribedBy('password-current', { error: wrong })}
            className={`w-full ${inputClass}`}
          />
        </Field>
        <Field label="Mật khẩu mới" htmlFor="password-new" hint={PASSWORD_HINT} error={invalid}>
          <input
            id="password-new"
            type="password"
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              setDone(false);
            }}
            autoComplete="new-password"
            aria-describedby={fieldDescribedBy('password-new', { hint: true, error: invalid })}
            className={`w-full ${inputClass}`}
          />
        </Field>
        <Field label="Nhập lại mật khẩu mới" htmlFor="password-repeat" error={mismatch}>
          <input
            id="password-repeat"
            type="password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            autoComplete="new-password"
            aria-describedby={fieldDescribedBy('password-repeat', { error: mismatch })}
            className={`w-full ${inputClass}`}
          />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        {done && <Notice tone="ok">Đã đổi mật khẩu.</Notice>}
        <Button type="submit" variant="primary" disabled={!ready} loading={saving}>
          Đổi mật khẩu
        </Button>
        <p className="text-xs text-ink-muted">Trình duyệt khác đang đăng nhập bằng tài khoản này vẫn dùng được tới khi hết phiên, tối đa 8 giờ.</p>
      </form>
    </Section>
  );
}
