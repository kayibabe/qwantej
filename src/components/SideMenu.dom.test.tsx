import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomTestEnv } from '../utils/domTestEnv.ts';
import type { ActiveTab } from '../types/navigation.ts';
import type { UserRole } from '../types/user.ts';

installDomTestEnv();

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SideMenu } = await import('./SideMenu.tsx');

type Root = ReturnType<typeof createRoot>;
let mounted: { container: HTMLElement; root: Root } | null = null;
let selected: ActiveTab[] = [];
let closes = 0;

async function renderMenu(role: UserRole) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  selected = [];
  closes = 0;
  await act(async () => {
    root.render(
      h(SideMenu, {
        activeTab: 'slate',
        role,
        onSelectTab: (tab: ActiveTab) => selected.push(tab),
        savedCount: 2,
        ticketLegCount: 3,
        open: false,
        onClose: () => {
          closes += 1;
        },
        onOpenMenu: () => {},
      })
    );
  });
  return container;
}

function groupButtons(container: HTMLElement, group: string): HTMLButtonElement[] {
  const nav = container.querySelector<HTMLElement>(
    `nav[aria-label="${group} navigation"]`
  );
  assert.ok(nav, `expected the ${group} navigation group`);
  return [...nav.querySelectorAll<HTMLButtonElement>('button')];
}

function itemButton(
  container: HTMLElement,
  group: string,
  label: string
): HTMLButtonElement {
  const button = groupButtons(container, group).find((candidate) =>
    candidate.textContent?.includes(label)
  );
  assert.ok(button, `expected a ${label} sidebar button`);
  return button;
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.click();
  });
}

afterEach(async () => {
  if (!mounted) return;
  const { container, root } = mounted;
  await act(async () => root.unmount());
  container.remove();
  mounted = null;
});

test('Free users see the new groups and Pro items with a lock badge', async () => {
  const container = await renderMenu('free');
  assert.deepEqual(
    groupButtons(container, 'Picks').map((button) =>
      button.textContent?.replace(/Pro$/, '').trim()
    ),
    ['Matchday Slate', 'AI Desk', 'Positive Reads', 'ROI Research']
  );
  assert.deepEqual(
    groupButtons(container, 'Tickets').map((button) =>
      button.textContent?.replace(/\d+$/, '').trim()
    ),
    ['Ticket Review', 'Saved Tickets', 'Analytics']
  );

  const ai = itemButton(container, 'Picks', 'AI Desk');
  assert.equal(ai.getAttribute('aria-label'), 'AI Desk — Pro feature');
  assert.equal(ai.getAttribute('aria-haspopup'), 'dialog');
  assert.match(ai.textContent ?? '', /Pro$/);
  assert.match(container.textContent ?? '', /Unlock Pro tools/);
});

test('clicking a locked item opens the upgrade dialog instead of navigating', async () => {
  const container = await renderMenu('free');
  await click(itemButton(container, 'Picks', 'AI Desk'));

  assert.deepEqual(selected, []);
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(dialog, 'expected the upgrade dialog');
  assert.match(dialog.textContent ?? '', /Unlock AI Desk/);
  assert.match(dialog.textContent ?? '', /Included with Pro/);

  await act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Escape' })
    );
  });
  assert.equal(container.querySelector('[role="dialog"]'), null);
});

test('clicking an unlocked item navigates and closes the menu', async () => {
  const container = await renderMenu('free');
  await click(itemButton(container, 'Picks', 'Positive Reads'));
  assert.deepEqual(selected, ['positive-reads']);
  assert.equal(closes, 1);
});

test('Pro users can open every picks destination without a lock badge', async () => {
  const container = await renderMenu('pro');
  const ai = itemButton(container, 'Picks', 'AI Desk');
  assert.equal(ai.textContent, 'AI Desk');
  assert.equal(ai.getAttribute('aria-label'), null);
  await click(ai);
  assert.deepEqual(selected, ['ai']);
  assert.doesNotMatch(container.textContent ?? '', /Unlock Pro tools/);
  assert.match(container.textContent ?? '', /Pro plan/);
});

test('Admin shows the Admin plan in the sidebar footer', async () => {
  const container = await renderMenu('admin');
  assert.match(container.textContent ?? '', /Admin plan/);
  assert.equal(container.querySelector('[role="dialog"]'), null);
});
