import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NAV_GROUPS,
  findNavItem,
  isTabAccessible,
  lockedNavItems,
  navigationForRole,
} from './navigation.ts';

test('the sidebar groups discovery feeds before tickets and results', () => {
  assert.deepEqual(
    NAV_GROUPS.map((group) => group.label),
    ['Picks', 'Tickets']
  );
  assert.deepEqual(
    NAV_GROUPS[0].items.map((item) => item.label),
    ['Matchday Slate', 'AI Desk', 'Qualifying Reads']
  );
  assert.deepEqual(
    NAV_GROUPS[1].items.map((item) => item.label),
    ['Ticket Review', 'Saved Tickets', 'Analytics']
  );
});

test('Free keeps Pro destinations visible but locked', () => {
  const groups = navigationForRole('free');
  const locked = lockedNavItems('free').map((item) => item.id);
  assert.deepEqual(locked, ['ai']);

  const picks = groups.find((group) => group.id === 'picks');
  assert.ok(picks);
  assert.equal(picks.items.find((item) => item.id === 'slate')?.locked, false);
  assert.equal(picks.items.find((item) => item.id === 'ai')?.locked, true);
  assert.equal(
    picks.items.find((item) => item.id === 'positive-reads')?.locked,
    false
  );

  assert.equal(isTabAccessible('free', 'slate'), true);
  assert.equal(isTabAccessible('free', 'ai'), false);
  // Legacy deep link remains Pro-gated even though it is no longer in the nav.
  assert.equal(isTabAccessible('free', 'roi-research'), false);
  assert.equal(isTabAccessible('pro', 'roi-research'), true);
});

test('Pro and Admin unlock every shipped destination', () => {
  for (const role of ['pro', 'admin'] as const) {
    const groups = navigationForRole(role);
    assert.ok(
      groups.every((group) => group.items.every((item) => !item.locked)),
      `${role} should have no locked items`
    );
    assert.equal(lockedNavItems(role).length, 0);
    for (const group of NAV_GROUPS) {
      for (const item of group.items) {
        assert.equal(isTabAccessible(role, item.id), true);
      }
    }
  }
});

test('every tab has a sidebar entry', () => {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      assert.equal(findNavItem(item.id)?.label, item.label);
    }
  }
});
