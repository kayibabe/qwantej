import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteTicketFromArchive,
  fetchTicketArchive,
  parseTicketArchiveResponse,
  pushTicketArchive,
} from './ticketArchiveApi.ts';
import { makeTicket } from './testFactories.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function dependencies(responses: Response[]) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let index = 0;
  return {
    deps: {
      fetchFn: async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return responses[Math.min(index++, responses.length - 1)];
      },
    },
    calls,
  };
}

test('archive responses are validated and invalid tickets are dropped', () => {
  const ticket = makeTicket({ id: 'slip-a' });
  const parsed = parseTicketArchiveResponse({
    tickets: [ticket, { id: '' }],
    updatedAt: '2026-12-30T09:00:00.000Z',
  });

  assert.deepEqual(parsed.tickets, [ticket]);
  assert.equal(parsed.updatedAt, '2026-12-30T09:00:00.000Z');

  assert.throws(() => parseTicketArchiveResponse({ fixtures: [] }));
  assert.throws(() => parseTicketArchiveResponse(null));
});

test('fetchTicketArchive reads the server archive snapshot', async () => {
  const ticket = makeTicket({ id: 'slip-server' });
  const { deps, calls } = dependencies([
    jsonResponse({ tickets: [ticket], updatedAt: null }),
  ]);

  const result = await fetchTicketArchive(deps);
  assert.deepEqual(result.tickets, [ticket]);
  assert.equal(calls[0].url, '/api/tickets/archive');
  assert.equal(calls[0].init?.method, undefined);
});

test('pushTicketArchive sends a JSON PUT body and returns the merged archive', async () => {
  const ticket = makeTicket({ id: 'slip-local' });
  const { deps, calls } = dependencies([
    jsonResponse({
      tickets: [ticket],
      updatedAt: '2026-12-30T09:00:00.000Z',
      added: 1,
      updated: 0,
      skipped: 0,
    }),
  ]);

  const result = await pushTicketArchive([ticket], deps);
  assert.equal(result.added, 1);
  assert.equal(calls[0].url, '/api/tickets/archive');
  assert.equal(calls[0].init?.method, 'PUT');
  assert.equal(
    new Headers(calls[0].init?.headers).get('content-type'),
    'application/json'
  );
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    tickets: [ticket],
  });
});

test('deleteTicketFromArchive encodes the id and reports deletion', async () => {
  const { deps, calls } = dependencies([
    jsonResponse({ tickets: [], updatedAt: null, deleted: true }),
  ]);

  const result = await deleteTicketFromArchive('slip/with space', deps);
  assert.equal(result.deleted, true);
  assert.equal(
    calls[0].url,
    '/api/tickets/archive/slip%2Fwith%20space'
  );
  assert.equal(calls[0].init?.method, 'DELETE');
});
