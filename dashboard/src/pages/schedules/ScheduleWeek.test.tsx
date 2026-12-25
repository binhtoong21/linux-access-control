import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SchedulesPage } from '../SchedulesPage';
import { ScheduleFormPage } from '../ScheduleFormPage';
import type { Schedule } from '../../api/types';

const base: Schedule = {
  id: 's-1',
  name: 'Mạng máy tính',
  subject: { type: 'group', id: 'g-1', name: 'K65' },
  target: { type: 'zone', id: 'z-1', name: 'Lab A' },
  valid_from: '2026-09-01',
  valid_to: '2027-06-30',
  days_of_week: ['TUESDAY'],
  start_time: '07:30',
  end_time: '11:30',
  target_os_username: null,
  status: 'enabled',
  created_at: '',
  updated_at: '',
};
const zone = (id: string, name: string) => ({ id, name, location: '', description: null, workstation_count: 0, created_at: '', updated_at: '' });

function show(path: string) {
  const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation((url: string) => {
      if (url === '/api/v1/zones') return reply([zone('z-1', 'Lab A'), zone('z-2', 'Lab B')]);
      if (url === '/api/v1/workstations') return reply([]);
      if (url === '/api/v1/groups') return reply([{ id: 'g-1', name: 'K65', description: null, member_count: 3, created_at: '', updated_at: '' }]);
      if (url === '/api/v1/schedules/s-1') return reply(base);
      if (url === '/api/v1/schedules/validate') return reply({ errors: [], warnings: [] });
      if (url === '/api/v1/schedules') return reply([base, { ...base, id: 's-2', name: 'Lịch phòng B', target: { type: 'zone', id: 'z-2', name: 'Lab B' } }]);
      return Promise.reject(new Error(`Unhandled URL: ${url}`));
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/schedules" element={<SchedulesPage />} />
          <Route path="/schedules/new" element={<ScheduleFormPage />} />
          <Route path="/schedules/:id/edit" element={<ScheduleFormPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const value = (label: RegExp | string) => (screen.getByLabelText(label) as HTMLInputElement).value;

describe('week view of schedules', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('shows one zone in one week and follows the week', async () => {
    const user = userEvent.setup();
    show('/schedules?view=week&zone_id=z-1&week=2027-06-30');
    const tuesday = within(await screen.findByRole('group', { name: 'T3 29/06' }));
    expect(tuesday.getByRole('button', { name: /Mạng máy tính/ })).toBeInTheDocument();
    expect(screen.queryByText('Lịch phòng B')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tuần sau' }));
    expect(screen.getByRole('group', { name: 'T3 06/07' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mạng máy tính/ })).not.toBeInTheDocument(); // past valid_to
    expect(screen.getByText(/Tuần này không có lịch/)).toBeInTheDocument();
  });

  it('starts a new schedule from an empty hour, up to the next schedule, and returns to the same week', async () => {
    const user = userEvent.setup();
    show('/schedules?view=week&zone_id=z-1&week=2027-06-28');
    await user.click(await screen.findByRole('button', { name: 'Thêm lịch T3 07:00' }));
    expect(await screen.findByText('Thêm lịch mới')).toBeInTheDocument();
    expect(value(/Giờ bắt đầu/)).toBe('07:00');
    expect(value(/Giờ kết thúc/)).toBe('07:30');
    expect(screen.getByText('Còn thiếu: tên, ai được vào.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /Lịch tuần/ }));
    expect(await screen.findByRole('group', { name: 'T3 29/06' })).toBeInTheDocument();
  });

  it('copies a schedule for a single make-up day', async () => {
    const user = userEvent.setup();
    show('/schedules?view=week&zone_id=z-1&week=2027-06-28');
    await user.click(await screen.findByRole('button', { name: /Mạng máy tính/ }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Nhân bản' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Nhân bản cho buổi bù ngày'), { target: { value: '2027-07-03' } });
    await user.click(dialog.getByRole('button', { name: 'Nhân bản' }));
    expect(await screen.findByDisplayValue('Mạng máy tính (buổi bù)')).toBeInTheDocument();
    expect(screen.getAllByDisplayValue('2027-07-03')).toHaveLength(2);
    expect(value(/Giờ bắt đầu/)).toBe('07:30');
    expect(screen.getByRole('checkbox', { name: 'T7' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'T3' })).not.toBeChecked();
  });
});
