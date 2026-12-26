import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../auth/AuthProvider';
import { SystemPage } from './SystemPage';

const ADMINS = [
  { id: 'me', username: 'binh', display_name: 'Bình', status: 'active', created_at: '2026-11-13T02:00:00Z' },
  { id: 'b', username: 'truc', display_name: 'Trực phòng máy', status: 'active', created_at: '2026-11-13T02:00:00Z' },
  { id: 'c', username: 'cu', display_name: 'Cũ', status: 'disabled', created_at: '2026-11-13T02:00:00Z' },
];
const HEALTH = { status: 'ok', version: '0.1.0', db: 'ok', mqtt: 'ok', outbox_backlog: 0, crl_next_update: '2036-11-09T00:00:00Z', warnings: [] };

function show(options: { health?: object | null; write?: (path: string, body: any) => [number, unknown] } = {}) {
  const calls: { path: string; body: any }[] = [];
  const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const path = url.replace('/api/v1', '');
      if (init?.method === 'POST') {
        const body = init.body ? JSON.parse(init.body as string) : undefined;
        calls.push({ path, body });
        return reply(...(options.write?.(path, body) ?? ([200, {}] as [number, unknown])));
      }
      if (path === '/auth/me') return reply(200, ADMINS[0]);
      if (path === '/admins') return reply(200, ADMINS);
      if (path === '/system/health') return options.health === null ? reply(503, {}) : reply(200, { ...HEALTH, ...options.health });
      return Promise.reject(new Error(`Unhandled URL: ${url}`));
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthProvider>
        <MemoryRouter>
          <SystemPage />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return calls;
}
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;

describe('SystemPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('states the health of the server in words', async () => {
    show({ health: { mqtt: 'down', outbox_backlog: 250, warnings: ['crl_expiring', 'snapshot_build_failed'] } });
    expect(await screen.findByText('Mất kết nối')).toBeInTheDocument();
    expect(screen.getByText('Máy chủ mất kết nối với broker')).toBeInTheDocument();
    expect(screen.getByText('Danh sách thu hồi chứng chỉ sắp hết hạn')).toBeInTheDocument();
    expect(screen.getByText(/Nhiều bất thường/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Xem máy nào' })).toHaveAttribute('href', '/');
  });

  it('does not show a state it could not read', async () => {
    show({ health: null });
    expect(await screen.findByText(/không trả lời/)).toBeInTheDocument();
    expect(screen.queryByText('Kết nối tới broker MQTT')).toBeNull();
  });

  it('disables another admin after confirmation, enables one again, and offers neither on yourself', async () => {
    const calls = show();
    const user = userEvent.setup();
    expect(within(await rowOf('Bình')).queryByRole('button')).toBeNull();
    await waitFor(async () => expect(await rowOf('Bình')).toHaveTextContent('(bạn)'));
    await user.click(within(await rowOf('Trực phòng máy')).getByRole('button', { name: 'Vô hiệu hóa' }));
    expect(calls).toEqual([]);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Vô hiệu hóa' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(within(await rowOf('Cũ')).getByRole('button', { name: 'Kích hoạt lại' }));
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/admins/b/disable', '/admins/c/enable']));
  });

  it('adds an admin and keeps the dialog open when the name is taken', async () => {
    let taken = true;
    const calls = show({ write: () => (taken ? [409, { error: { code: 'DUPLICATE', message: 'x' } }] : [201, {}]) });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Thêm tài khoản' }));
    const dialog = within(screen.getByRole('dialog'));
    const save = dialog.getByRole('button', { name: 'Thêm' });
    await user.type(dialog.getByLabelText('Tên đăng nhập'), ' lan ');
    await user.type(dialog.getByLabelText('Tên hiển thị'), 'Lan');
    await user.type(dialog.getByLabelText('Mật khẩu ban đầu'), 'short');
    expect(save).toBeDisabled();
    await user.type(dialog.getByLabelText('Mật khẩu ban đầu'), '-but-longer');
    await user.click(save);
    expect(await dialog.findByText('Tên đăng nhập này đã có.')).toBeInTheDocument();
    taken = false;
    await user.click(dialog.getByRole('button', { name: 'Thêm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls[1]).toEqual({ path: '/admins', body: { username: 'lan', display_name: 'Lan', password: 'short-but-longer' } });
  });

  it('changes your own password, and says which field was wrong', async () => {
    let right = false;
    const calls = show({
      write: () =>
        right
          ? [204, undefined]
          : [400, { error: { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'current_password', constraints: ['x'] }] } }],
    });
    const user = userEvent.setup();
    const save = screen.getByRole('button', { name: 'Đổi mật khẩu' });
    await user.type(screen.getByLabelText('Mật khẩu hiện tại'), 'old');
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'a-new-password');
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'a-new-passwor');
    expect(screen.getByText('Hai lần nhập không giống nhau.')).toBeInTheDocument();
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'd');
    await user.click(save);
    expect(await screen.findByText('Mật khẩu hiện tại không đúng.')).toBeInTheDocument();
    right = true;
    await user.click(save);
    expect(await screen.findByText('Đã đổi mật khẩu.')).toBeInTheDocument();
    expect(calls[1]).toEqual({ path: '/admins/me/password', body: { current_password: 'old', new_password: 'a-new-password' } });
    expect(screen.getByLabelText('Mật khẩu mới')).toHaveValue('');
  });
});
