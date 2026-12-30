import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deleteSavedTicketFromArchive,
  mergeSavedTicketArchive,
  readSavedTicketArchive,
} from './savedTicketArchive.ts';
import { makeLeg, makeTicket } from '../../src/utils/testFactories.ts';

let tempDir = '';
let archivePath = '';

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qwantej-tickets-'));
  archivePath = path.join(tempDir, 'saved-tickets.json');
  process.env.QWANTEJ_SAVED_TICKETS_FILE = archivePath;
});

afterEach(async () => {
  delete process.env.QWANTEJ_SAVED_TICKETS_FILE;
  delete process.env.QWANTEJ_SAVED_TICKETS_DIR;
  await fs.rm(tempDir, { recursive: true, force: true });
});

function slip(id: string, overrides: Record<string, unknown> = {}) {
  return makeTicket({
    id,
    updatedAt: '2026-12-01T08:00:00.000Z',
    legs: [makeLeg(`f-${id}`, `m-${id}`, 2)],
    ...overrides,
  });
}

test('a missing archive file reads as an empty archive', async () => {
  const archive = await readSavedTicketArchive();
  assert.deepEqual(archive, {
    version: 1,
    updatedAt: null,
    tickets: [],
  });
});

test('merging persists tickets and reads them back newest first', async () => {
  const older = slip('slip-old', { createdAt: '2026-11-01T08:00:00.000Z' });
  const newer = slip('slip-new', { createdAt: '2026-12-01T08:00:00.000Z' });

  const first = await mergeSavedTicketArchive([older]);
  assert.equal(first.added, 1);
  assert.equal(first.updated, 0);
  assert.ok(first.archive.updatedAt);

  const second = await mergeSavedTicketArchive([newer, older]);
  assert.equal(second.added, 1);
  assert.equal(second.updated, 0);
  assert.equal(second.skipped, 1, 'the identical copy already on disk is skipped');

  const archive = await readSavedTicketArchive();
  assert.deepEqual(
    archive.tickets.map((ticket) => ticket.id),
    ['slip-new', 'slip-old']
  );
});

test('a newer stake update replaces the stored copy but an older one does not', async () => {
  const original = slip('slip-a', { stake: 1000 });
  await mergeSavedTicketArchive([original]);

  const updated = slip('slip-a', {
    stake: 2500,
    updatedAt: '2026-12-02T08:00:00.000Z',
  });
  const applied = await mergeSavedTicketArchive([updated]);
  assert.equal(applied.updated, 1);
  assert.equal(applied.archive.tickets[0].stake, 2500);

  const stale = slip('slip-a', {
    stake: 500,
    updatedAt: '2026-12-01T08:00:00.000Z',
  });
  const ignored = await mergeSavedTicketArchive([stale]);
  assert.equal(ignored.updated, 0);
  assert.equal(ignored.skipped, 1);
  assert.equal((await readSavedTicketArchive()).tickets[0].stake, 2500);
});

test('deleting one ticket leaves the rest of the archive intact', async () => {
  await mergeSavedTicketArchive([
    slip('slip-a', { legs: [makeLeg('f-1', 'm-1', 2)] }),
    slip('slip-b', { legs: [makeLeg('f-2', 'm-2', 2)] }),
  ]);

  const removed = await deleteSavedTicketFromArchive('slip-a');
  assert.equal(removed.deleted, true);
  assert.deepEqual(
    removed.archive.tickets.map((ticket) => ticket.id),
    ['slip-b']
  );

  const missing = await deleteSavedTicketFromArchive('not-there');
  assert.equal(missing.deleted, false);

  const archive = await readSavedTicketArchive();
  assert.deepEqual(
    archive.tickets.map((ticket) => ticket.id),
    ['slip-b']
  );
});

test('concurrent merges serialise so none of the writes are lost', async () => {
  const incoming = Array.from({ length: 8 }, (_, index) => ({
    ...slip(`slip-${index}`, {
      legs: [makeLeg(`f-${index}`, `m-${index}`, 2)],
    }),
  }));

  await Promise.all(
    incoming.map((ticket) => mergeSavedTicketArchive([ticket]))
  );

  const archive = await readSavedTicketArchive();
  assert.deepEqual(
    archive.tickets.map((ticket) => ticket.id).sort(),
    incoming.map((ticket) => ticket.id).sort()
  );
});

test('a corrupt archive fails loudly instead of being overwritten', async () => {
  await fs.writeFile(archivePath, '{not json', 'utf8');

  await assert.rejects(() => readSavedTicketArchive());
  await assert.rejects(() => mergeSavedTicketArchive([slip('slip-a')]));
  assert.equal(await fs.readFile(archivePath, 'utf8'), '{not json');
});
