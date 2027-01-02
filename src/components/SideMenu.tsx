import { useRef, useState } from 'react';
import {
  Bookmark,
  CalendarDays,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CreditCard,
  FlaskConical,
  LayoutGrid,
  LogOut,
  MoreHorizontal,
  Sparkles,
  Target,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  navigationForRole,
  PLAN_LABELS,
  type ActiveTab,
  type ResolvedNavItem,
} from '../types/navigation.ts';
import type { UserRole } from '../types/user.ts';
import { BrandMark } from './BrandMark.tsx';
import { useModalBehavior } from './ui/useModalBehavior.ts';

interface SideMenuProps {
  activeTab: ActiveTab;
  role: UserRole;
  /** Full display name of the signed-in user (falls back to the local identity). */
  userName: string;
  /** True only when a real account session exists; hides account actions otherwise. */
  signedIn?: boolean;
  onSignOut?: () => void;
  onOpenPlan?: () => void;
  onSelectTab: (tab: ActiveTab) => void;
  savedCount: number;
  /** Legs on the working ticket; zero once that ticket is archived. */
  ticketLegCount: number;
  open: boolean;
  onClose: () => void;
  onOpenMenu: () => void;
}

const TAB_ICONS: Record<ActiveTab, typeof CalendarDays> = {
  slate: CalendarDays,
  acca: ClipboardList,
  'positive-reads': Target,
  'roi-research': FlaskConical,
  'formula-research': FlaskConical,
  'admin-rulebook-research': FlaskConical,
  'admin-picks-review': ClipboardList,
  'admin-card-board': LayoutGrid,
  saved: Bookmark,
  analytics: ChartColumn,
  ai: Sparkles,
  'admin-users': Users,
};

const PLAN_BADGE_CLASSES: Record<UserRole, string> = {
  free: 'bg-slate-100 text-slate-700',
  pro: 'bg-emerald-100 text-emerald-800',
  admin: 'bg-amber-100 text-amber-800',
};

/** Mobile bottom-bar destinations: the most frequent jobs plus a More drawer. */
const MOBILE_TABS: readonly ActiveTab[] = ['slate', 'saved', 'analytics'];

export function SideMenu({
  activeTab,
  role,
  userName,
  signedIn = false,
  onSignOut,
  onOpenPlan,
  onSelectTab,
  savedCount,
  ticketLegCount,
  open,
  onClose,
  onOpenMenu,
}: SideMenuProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // App passes a fresh onClose each render; the hook keeps the modal effect
  // from re-running (and stealing focus) while the menu stays open.
  const [openSubGroups, setOpenSubGroups] = useState<Record<string, boolean>>({});

  const groups = navigationForRole(role);

  const handleSelect = (item: ResolvedNavItem) => {
    onSelectTab(item.id);
    onClose();
  };

  useModalBehavior({
    open,
    onClose,
    dialogRef,
    openerFallbackSelector: '[aria-label="Open navigation menu"]',
    filterAriaHidden: true,
  });

  const navContent = (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4">
        {groups.map((group) => (
          <div key={group.id} className="pb-3">
            <p
              title={group.description}
              className="px-3 pb-1.5 pt-1 text-xs font-semibold uppercase tracking-wide text-slate-500"
            >
              {group.label}
            </p>
            {group.subGroups?.map((subGroup) => {
              const key = `${group.id}:${subGroup.id}`;
              const isOpen = openSubGroups[key] ?? false;
              return (
                <div key={subGroup.id} className="pb-2">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenSubGroups((current) => ({ ...current, [key]: !isOpen }))
                    }
                    aria-expanded={isOpen}
                    aria-controls={`${key}-nav`}
                    title={subGroup.description}
                    className="flex w-full items-center gap-2 rounded-lg px-3 pb-1 pt-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-600 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="min-w-0 truncate">{subGroup.label}</span>
                  </button>
                  {isOpen && (
                    <nav
                      id={`${key}-nav`}
                      aria-label={`${subGroup.label} navigation`}
                      className="mt-1 space-y-1"
                    >
                      {subGroup.items.map((item) => {
                        const isActive = activeTab === item.id;
                        const Icon = TAB_ICONS[item.id];
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelect(item)}
                            aria-current={isActive ? 'page' : undefined}
                            title={item.description}
                            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                              isActive
                                ? 'bg-emerald-50 font-semibold text-emerald-800'
                                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                            }`}
                          >
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive ? 'text-emerald-700' : 'text-slate-600'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 truncate">{item.label}</span>
                          </button>
                        );
                      })}
                    </nav>
                  )}
                </div>
              );
            })}
            {group.items.length > 0 && (
              <nav aria-label={`${group.label} navigation`} className="space-y-1">
                {group.items.map((item) => {
                  const isActive = activeTab === item.id;
                  const Icon = TAB_ICONS[item.id];
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelect(item)}
                      aria-current={isActive ? 'page' : undefined}
                      title={item.description}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                        isActive
                          ? 'bg-emerald-50 font-semibold text-emerald-800'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 truncate">{item.label}</span>
                      {item.id === 'saved' && savedCount > 0 && (
                        <span
                          className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                            isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {savedCount}
                        </span>
                      )}
                      {item.id === 'slate' && ticketLegCount > 0 && (
                        <span
                          title={`${ticketLegCount} legs on the current ticket`}
                          className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                            isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {ticketLegCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            )}
          </div>
        ))}
      </div>

      <div className="shrink-0 border-t border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600">
            <UserRound className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-slate-900" title={userName}>
              {userName}
            </span>
            <span
              title={`${PLAN_LABELS[role]} tier`}
              className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${PLAN_BADGE_CLASSES[role]}`}
            >
              {PLAN_LABELS[role]}
            </span>
          </span>
        </div>
        {signedIn && (onOpenPlan || onSignOut) && (
          <div className="mt-3 flex gap-2">
            {onOpenPlan && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPlan();
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                <CreditCard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Plan &amp; billing
              </button>
            )}
            {onSignOut && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSignOut();
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Sign out
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );

  return (
    <>
      <aside className="fixed top-16 bottom-0 left-0 z-30 hidden page-menu flex-col border-r border-slate-200 bg-white sm:flex">
        {navContent}
      </aside>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={onClose}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Workspace navigation"
            className="absolute inset-y-0 left-0 flex w-[min(18rem,85vw)] flex-col border-r border-slate-200 bg-white shadow-2xl"
          >
            <div className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 px-4">
              <span className="flex min-w-0 items-center gap-2.5">
                <BrandMark className="h-8 w-8" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-lg font-bold leading-tight tracking-tight text-slate-900">
                    QwantEj
                  </span>
                  <span className="truncate text-[11px] font-medium leading-tight text-slate-500">
                    Built on evidence, not hunches.
                  </span>
                </span>
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close navigation menu"
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {navContent}
          </div>
        </div>
      )}

      {/* Mobile bottom navigation: the highest-frequency jobs stay one tap away. */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-slate-200 bg-white sm:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {MOBILE_TABS.map((tab) => {
          const isActive = activeTab === tab;
          const Icon = TAB_ICONS[tab];
          const label =
            tab === 'slate'
              ? 'Slate'
              : tab === 'analytics'
                ? 'Analytics'
                : 'Saved';
          const badge =
            tab === 'slate'
              ? ticketLegCount
              : tab === 'saved'
                ? savedCount
                : 0;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => onSelectTab(tab)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-emerald-700 ${
                isActive ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span>{label}</span>
              {badge > 0 && (
                <span className="absolute right-[calc(50%-1.5rem)] top-1 rounded-full bg-emerald-700 px-1.5 text-[10px] font-semibold leading-4 text-white tabular-nums">
                  {badge}
                </span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="More navigation"
          aria-expanded={open}
          className="flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium text-slate-500 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-emerald-700"
        >
          <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>

    </>
  );
}
