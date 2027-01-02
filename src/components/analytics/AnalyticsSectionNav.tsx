import { TabNav } from '../ui/TabNav.tsx';
import { canAccess } from '../../types/navigation.ts';
import type { UserRole } from '../../types/user.ts';

export const ANALYTICS_SECTIONS = [
  { id: 'summary', label: 'Summary' },
  { id: 'performance', label: 'My Performance' },
  { id: 'featured', label: 'Featured', minRole: 'pro' },
  { id: 'markets', label: 'Markets', minRole: 'pro' },
  { id: 'hit-rate', label: 'Hit-rate screen', minRole: 'pro' },
  { id: 'locked-rules', label: 'Fixed rules', minRole: 'pro' },
  { id: 'acca-80', label: '80% acca', minRole: 'pro' },
  { id: 'rulebook', label: 'Daily stats screen', minRole: 'pro' },
  { id: 'settled', label: 'Settled' },
  { id: 'filters', label: 'Slate filters', minRole: 'pro' },
  { id: 'replay', label: 'Replay', minRole: 'pro' },
  { id: 'research', label: 'Research evidence', minRole: 'pro' },
  { id: 'methodology', label: 'Methodology & safety' },
  { id: 'sources', label: 'Sources' },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  minRole?: UserRole;
}>;

export type AnalyticsSectionId = (typeof ANALYTICS_SECTIONS)[number]['id'];

/** Unknown or stale deep links land on the summary page. */
export function resolveAnalyticsSection(
  value: string | undefined
): AnalyticsSectionId {
  return ANALYTICS_SECTIONS.some((section) => section.id === value)
    ? (value as AnalyticsSectionId)
    : 'summary';
}

/** Sections a plan may see in the Analytics tab strip. */
export function visibleAnalyticsSections(role: UserRole) {
  return ANALYTICS_SECTIONS.filter(
    (section) =>
      !('minRole' in section) || canAccess(role, { minRole: section.minRole })
  );
}

/** Whether a deep link may open this Analytics section on the given plan. */
export function canAccessAnalyticsSection(
  role: UserRole,
  id: AnalyticsSectionId
): boolean {
  const section = ANALYTICS_SECTIONS.find((entry) => entry.id === id);
  if (!section) return false;
  return !('minRole' in section) || canAccess(role, { minRole: section.minRole });
}

export function analyticsSectionLabel(id: AnalyticsSectionId): string {
  return ANALYTICS_SECTIONS.find((section) => section.id === id)?.label ?? id;
}

interface AnalyticsSectionNavProps {
  activeId: AnalyticsSectionId;
  onSelect: (id: AnalyticsSectionId) => void;
  role?: UserRole;
}

/** Tab strip for the individual analytics pages, filtered by plan. */
export function AnalyticsSectionNav({
  activeId,
  onSelect,
  role = 'free',
}: AnalyticsSectionNavProps) {
  return (
    <TabNav
      items={visibleAnalyticsSections(role)}
      activeId={activeId}
      onSelect={onSelect}
      label="Analytics pages"
    />
  );
}
