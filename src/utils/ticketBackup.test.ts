import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TICKET_BACKUP_FORMAT,
  TICKET_BACKUP_VERSION,
  createTicketBackup,
  mergeTicketArchives,
  parseTicketBackup,
  serializeTicketBackup,
  ticketBackupFileName,
} from './ticketBackup.ts';
import type { SavedTicket } from '../types/fixtures.ts';
import { makeLeg, makeTicket } from './testFactories.ts';

function slipWithLeg(
  id: string,
  overrides: Partial<SavedTicket> = {}
): SavedTicket {
  return makeTicket({
    id,
    legs: [makeLeg('f-1', 'm-1', 2, { homeTeam: 'Home FC', awayTeam: 'Away FC' })],
    ...overrides,
  });
}

test('a backup round-trips through JSON with its format metadata', () => {
  const first = slipWithLeg('slip-a', {
    createdAt: '2026-11-18T08:00:00.000Z',
    name: 'First Slip',
  });
  const second = slipWithLeg('slip-b', {
    createdAt: '2026-11-19T08:00:00.000Z',
    name: 'Second Slip',
    legs: [makeLeg('f-2', 'm-2', 2.2)],
  });

  const exportedAt = '2026-12-30T09:15:00.000Z';
  const backup = createTicketBackup([first, second], exportedAt);
  assert.equal(backup.format, TICKET_BACKUP_FORMAT);
  assert.equal(backup.version, TICKET_BACKUP_VERSION);
  assert.equal(backup.exportedAt, exportedAt);
  assert.deepEqual(
    backup.tickets.map((entry) => entry.id),
    ['slip-b', 'slip-a'],
    'backup keeps newest-first archive order'
  );

  const parsed = parseTicketBackup(serializeTicketBackup([first, second], exportedAt));
  assert.deepEqual(parsed.tickets, backup.tickets);
  assert.equal(parsed.rejectedCount, 0);
  assert.equal(
    ticketBackupFileName(exportedAt),
    'qwantej-saved-tickets-2026-12-30.json'
  );
});

test('import accepts a bare ticket array and ignores invalid entries', () => {
  const valid = slipWithLeg('slip-valid');
  const parsed = parseTicketBackup(
    JSON.stringify([valid, { id: 'broken' }, null, 42])
  );

  assert.deepEqual(parsed.tickets.map((entry) => entry.id), ['slip-valid']);
  assert.equal(parsed.rejectedCount, 3);
});

test('import rejects malformed files and newer backup versions', () => {
  assert.throws(() => parseTicketBackup('{not json'), /not valid JSON/i);
  assert.throws(
    () => parseTicketBackup(JSON.stringify({ format: 'other-app', tickets: [] })),
    /not a QwantEj/i
  );
  assert.throws(
    () =>
      parseTicketBackup(
        JSON.stringify({
          format: TICKET_BACKUP_FORMAT,
          version: TICKET_BACKUP_VERSION + 1,
          tickets: [],
        })
      ),
    /unsupported version/i
  );
  assert.throws(
    () => parseTicketBackup(JSON.stringify({ hello: 'world' })),
    /does not contain a saved-ticket list/i
  );
  assert.throws(
    () => parseTicketBackup(JSON.stringify([{ id: 'broken' }])),
    /no valid saved tickets/i
  );
});

test('import collapses duplicate ids inside one file', () => {
  const oldCopy = slipWithLeg('slip-a', {
    createdAt: '2026-11-18T08:00:00.000Z',
    updatedAt: '2026-11-18T09:00:00.000Z',
    stake: 1000,
  });
  const newCopy = {
    ...oldCopy,
    updatedAt: '2026-11-18T10:00:00.000Z',
    stake: 2500,
  };

  const parsed = parseTicketBackup(JSON.stringify([oldCopy, newCopy]));
  assert.equal(parsed.tickets.length, 1);
  assert.equal(parsed.tickets[0].stake, 2500);
});

test('merging adds new slips and keeps the local archive untouched', () => {
  const local = slipWithLeg('slip-local');
  const imported = slipWithLeg('slip-imported', {
    legs: [makeLeg('f-9', 'm-9', 3)],
  });

  const merged = mergeTicketArchives([local], [imported]);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 0);
  assert.equal(merged.skipped, 0);
  assert.deepEqual(
    merged.tickets.map((entry) => entry.id).sort(),
    ['slip-imported', 'slip-local']
  );
});

test('merging updates a ticket when the incoming copy is newer', () => {
  const local = slipWithLeg('slip-a', {
    updatedAt: '2026-12-01T08:00:00.000Z',
    stake: 1000,
  });
  const imported = {
    ...local,
    updatedAt: '2026-12-02T08:00:00.000Z',
    stake: 3000,
  };

  const merged = mergeTicketArchives([local], [imported]);
  assert.equal(merged.updated, 1);
  assert.equal(merged.added, 0);
  assert.equal(merged.tickets[0].stake, 3000);
});

test('merging never lets a stale copy overwrite a newer local edit', () => {
  const local = slipWithLeg('slip-a', {
    updatedAt: '2026-12-02T08:00:00.000Z',
    stake: 3000,
  });
  const stale = {
    ...local,
    updatedAt: '2026-12-01T08:00:00.000Z',
    stake: 1000,
  };

  const merged = mergeTicketArchives([local], [stale]);
  assert.equal(merged.updated, 0);
  assert.equal(merged.skipped, 1);
  assert.equal(merged.tickets[0].stake, 3000);
});

test('equal-time conflicts resolve to the same copy in either merge direction', () => {
  const base = slipWithLeg('slip-a', {
    createdAt: '2026-11-18T08:00:00.000Z',
    updatedAt: '2026-11-18T09:00:00.000Z',
    stake: 1000,
  });
  const other = { ...base, stake: 2000 };

  const one = mergeTicketArchives([base], [other]);
  const two = mergeTicketArchives([other], [base]);
  assert.deepEqual(one.tickets, two.tickets);
  assert.equal(one.tickets[0].stake, two.tickets[0].stake);
});

test('content duplicates under a different id are skipped on import', () => {
  const local = slipWithLeg('slip-local');
  const duplicate = slipWithLeg('slip-imported');

  const merged = mergeTicketArchives([local], [duplicate]);
  assert.equal(merged.added, 0);
  assert.equal(merged.skipped, 1);
  assert.deepEqual(merged.tickets.map((entry) => entry.id), ['slip-local']);
});

test('identical ticket ids are skipped rather than counted as updates', () => {
  const local = slipWithLeg('slip-a');
  const merged = mergeTicketArchives([local], [{ ...local }]);
  assert.equal(merged.added, 0);
  assert.equal(merged.updated, 0);
  assert.equal(merged.skipped, 1);
});
