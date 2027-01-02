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
let signOuts = 0;
let planOpens = 0;

async function renderMenu(
  role: UserRole,
  userName = 'Cromwell Mhango',
  signedIn = true
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };
  selected = [];
  closes = 0;
  signOuts = 0;
  planOpens = 0;
  await act(async () => {
    root.render(
      h(SideMenu, {
        activeTab: 'slate',
        role,
        userName,
        signedIn,
        onSignOut: () => {
          signOuts += 1;
        },
        onOpenPlan: () => {
          planOpens += 1;
        },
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

test('Free users do not see Pro pages in the sidebar', async () => {
  const container = await renderMenu('free');
  assert.deepEqual(
    groupButtons(container, 'Picks').map((button) =>
      button.textContent?.replace(/\d+$/, '').trim()
    ),
    ['Matchday Slate']
  );
  assert.deepEqual(
    groupButtons(container, 'Tickets').map((button) =>
      button.textContent?.replace(/\d+$/, '').trim()
    ),
    ['Saved Tickets', 'Analytics']
  );
  assert.doesNotMatch(container.textContent ?? '', /AI Desk/);
  assert.doesNotMatch(container.textContent ?? '', /Qualifying Reads/);
  assert.doesNotMatch(container.textContent ?? '', /Unlock Pro tools/);
});

test('clicking an unlocked item navigates and closes the menu', async () => {
  const container = await renderMenu('free');
  await click(itemButton(container, 'Tickets', 'Saved Tickets'));
  assert.deepEqual(selected, ['saved']);
  assert.equal(closes, 1);
});

test('Pro users can open every picks destination without a lock badge', async () => {
  const container = await renderMenu('pro');
  const ai = itemButton(container, 'Picks', 'AI Desk');
  assert.equal(ai.textContent, 'AI Desk');
  assert.equal(ai.getAttribute('aria-label'), null);
  await click(ai);
  assert.deepEqual(selected, ['ai']);
  assert.match(container.textContent ?? '', /Cromwell Mhango/);
  assert.ok(container.querySelector('[title="Pro tier"]'));
  assert.doesNotMatch(container.textContent ?? '', /Unlock Pro tools/);
});

test('Admin shows the full user name and Admin badge in the sidebar footer', async () => {
  const container = await renderMenu('admin');
  assert.match(container.textContent ?? '', /Cromwell Mhango/);
  assert.ok(container.querySelector('[title="Admin tier"]'));
  assert.match(container.textContent ?? '', /Admin/);
  assert.equal(container.querySelector('[role="dialog"]'), null);
});

test('Free shows the full user name and Free badge', async () => {
  const container = await renderMenu('free', 'Ada Lovelace');
  assert.match(container.textContent ?? '', /Ada Lovelace/);
  assert.ok(container.querySelector('[title="Free tier"]'));
});

test('Signed-in users get Plan & billing and Sign out in the sidebar footer', async () => {
  const container = await renderMenu('admin');
  const buttons = [...container.querySelectorAll('button')];
  const signOut = buttons.find((button) =>
    button.textContent?.includes('Sign out')
  );
  assert.ok(signOut, 'expected a Sign out button');
  await click(signOut);
  assert.equal(signOuts, 1);

  const plan = buttons.find((button) =>
    button.textContent?.includes('Plan & billing')
  );
  assert.ok(plan, 'expected a Plan & billing button');
  await click(plan);
  assert.equal(planOpens, 1);
});

test('No account actions when there is no account session', async () => {
  const container = await renderMenu('admin', 'Local User', false);
  const buttons = [...container.querySelectorAll('button')];
  assert.equal(
    buttons.some((button) => button.textContent?.includes('Sign out')),
    false
  );
  assert.equal(
    buttons.some((button) => button.textContent?.includes('Plan & billing')),
    false
  );
});
