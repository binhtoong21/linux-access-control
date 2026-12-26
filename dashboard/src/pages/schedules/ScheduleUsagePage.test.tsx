import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScheduleUsagePage } from './ScheduleUsagePage';

const NOW = Date.parse('2026-12-28T02:00:00Z'); // Monday 09:00 in Vietnam
const schedule = {
  id: 's-1', name: 'Mạng máy tính', subject: { type: 'group', id: 'g-1', name: 'K65' }, target: { type: 'zone', id: 'z-1', name: 'Lab A' },
  valid_from: '2026-09-01', valid_to: '2026-12-31', days_of_week: ['MONDAY'], start_time: '07:30', end_time: '11:30',
  target_os_username: null, status: 'enabled', created_at: '', updated_at: 'v1',
};
const person = (n: number) => ({ id: `u-${n}`, external_id: `SV00${n}`, full_name: `Người ${n}` });
const member = (n: number) => ({ ...person(n), email: null, status: 'active', card_count: 1, created_at: '', updated_at: '' });
const session = (id: string, n: number, change: object = {}) => ({
  id, user: person(n), workstation: { id: 'w-1', mqtt_identity: `lab-0${n}` }, started_at: '2026-12-28T00:35:00Z', expires_at: '2026-12-28T04:30:00Z',
  status: 'active', ended_at: null, end_reason: null, end_source: null, ...change,
});

let calls: string[];
function show(path: string, offline = false) {
  calls = [];
  const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
    calls.push(url);
    if (url === '/api/v1/schedules/s-1') return reply(schedule);
    if (url === '/api/v1/groups/g-1/members') return reply([member(1), member(2), member(3)]);
    if (url === '/api/v1/workstations') return reply([{ id: 'w-5', mqtt_identity: 'lab-05', status: 'enrolled', connectivity: offline ? 'offline' : 'online', zone: { id: 'z-1', name: 'Lab A' } }]);
    if (url.startsWith('/api/v1/sessions') && url.includes('cursor=next')) return reply({ items: [session('x', 9)], next_cursor: null });
    if (url.startsWith('/api/v1/sessions'))
      return reply({
        items: [session('a', 1), session('b', 2, { status: 'completed', ended_at: '2026-12-28T01:50:00Z', end_reason: 'user_logout', end_source: 'reported' })],
        next_cursor: 'next',
      });
    return Promise.reject(new Error(`Unhandled URL: ${url}`));
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/schedules/:id/usage" element={<ScheduleUsagePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const row = (name: string) => within(screen.getByRole('link', { name }).closest('tr')!);

describe('ScheduleUsagePage', () => {
  beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => vi.restoreAllMocks());

  it('lists who came, who did not and who else was there, over all pages', async () => {
    show('/schedules/s-1/usage');
    expect(await screen.findByText('2/3 người đã vào máy')).toBeInTheDocument();
    expect(calls.find((c) => c.startsWith('/api/v1/sessions'))).toBe(
      '/api/v1/sessions?zone_id=z-1&from=2026-12-28T00%3A30%3A00.000Z&to=2026-12-28T04%3A30%3A00.000Z&limit=200',
    );
    expect(row('Người 1').getByText('07:35')).toBeInTheDocument();
    expect(row('Người 1').getByText('Đang dùng')).toBeInTheDocument();
    expect(row('Người 2').getByText('08:50')).toBeInTheDocument();
    expect(row('Người 2').getByText('Tự đăng xuất')).toBeInTheDocument();
    expect(row('Người 3').getByText('Chưa ghi nhận')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Người khác dùng máy trong giờ này' })).toBeInTheDocument();
    expect(row('Người 9').getByText('lab-09')).toBeInTheDocument();
    expect(screen.queryByText(/đang offline/)).not.toBeInTheDocument();
  });

  it('warns that an offline machine may still hold sessions', async () => {
    show('/schedules/s-1/usage', true);
    expect(await screen.findByText(/1 máy đang offline \(lab-05\)/)).toBeInTheDocument();
  });

  it('moves between sessions of the class and does not ask about one that has not begun', async () => {
    const user = userEvent.setup();
    show('/schedules/s-1/usage?date=2026-12-21');
    await screen.findByText('2/3 người đã vào máy');
    await user.click(screen.getByRole('button', { name: 'Buổi sau' }));
    expect(screen.getByRole('heading', { name: 'T2 28/12' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buổi sau' })).toBeDisabled();
  });

  it('says that a future class has not begun', async () => {
    show('/schedules/s-1/usage?date=2027-01-04');
    expect(await screen.findByText('Buổi này chưa bắt đầu.')).toBeInTheDocument();
    expect(calls.some((c) => c.startsWith('/api/v1/sessions'))).toBe(false);
  });
});
