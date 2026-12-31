import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PENDING_TICKET_DELETES_KEY,
  PRE_REBRAND_TICKET_KEY_PREFIX,
  PRE_REBRAND_TICKETS_LEGACY_KEY,
  SAVED_TICKET_KEY_PREFIX,
  SAVED_TICKETS_LEGACY_KEY,
  applyTicketStorageEvent,
  migrateLegacyArchive,
  readPendingTicketDeletes,
  readPersistedTickets,
  syncPersistedTickets,
  writePendingTicketDeletes,
  type TicketStorage,
} from './ticketArchive.ts';
import { makeTicket } from './testFactories.ts';
import { SLATE_CACHE_STORAGE_KEY } from './slateClientCache.ts';

function fakeStorage(initial: Record<string, string> = {}): TicketStorage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function slot(id: string, createdAt: string, name = `Slip ${id}`): string {
  return JSON.stringify(
    makeTicket({ id, createdAt, name })
  );
}

function keyFor(id: string): string {
  return `${SAVED_TICKET_KEY_PREFIX}${id}`;
}

test('reads every per-slip key newest first', () => {
  const storage = fakeStorage({
    [keyFor('slip-old')]: slot('slip-old', '2026-11-01T08:00:00.000Z'),
    [keyFor('slip-new')]: slot('slip-new', '2026-12-01T08:00:00.000Z'),
    'unrelated:key': 'not a slip',
  });

  const tickets = readPersistedTickets(storage);
  assert.deepEqual(
    tickets?.map((ticket) => ticket.id),
    ['slip-new', 'slip-old']
  );
});

test('folds a never-migrated legacy array into the per-slip keys', () => {
  const storage = fakeStorage({
    [SAVED_TICKETS_LEGACY_KEY]: JSON.stringify([
      makeTicket({ id: 'slip-legacy', createdAt: '2026-10-01T08:00:00.000Z' }),
      makeTicket({ id: 'slip-modern', createdAt: '2026-11-01T08:00:00.000Z' }),
    ]),
    [keyFor('slip-modern')]: slot('slip-modern', '2026-11-01T08:00:00.000Z'),
  });

  const tickets = readPersistedTickets(storage);
  assert.deepEqual(
    tickets?.map((ticket) => ticket.id),
    ['slip-modern', 'slip-legacy'],
    'a slip present in both slots is not counted twice'
  );
});

test('unreadable storage reports null rather than an empty archive', () => {
  const corrupt = fakeStorage({ [SAVED_TICKETS_LEGACY_KEY]: '{not json' });
  assert.equal(readPersistedTickets(corrupt), null);

  const throwing = {
    get length(): number {
      throw new Error('denied');
    },
    key: () => null,
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  } satisfies TicketStorage;
  assert.equal(readPersistedTickets(throwing), null);
});

test('a corrupt legacy array does not hide slips saved under their own keys', () => {
  const storage = fakeStorage({
    [SAVED_TICKETS_LEGACY_KEY]: '{not json',
    [keyFor('slip-current')]: slot('slip-current', '2026-11-01T08:00:00.000Z'),
  });

  assert.deepEqual(
    readPersistedTickets(storage)?.map((ticket) => ticket.id),
    ['slip-current']
  );
});

test('one unreadable slip does not hide the rest of the archive', () => {
  const storage = fakeStorage({
    [keyFor('slip-bad')]: '{not json',
    [keyFor('slip-good')]: slot('slip-good', '2026-11-01T08:00:00.000Z'),
  });

  assert.deepEqual(
    readPersistedTickets(storage)?.map((ticket) => ticket.id),
    ['slip-good']
  );
});

test('migration splits the legacy array and retires the slot', () => {
  const storage = fakeStorage({
    [SAVED_TICKETS_LEGACY_KEY]: JSON.stringify([
      makeTicket({ id: 'slip-a', createdAt: '2026-10-01T08:00:00.000Z' }),
      makeTicket({ id: 'slip-b', createdAt: '2026-11-01T08:00:00.000Z' }),
    ]),
  });

  migrateLegacyArchive(storage);

  assert.equal(storage.getItem(SAVED_TICKETS_LEGACY_KEY), null);
  assert.deepEqual(
    readPersistedTickets(storage)?.map((ticket) => ticket.id),
    ['slip-b', 'slip-a']
  );
});

test('migration never overwrites a slip that already has its own key', () => {
  const storage = fakeStorage({
    [SAVED_TICKETS_LEGACY_KEY]: JSON.stringify([
      makeTicket({ id: 'slip-a', name: 'Stale legacy name' }),
    ]),
    [keyFor('slip-a')]: slot('slip-a', '2026-11-01T08:00:00.000Z', 'Current name'),
  });

  migrateLegacyArchive(storage);

  const [migrated] = readPersistedTickets(storage) ?? [];
  assert.equal(migrated?.name, 'Current name');
  assert.equal(storage.getItem(SAVED_TICKETS_LEGACY_KEY), null);
});

test('a corrupt legacy slot is left alone instead of destroyed', () => {
  const storage = fakeStorage({ [SAVED_TICKETS_LEGACY_KEY]: '{not json' });

  migrateLegacyArchive(storage);

  assert.equal(
    storage.getItem(SAVED_TICKETS_LEGACY_KEY),
    '{not json',
    'data a user may want to recover is never deleted'
  );
});

test('pre-rebrand slips are read even before migration runs', () => {
  const storage = fakeStorage({
    [`${PRE_REBRAND_TICKET_KEY_PREFIX}slip-old`]: slot(
      'slip-old',
      '2026-11-01T08:00:00.000Z'
    ),
    [PRE_REBRAND_TICKETS_LEGACY_KEY]: JSON.stringify([
      makeTicket({ id: 'slip-array', createdAt: '2026-10-01T08:00:00.000Z' }),
    ]),
  });

  assert.deepEqual(
    readPersistedTickets(storage)?.map((ticket) => ticket.id),
    ['slip-old', 'slip-array']
  );
});

test('migration moves pre-rebrand slips to current keys and retires old slots', () => {
  const storage = fakeStorage({
    [`${PRE_REBRAND_TICKET_KEY_PREFIX}slip-old`]: slot(
      'slip-old',
      '2026-11-01T08:00:00.000Z'
    ),
    [`${PRE_REBRAND_TICKET_KEY_PREFIX}slip-both`]: slot(
      'slip-both',
      '2026-11-01T08:00:00.000Z',
      'Old brand name'
    ),
    [PRE_REBRAND_TICKETS_LEGACY_KEY]: JSON.stringify([
      makeTicket({ id: 'slip-array', createdAt: '2026-10-01T08:00:00.000Z' }),
    ]),
    [keyFor('slip-both')]: slot(
      'slip-both',
      '2026-11-01T08:00:00.000Z',
      'Current name'
    ),
  });

  migrateLegacyArchive(storage);

  assert.equal(
    storage.getItem(PRE_REBRAND_TICKETS_LEGACY_KEY),
    null,
    'the old array slot is retired'
  );
  assert.equal(
    storage.getItem(`${PRE_REBRAND_TICKET_KEY_PREFIX}slip-old`),
    null,
    'old per-slip keys are retired once copied'
  );
  assert.deepEqual(
    readPersistedTickets(storage)?.map((ticket) => ticket.id),
    ['slip-both', 'slip-old', 'slip-array']
  );
  assert.equal(
    JSON.parse(storage.getItem(keyFor('slip-both')) ?? '{}').name,
    'Current name',
    'an existing current key is never overwritten by the old brand copy'
  );
});

test('migration keeps an unreadable pre-rebrand key for recovery', () => {
  const oldKey = `${PRE_REBRAND_TICKET_KEY_PREFIX}slip-bad`;
  const storage = fakeStorage({ [oldKey]: '{not json' });

  migrateLegacyArchive(storage);

  assert.equal(storage.getItem(oldKey), '{not json');
});

test('sync writes new slips and removes only slips this tab held', () => {
  const storage = fakeStorage({
    [keyFor('slip-kept')]: slot('slip-kept', '2026-11-01T08:00:00.000Z'),
    [keyFor('slip-deleted-here')]: slot('slip-deleted-here', '2026-11-02T08:00:00.000Z'),
    [keyFor('slip-other-tab')]: slot('slip-other-tab', '2026-11-03T08:00:00.000Z'),
  });
  const known = new Set(['slip-kept', 'slip-deleted-here']);
  const kept = makeTicket({ id: 'slip-kept', createdAt: '2026-11-01T08:00:00.000Z' });
  const added = makeTicket({ id: 'slip-new', createdAt: '2026-12-01T08:00:00.000Z' });

  const nextKnown = syncPersistedTickets(storage, [added, kept], known);

  assert.ok(storage.getItem(keyFor('slip-new')), 'the new slip is written');
  assert.equal(
    storage.getItem(keyFor('slip-deleted-here')),
    null,
    'a slip this tab deleted is removed'
  );
  assert.ok(
    storage.getItem(keyFor('slip-other-tab')),
    'a slip this tab has never seen belongs to another tab and survives'
  );
  assert.ok(nextKnown.has('slip-new'));
});

test('sync does not resurrect a slip another tab deleted', () => {
  const storage = fakeStorage(); // The other tab already removed the key.
  const known = new Set(['slip-gone']);
  const stillHeld = makeTicket({ id: 'slip-gone', createdAt: '2026-11-01T08:00:00.000Z' });

  syncPersistedTickets(storage, [stillHeld], known);

  assert.equal(
    storage.getItem(keyFor('slip-gone')),
    null,
    'the deletion wins until the storage event clears it from memory'
  );
});

test('retries a slip whose write failed instead of treating it as deleted', () => {
  const ticket = makeTicket({ id: 'slip-retry', createdAt: '2026-11-01T08:00:00.000Z' });
  const backing = fakeStorage();
  let failWrites = true;
  const flaky: TicketStorage = {
    ...backing,
    setItem: (key, value) => {
      if (failWrites && key === keyFor('slip-retry')) {
        throw new Error('QuotaExceededError');
      }
      backing.setItem(key, value);
    },
  };

  const afterFailedWrite = syncPersistedTickets(flaky, [ticket], new Set());
  assert.equal(
    backing.getItem(keyFor('slip-retry')),
    null,
    'the failed write left nothing on disk'
  );

  // Quota frees up; the next sync must retry instead of skipping it as a
  // "remote deletion" (which would silently lose the ticket).
  failWrites = false;
  syncPersistedTickets(flaky, [ticket], afterFailedWrite);

  assert.ok(
    backing.getItem(keyFor('slip-retry')),
    'the ticket is written once storage accepts it'
  );
});

test('a ticket write evicts the disposable slate cache when quota is full', () => {
  const backing = fakeStorage({
    [SLATE_CACHE_STORAGE_KEY]: JSON.stringify({ huge: 'cached slate' }),
  });
  const full: TicketStorage = {
    ...backing,
    setItem: (key, value) => {
      if (
        key === keyFor('slip-tight') &&
        backing.getItem(SLATE_CACHE_STORAGE_KEY) !== null
      ) {
        throw new Error('QuotaExceededError');
      }
      backing.setItem(key, value);
    },
  };
  const ticket = makeTicket({
    id: 'slip-tight',
    createdAt: '2026-11-01T08:00:00.000Z',
  });

  const nextKnown = syncPersistedTickets(full, [ticket], new Set());

  assert.equal(backing.getItem(SLATE_CACHE_STORAGE_KEY), null);
  assert.ok(backing.getItem(keyFor('slip-tight')), 'the ticket is persisted');
  assert.ok(nextKnown.has('slip-tight'));
});

test('sync is a no-op when disk already matches', () => {
  const ticket = makeTicket({ id: 'slip-a', createdAt: '2026-11-01T08:00:00.000Z' });
  const storage = fakeStorage({ [keyFor('slip-a')]: JSON.stringify(ticket) });
  const writes: string[] = [];
  const spying: TicketStorage = {
    ...storage,
    setItem: (key, value) => {
      writes.push(key);
      storage.setItem(key, value);
    },
  };

  syncPersistedTickets(spying, [ticket], new Set(['slip-a']));

  assert.deepEqual(writes, []);
});

test('a storage event folds another tab\'s new slip in', () => {
  const local = [makeTicket({ id: 'slip-a', createdAt: '2026-11-01T08:00:00.000Z' })];
  const incoming = makeTicket({ id: 'slip-b', createdAt: '2026-12-01T08:00:00.000Z' });

  const next = applyTicketStorageEvent(
    local,
    keyFor('slip-b'),
    JSON.stringify(incoming)
  );

  assert.deepEqual(
    next?.map((ticket) => ticket.id),
    ['slip-b', 'slip-a'],
    'the other tab\'s slip lands at the top, newest first'
  );
});

test('a storage event applies another tab\'s deletion', () => {
  const local = [
    makeTicket({ id: 'slip-a', createdAt: '2026-11-01T08:00:00.000Z' }),
    makeTicket({ id: 'slip-b', createdAt: '2026-11-02T08:00:00.000Z' }),
  ];

  const next = applyTicketStorageEvent(local, keyFor('slip-b'), null);

  assert.deepEqual(
    next?.map((ticket) => ticket.id),
    ['slip-a']
  );
});

test('unrelated or malformed storage events are ignored', () => {
  const local = [makeTicket({ id: 'slip-a' })];

  assert.equal(applyTicketStorageEvent(local, null, null), null, 'storage.clear()');
  assert.equal(applyTicketStorageEvent(local, 'other_key', '{}'), null);
  assert.equal(
    applyTicketStorageEvent(local, SAVED_TICKETS_LEGACY_KEY, '[]'),
    null,
    "another build's array write is not trusted"
  );
  assert.equal(
    applyTicketStorageEvent(local, keyFor('slip-b'), '{not json'),
    null
  );
  assert.equal(
    applyTicketStorageEvent(local, keyFor('slip-b'), JSON.stringify(local[0])),
    null,
    'a payload whose id disagrees with its key is dropped'
  );
  assert.equal(
    applyTicketStorageEvent(local, keyFor('slip-unknown'), null),
    null,
    'deleting a slip this tab never held changes nothing'
  );
});

test('pending delete ids round-trip and ignore malformed values', () => {
  const storage = fakeStorage({
    [PENDING_TICKET_DELETES_KEY]: JSON.stringify(['slip-a', '', 42, 'slip-b', 'slip-a']),
  });

  const loaded = readPendingTicketDeletes(storage);
  assert.deepEqual([...loaded].sort(), ['slip-a', 'slip-b']);

  writePendingTicketDeletes(storage, new Set(['slip-z', 'slip-a']));
  assert.deepEqual(
    JSON.parse(storage.getItem(PENDING_TICKET_DELETES_KEY) as string),
    ['slip-a', 'slip-z']
  );

  writePendingTicketDeletes(storage, new Set());
  assert.equal(storage.getItem(PENDING_TICKET_DELETES_KEY), null);

  assert.deepEqual(
    [...readPendingTicketDeletes(fakeStorage({ [PENDING_TICKET_DELETES_KEY]: '{bad' }))],
    []
  );
});

test('pending delete ids survive unreadable storage writes without throwing', () => {
  const storage = fakeStorage();
  const broken = {
    ...storage,
    setItem() {
      throw new Error('quota');
    },
    removeItem() {
      throw new Error('quota');
    },
  };

  assert.doesNotThrow(() => writePendingTicketDeletes(broken, new Set(['slip-a'])));
});
