import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OverviewPage } from './OverviewPage';
import type { Schedule, WorkstationSummary } from '../api/types';

const NOW = Date.parse('2026-12-28T02:00:00Z'); // Monday 09:00 in Vietnam

const machine = (name: string, change: Partial<WorkstationSummary> = {}): WorkstationSummary => ({
  id: `id-${name}`,
  mqtt_identity: name,
  hostname: name,
  zone: { id: 'z-1', name: 'Lab A' },
  status: 'enrolled',
  connectivity: 'online',
  last_heartbeat_at: new Date(NOW - 10_000).toISOString(),
  trust_state: 'Fresh',
  clock_skew_detected: false,
  sync: { state: 'in_sync', desired_version: 3, acked_version: 3 },
  current_session: null,
  flags: [],
  ...change,
});
const session = (name: string, expires: string) => ({ user: { external_id: 'SV1', full_name: name }, started_at: '2026-12-28T00:30:00Z', expires_at: expires });
const schedule = (id: string, start_time: string, end_time: string, change: Partial<Schedule> = {}): Schedule => ({
  id,
  name: id,
  subject: { type: 'group', id: 'g', name: 'K65' },
  target: { type: 'zone', id: 'z-1', name: 'Lab A' },
  valid_from: '2026-09-01',
  valid_to: null,
  days_of_week: ['MONDAY'],
  start_time,
  end_time,
  target_os_username: null,
  status: 'enabled',
  created_at: '',
  updated_at: '',
  ...change,
});

function show(data: { workstations: WorkstationSummary[]; schedules?: Schedule[]; pending?: unknown[]; health?: object; healthFails?: boolean }) {
  const reply = (body: unknown, ok = true, status = 200) => Promise.resolve({ ok, status, text: async () => JSON.stringify(body) });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((url: string) => {
      if (url === '/api/v1/workstations') return reply(data.workstations);
      if (url === '/api/v1/zones') return reply([{ id: 'z-1', name: 'Lab A', location: 'B1', description: null, workstation_count: 1, created_at: '', updated_at: '' }]);
      if (url.startsWith('/api/v1/schedules')) return reply(data.schedules ?? []);
      if (url.startsWith('/api/v1/enrollment-requests')) return reply(data.pending ?? []);
      if (url === '/api/v1/system/health')
        return data.healthFails
          ? reply({}, false, 503)
          : reply({ status: 'ok', version: '1', db: 'ok', mqtt: 'ok', outbox_backlog: 0, crl_next_update: null, warnings: [], ...data.health });
      return Promise.reject(new Error(`Unhandled URL: ${url}`));
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OverviewPage', () => {
  beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => vi.restoreAllMocks());

  it('shows who is on which machine and what runs now and next in a room', async () => {
    show({
      workstations: [machine('lab-01', { current_session: session('Nguyễn Văn A', '2026-12-28T04:30:00Z') }), machine('lab-02')],
      schedules: [schedule('Mạng máy tính', '07:30', '11:30'), schedule('CSDL', '13:00', '16:00'), schedule('Tối', '18:00', '20:00'), schedule('Hôm khác', '07:30', '11:30', { days_of_week: ['TUESDAY'] })],
    });
    const room = within(await screen.findByRole('region', { name: 'Lab A' }));
    expect(room.getByText('Nguyễn Văn A')).toBeInTheDocument();
    expect(room.getByText('đến 11:30')).toBeInTheDocument();
    expect(room.getByText('Trống')).toBeInTheDocument();
    expect(room.getByRole('link', { name: 'Mạng máy tính' })).toBeInTheDocument();
    expect(room.getByRole('link', { name: 'CSDL' })).toBeInTheDocument();
    expect(room.queryByText('Tối')).not.toBeInTheDocument();
    expect(room.queryByText('Hôm khác')).not.toBeInTheDocument();
    expect(screen.getByText('Không có việc nào.')).toBeInTheDocument();
    expect(screen.getByText('2/2 máy online, 1 máy đang có người dùng.')).toBeInTheDocument();
  });

  it('lists what needs action with links, and leaves disabled machines out', async () => {
    show({
      workstations: [
        machine('lab-01', { connectivity: 'offline', trust_state: 'Expired' }),
        machine('lab-02', { flags: ['security_alert'] }),
        machine('lab-03', { status: 'disabled', connectivity: 'offline', flags: ['apply_error'] }),
      ],
      pending: [{ id: 'r-1' }, { id: 'r-2' }],
    });
    const attention = within(await screen.findByRole('region', { name: 'Cần xử lý' }));
    expect(attention.getByText('Không nhận thẻ')).toBeInTheDocument();
    expect(attention.getByRole('link', { name: 'lab-01' })).toHaveAttribute('href', '/workstations/id-lab-01');
    expect(attention.getByRole('link', { name: 'lab-02' })).toHaveAttribute('href', '/issues?workstation_id=id-lab-02');
    expect(await attention.findByRole('link', { name: '2 yêu cầu' })).toHaveAttribute('href', '/enrollment');
    expect(screen.queryByText('lab-03')).not.toBeInTheDocument();
  });

  it('names the common cause when the broker is down', async () => {
    show({ workstations: [machine('lab-01', { connectivity: 'offline' })], health: { status: 'degraded', mqtt: 'down' } });
    expect(await screen.findByText('Máy chủ mất kết nối với broker')).toBeInTheDocument();
  });

  it('says so when the server cannot answer', async () => {
    show({ workstations: [], healthFails: true });
    expect(await screen.findByText(/cơ sở dữ liệu không trả lời/)).toBeInTheDocument();
  });
});
