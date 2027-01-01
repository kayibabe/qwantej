import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANALYTICS_SECTIONS,
  canAccessAnalyticsSection,
  visibleAnalyticsSections,
} from './AnalyticsSectionNav.tsx';

const PRO_ONLY = [
  'featured',
  'markets',
  'hit-rate',
  'locked-rules',
  'acca-80',
  'rulebook',
  'filters',
  'replay',
  'research',
] as const;

test('Free sees only core Analytics tabs', () => {
  const ids = visibleAnalyticsSections('free').map((section) => section.id);
  for (const id of PRO_ONLY) {
    assert.equal(ids.includes(id), false, `${id} must be hidden from Free`);
    assert.equal(canAccessAnalyticsSection('free', id), false);
  }
  assert.deepEqual(ids, [
    'summary',
    'performance',
    'settled',
    'methodology',
    'sources',
  ]);
});

test('Pro and Admin unlock every Analytics tab', () => {
  for (const role of ['pro', 'admin'] as const) {
    assert.equal(
      visibleAnalyticsSections(role).length,
      ANALYTICS_SECTIONS.length
    );
    for (const section of ANALYTICS_SECTIONS) {
      assert.equal(
        canAccessAnalyticsSection(role, section.id),
        true,
        `${role} should open ${section.id}`
      );
    }
  }
});
