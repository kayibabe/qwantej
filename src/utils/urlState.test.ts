import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAppSearch, parseAppUrlState } from './urlState.ts';

test('unknown tabs fall back to the slate', () => {
  assert.equal(parseAppUrlState('?tab=nope').tab, 'slate');
  assert.equal(parseAppUrlState('?tab=roi').tab, 'slate');
  assert.equal(parseAppUrlState('?tab=analytics').tab, 'analytics');
});

test('folded tabs land on their new page and sub-section', () => {
  const pickGuide = parseAppUrlState('?tab=pick-guide');
  assert.equal(pickGuide.tab, 'slate');
  assert.equal(pickGuide.section, 'pick-shortlist');

  const sources = parseAppUrlState('?tab=sources');
  assert.equal(sources.tab, 'analytics');
  assert.equal(sources.section, 'sources');

  const activity = parseAppUrlState('?tab=activity');
  assert.equal(activity.tab, 'saved');
  assert.equal(activity.section, 'performance');
});

test('dates are validated and fall back to the supplied default', () => {
  assert.equal(parseAppUrlState('?date=2026-11-22').date, '2026-11-22');
  assert.equal(parseAppUrlState('?date=javascript:alert', '2026-11-21').date, '2026-11-21');
});

test('ROI research deep links land on Analytics research evidence', () => {
  const direct = parseAppUrlState('?tab=roi-research');
  assert.equal(direct.tab, 'analytics');
  assert.equal(direct.section, 'research');

  for (const section of ['overview', 'cards', 'table', 'combination-roi']) {
    const state = parseAppUrlState(`?tab=positive-reads&section=${section}`);
    assert.equal(state.tab, 'analytics');
    assert.equal(state.section, 'research');
  }
  assert.equal(parseAppUrlState('?tab=positive-reads').tab, 'positive-reads');
});

test('interim combination ROI links open Analytics research evidence', () => {
  const state = parseAppUrlState('?tab=combination-roi');
  assert.equal(state.tab, 'analytics');
  assert.equal(state.section, 'research');
});

test('legacy Ticket Review links land on the Slate ticket section', () => {
  const state = parseAppUrlState('?tab=acca&date=2026-11-22');
  assert.equal(state.tab, 'slate');
  assert.equal(state.section, 'ticket');
  assert.equal(state.date, '2026-11-22');
});

test('search round-trips tab, date, preset and section', () => {
  const state = {
    tab: 'analytics' as const,
    date: '2026-11-22',
    preset: 'safe' as const,
    section: 'markets',
  };
  assert.deepEqual(parseAppUrlState(buildAppSearch(state)), state);
});

test('default preset is omitted from the URL', () => {
  assert.equal(
    buildAppSearch({ tab: 'slate', preset: 'default' }),
    '?tab=slate'
  );
});
