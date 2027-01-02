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
    ['Picks', 'Tickets', 'Admin']
  );
  assert.deepEqual(
    NAV_GROUPS[0].items.map((item) => item.label),
    ['Matchday Slate', 'AI Desk']
  );
  assert.deepEqual(
    NAV_GROUPS[1].items.map((item) => item.label),
    ['Saved Tickets', 'Analytics']
  );
  assert.deepEqual(
    NAV_GROUPS[2].items.map((item) => item.label),
    ['Users']
  );
  assert.deepEqual(
    NAV_GROUPS[2].subGroups?.map((group) => group.label),
    ['Research']
  );
  assert.deepEqual(
    NAV_GROUPS[2].subGroups?.[0].items.map((item) => item.label),
    ['Formula Research', 'Qualifying Reads', 'Picks Research', 'Picks to review', 'Card board']
  );
});

test('Admin tools are visible only to admins', () => {
  for (const role of ['free', 'pro'] as const) {
    const groups = navigationForRole(role);
    assert.equal(groups.some((group) => group.id === 'admin'), false);
    assert.equal(isTabAccessible(role, 'formula-research'), false);
    assert.equal(isTabAccessible(role, 'positive-reads'), false);
    assert.equal(isTabAccessible(role, 'admin-rulebook-research'), false);
    assert.equal(isTabAccessible(role, 'admin-picks-review'), false);
    assert.equal(isTabAccessible(role, 'admin-card-board'), false);
    assert.equal(isTabAccessible(role, 'admin-users'), false);
  }
  const adminGroups = navigationForRole('admin');
  const adminGroup = adminGroups.find((group) => group.id === 'admin');
  assert.ok(adminGroup);
  assert.equal(adminGroup.items.every((item) => !item.locked), true);
  assert.equal(isTabAccessible('admin', 'positive-reads'), true);
  assert.equal(isTabAccessible('admin', 'admin-rulebook-research'), true);
  assert.equal(isTabAccessible('admin', 'admin-picks-review'), true);
  assert.equal(isTabAccessible('admin', 'admin-card-board'), true);
  assert.equal(isTabAccessible('admin', 'admin-users'), true);
});

test('Free sidebar hides Pro destinations instead of listing them', () => {
  const groups = navigationForRole('free');
  assert.deepEqual(lockedNavItems('free').map((item) => item.id), ['ai']);

  const picks = groups.find((group) => group.id === 'picks');
  assert.ok(picks);
  assert.deepEqual(
    picks.items.map((item) => item.id),
    ['slate']
  );
  const tickets = groups.find((group) => group.id === 'tickets');
  assert.ok(tickets);
  assert.deepEqual(
    tickets.items.map((item) => item.id),
    ['saved', 'analytics']
  );

  assert.equal(isTabAccessible('free', 'slate'), true);
  assert.equal(isTabAccessible('free', 'ai'), false);
  // Legacy deep links remain routable/gated even though no longer in the nav.
  assert.equal(isTabAccessible('free', 'acca'), true);
  assert.equal(isTabAccessible('free', 'roi-research'), false);
  assert.equal(isTabAccessible('pro', 'roi-research'), true);
  // Qualifying Reads is an admin research tool.
  assert.equal(isTabAccessible('free', 'positive-reads'), false);
  assert.equal(isTabAccessible('pro', 'positive-reads'), false);
  assert.equal(isTabAccessible('admin', 'positive-reads'), true);
});

test('legacy research deep link exposes a full gate item to locked views', () => {
  const gate = findNavItem('roi-research');
  assert.ok(gate, 'legacy research route needs a gate item');
  assert.equal(gate.label, 'Research evidence');
  assert.equal(gate.minRole, 'pro');
  assert.equal(gate.description.length > 0, true);
});

test('Pro unlocks every non-admin destination', () => {
  const groups = navigationForRole('pro');
  assert.ok(
    groups.every((group) => group.items.every((item) => !item.locked)),
    'pro should have no locked items'
  );
  assert.equal(lockedNavItems('pro').length, 0);
  for (const group of groups) {
    for (const item of group.items) {
      assert.equal(isTabAccessible('pro', item.id), true);
    }
  }
});

test('Admin unlocks every shipped destination', () => {
  const groups = navigationForRole('admin');
  assert.ok(
    groups.every(
      (group) =>
        group.items.every((item) => !item.locked) &&
        (group.subGroups ?? []).every((subGroup) =>
          subGroup.items.every((item) => !item.locked)
        )
    ),
    'admin should have no locked items'
  );
  assert.equal(lockedNavItems('admin').length, 0);
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      assert.equal(isTabAccessible('admin', item.id), true);
    }
    for (const subGroup of group.subGroups ?? []) {
      for (const item of subGroup.items) {
        assert.equal(isTabAccessible('admin', item.id), true);
      }
    }
  }
});

test('every tab has a sidebar entry', () => {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      assert.equal(findNavItem(item.id)?.label, item.label);
    }
    for (const subGroup of group.subGroups ?? []) {
      for (const item of subGroup.items) {
        assert.equal(findNavItem(item.id)?.label, item.label);
      }
    }
  }
});
