import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CardDeskPage } from './CardDeskPage';

const swipe = (id: string, time: string) => ({ id, entry_id: `e-${id}`, occurred_at: `2026-12-28T02:${time}Z`, reason: 'unknown_card', has_card_uid: true });

function show(opts: { refuse?: boolean } = {}) {
  // What the server holds; newest swipe first, as the API returns them.
  const state = { swipes: [swipe('old', '00:00')], owned: {} as Record<string, string>, posts: [] as string[] };
  const reply = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = init.body ? JSON.parse(init.body as string) : {};
      state.posts.push(`${url} ${JSON.stringify(body)}`);
      if (opts.refuse) return reply({ error: { code: 'CARD_ALREADY_BOUND', message: 'x' } }, 409);
      if (url === '/api/v1/cards') state.owned[body.from_audit_entry_id] = body.user_id;
      else state.owned = {};
      return reply({ id: 'c-1' }, 201);
    }
    if (url === '/api/v1/groups') return reply([{ id: 'g-1', name: 'K65', member_count: 3 }]);
    if (url === '/api/v1/groups/g-1/members')
      return reply([1, 2, 3].map((n) => ({
        id: `u-${n}`, external_id: `SV00${n}`, full_name: `Người ${n}`, status: 'active',
        card_count: n === 3 || Object.values(state.owned).includes(`u-${n}`) ? 1 : 0,
      })));
    if (url === '/api/v1/workstations') return reply([{ id: 'w-1', mqtt_identity: 'lab-01', status: 'enrolled', connectivity: 'online' }]);
    if (url.startsWith('/api/v1/audit-logs')) return reply({ items: state.swipes.filter((s) => !state.owned[s.entry_id]), next_cursor: null });
    return Promise.reject(new Error(`Unhandled URL: ${url}`));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/cards/desk?group_id=g-1&workstation_id=w-1']}>
        <CardDeskPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const arrive = async (...swipes: ReturnType<typeof swipe>[]) => {
    state.swipes = [...swipes.reverse(), ...state.swipes];
    await act(() => client.invalidateQueries({ queryKey: ['audit-logs'] }));
  };
  return { state, arrive };
}

describe('CardDeskPage', () => {
  it('ignores swipes from before, gives each waiting card to the clicked person, oldest first', async () => {
    const user = userEvent.setup();
    const { state, arrive } = show();
    expect(await screen.findByText(/1 lần quẹt cũ/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Người 1/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Người 3/ })).not.toBeInTheDocument(); // has a card
    expect(screen.getByText('(1/3 người đã có thẻ)')).toBeInTheDocument();

    await arrive(swipe('a', '10:00'), swipe('b', '10:05'));
    expect(await screen.findByText(/Quẹt lúc 09:10:00/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Người 2/ }));
    expect(state.posts).toEqual(['/api/v1/cards {"from_audit_entry_id":"e-a","user_id":"u-2"}']);
    expect(await screen.findByText(/cho Người 2 \(SV002\)/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Quẹt lúc 09:10:05/)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Người 2/ })).not.toBeInTheDocument();
  });

  it('undoes a wrong click and offers the same card again', async () => {
    const user = userEvent.setup();
    const { state, arrive } = show();
    await screen.findByText(/1 lần quẹt cũ/);
    await arrive(swipe('a', '10:00'));
    await screen.findByText('Chờ gắn');
    await user.click(screen.getByRole('button', { name: /Người 1/ }));
    await user.click(await screen.findByRole('button', { name: 'Hoàn tác' }));
    expect(state.posts[1]).toMatch(/^\/api\/v1\/cards\/c-1\/unbind/);
    await waitFor(() => expect(screen.getByRole('button', { name: /Người 1/ })).toBeEnabled());
    expect(screen.getByText(/Quẹt lúc 09:10:00/)).toBeInTheDocument();
    expect(screen.queryByText(/Đã gắn thẻ/)).not.toBeInTheDocument();
  });

  it('skips a card and brings it back', async () => {
    const user = userEvent.setup();
    const { arrive } = show();
    await screen.findByText(/1 lần quẹt cũ/);
    await arrive(swipe('a', '10:00'));
    await user.click(await screen.findByRole('button', { name: 'Bỏ qua thẻ này' }));
    expect(screen.getByText(/Đang chờ người tiếp theo/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hiện lại' }));
    expect(await screen.findByText('Đang chờ 2 lần quẹt:')).toBeInTheDocument();
  });

  it('shows why a card was refused and keeps the person in the list', async () => {
    const user = userEvent.setup();
    const { arrive } = show({ refuse: true });
    await screen.findByText(/1 lần quẹt cũ/);
    await arrive(swipe('a', '10:00'));
    await screen.findByText('Chờ gắn');
    await user.click(screen.getByRole('button', { name: /Người 1/ }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /Người 1/ })).toBeEnabled());
  });
});
