import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTicketArchiveHandlers } from './ticketArchive.ts';
import { makeLeg, makeTicket } from '../../src/utils/testFactories.ts';

const handlers = createTicketArchiveHandlers();
let tempDir = '';

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwantej-ticket-api-'));
  process.env.QWANTEJ_SAVED_TICKETS_FILE = path.join(
    tempDir,
    'saved-tickets.json'
  );
});

afterEach(async () => {
  delete process.env.QWANTEJ_SAVED_TICKETS_FILE;
  await fs.rm(tempDir, { recursive: true, force: true });
});

function slip(id: string) {
  return makeTicket({
    id,
    legs: [makeLeg(`f-${id}`, `m-${id}`, 2)],
  });
}

test('empty archive GET succeeds with an empty ticket list', async () => {
  const result = await handlers.getTicketArchive();
  assert.equal(result.status, 200);
  const body = result.body as { tickets: unknown[]; updatedAt: unknown };
  assert.deepEqual(body.tickets, []);
  assert.equal(body.updatedAt, null);
});

test('PUT rejects malformed bodies and invalid tickets', async () => {
  for (const body of [null, 'tickets', {}, { tickets: 'nope' }]) {
    const result = await handlers.putTicketArchive(body);
    assert.equal(result.status, 400);
    assert.match((result.body as { error: string }).error, /tickets/i);
  }

  const invalid = await handlers.putTicketArchive({
    tickets: [{ id: 'broken' }],
  });
  assert.equal(invalid.status, 400);
  assert.match((invalid.body as { error: string }).error, /invalid saved ticket/i);
});

test('PUT merges tickets and DELETE removes only the requested one', async () => {
  const ticket = slip('slip-a');
  const put = await handlers.putTicketArchive({ tickets: [ticket] });
  assert.equal(put.status, 200);
  const putBody = put.body as {
    tickets: Array<{ id: string }>;
    added: number;
    updated: number;
    skipped: number;
  };
  assert.equal(putBody.added, 1);
  assert.equal(putBody.updated, 0);
  assert.deepEqual(putBody.tickets.map((entry) => entry.id), ['slip-a']);

  const again = await handlers.putTicketArchive({ tickets: [ticket] });
  assert.equal(again.status, 200);
  assert.equal((again.body as { skipped: number }).skipped, 1);

  const missingId = await handlers.deleteTicketArchive('');
  assert.equal(missingId.status, 400);
  assert.match((missingId.body as { error: string }).error, /invalid saved ticket id/i);

  const deleted = await handlers.deleteTicketArchive('slip-a');
  assert.equal(deleted.status, 200);
  assert.equal((deleted.body as { deleted: boolean }).deleted, true);
  assert.deepEqual((deleted.body as { tickets: unknown[] }).tickets, []);
});
