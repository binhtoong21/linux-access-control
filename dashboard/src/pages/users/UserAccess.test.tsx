import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UserDetail } from '../../api/types';
import { UserAccess } from './UserAccess';

const NOW = Date.parse('2026-12-28T09:10:00+07:00'); // Monday
const user = { id: 'u-1', external_id: 'SV001', full_name: 'An', status: 'active', cards: [{ id: 'c', status: 'active' }], groups: [] } as unknown as UserDetail;
const schedule = (change: object) => ({
  id: 's-1',
  name: 'Mạng máy tính',
  subject: { type: 'group', id: 'g-1', name: 'K65' },
  target: { type: 'zone', id: 'z-1', name: 'Lab A' },
  valid_from: '2026-09-01',
  valid_to: null,
  days_of_week: ['MONDAY'],
  start_time: '13:00',
  end_time: '16:30',
  status: 'enabled',
  ...change,
});
const swipe = (change: object) => ({
  id: 'a-1',
  occurred_at: '2026-12-28T02:05:00Z',
  outcome: 'denied',
  reason: 'out_of_schedule',
  detail: null,
  user: { id: 'u-1' },
  card: { id: 'c' },
  workstation: { id: 'w-1', mqtt_identity: 'lab-a-01', zone: { id: 'z-1', name: 'Lab A' } },
  ...change,
});

function show(schedules: object[], swipes: object[], sync = 'in_sync') {
  const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url === '/api/v1/schedules?user_id=u-1') return reply(schedules);
    if (url === '/api/v1/audit-logs?user_id=u-1&limit=5') return reply({ items: swipes, next_cursor: null });
    if (url === '/api/v1/workstations') return reply([{ id: 'w-1', status: 'enrolled', zone: { id: 'z-1' }, sync: { state: sync } }]);
    return Promise.reject(new Error(`Unhandled URL: ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <UserAccess user={user} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('UserAccess', () => {
  beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('explains a refusal: next window, the schedule and its group, the hours of that day', async () => {
    show([schedule({})], [swipe({})]);
    const access = await screen.findByRole('region', { name: 'Quyền vào máy' });
    expect(await within(access).findByText('Lúc này ngoài giờ của mọi lịch')).toBeInTheDocument();
    expect(within(access).getByText(/Lần tới, hôm nay/)).toBeInTheDocument();
    expect(within(access).getByRole('link', { name: 'K65' })).toHaveAttribute('href', '/groups/g-1');
    expect(within(access).getByRole('link', { name: 'Mạng máy tính' })).toHaveAttribute('href', '/schedules/s-1/edit');
    const swipes = screen.getByRole('region', { name: 'Quẹt thẻ gần đây' });
    expect(await within(swipes).findByText('Ngoài giờ được phép')).toBeInTheDocument();
    expect(await within(swipes).findByText('Theo lịch hiện tại, ngày đó ở máy này là 13:00–16:30.')).toBeInTheDocument();
    expect(within(swipes).queryByText(/chưa nhận thay đổi/)).toBeNull();
  });

  it('shows what is open now and lists running schedules before those switched off', async () => {
    show([schedule({ id: 'off', name: 'Cũ', status: 'disabled' }), schedule({ start_time: '07:30', subject: { type: 'user', id: 'u-1', name: 'An' } })], []);
    expect(await screen.findByText('Lúc này được vào')).toBeInTheDocument();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Riêng người này');
    expect(rows[0]).toHaveTextContent('Đang diễn ra');
    expect(rows[1]).toHaveTextContent('Đang tắt');
    expect(await screen.findByText('Chưa có lần quẹt nào được gửi về')).toBeInTheDocument();
  });

  it('says that nothing is scheduled, and that the machine runs older data', async () => {
    show([], [swipe({ reason: 'unknown_card' })], 'pending');
    expect(await screen.findByText('Không có lịch nào còn hiệu lực.')).toBeInTheDocument();
    expect(await screen.findByText('Hiện không có lịch nào của người này ở máy này.')).toBeInTheDocument();
    expect(await screen.findByText(/chưa nhận thay đổi mới nhất/)).toBeInTheDocument();
  });
});
