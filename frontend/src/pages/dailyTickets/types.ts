export interface DailyTicketsPageProps {
  date: string;
  initialTab?: DailyTab;
  /** "overview" is the public decision page; "research" is the internal strategy lab. */
  mode?: "overview" | "research";
  onTabChange?: (tab: DailyTab) => void;
  onUpgrade?: () => void;
}

export type DailyTab =
  | "tickets"
  | "picks"
  | "published"
  | "fixtures"
  | "passed"
  | "odds-policy"
  | "market-roi"
  | "band-mix";

export type MatchDisplayState =
  "finished" | "live" | "scheduled" | "postponed" | "cancelled" | "abandoned" | "awarded";

export type SelectionDisplayState = "won" | "lost" | "void" | "inplay" | "pending";
