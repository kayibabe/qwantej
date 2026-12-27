import { useEffect, useRef, useState } from 'react';
import type {
  DeepAnalysisResponse,
  Fixture,
  GroundingSource,
} from '../types/fixtures.ts';
import { apiFetch } from '../utils/api.ts';

/**
 * Per-matchday on-demand match report state. Resets when the matchday changes
 * and discards responses that land after the user has moved on.
 */
export function useDeepAnalysis(
  selectedDate: string,
  viewSlate: { date: string } | null
) {
  const [deepAnalyses, setDeepAnalyses] = useState<
    Record<string, DeepAnalysisResponse>
  >({});
  const [analyzingIds, setAnalyzingIds] = useState<Record<string, boolean>>({});
  const [analysisErrors, setAnalysisErrors] = useState<Record<string, string>>(
    {}
  );
  const [extraSources, setExtraSources] = useState<GroundingSource[]>([]);
  // Deep analyses and their sources belong to one matchday only.
  const analysisDateRef = useRef(selectedDate);
  analysisDateRef.current = selectedDate;
  useEffect(() => {
    setDeepAnalyses({});
    setAnalyzingIds({});
    setAnalysisErrors({});
    setExtraSources([]);
  }, [selectedDate]);

  const handleRequestDeepAnalysis = async (fixture: Fixture) => {
    const requestedDate = viewSlate?.date ?? selectedDate;
    setAnalyzingIds((prev) => ({ ...prev, [fixture.id]: true }));
    setAnalysisErrors((prev) => {
      const next = { ...prev };
      delete next[fixture.id];
      return next;
    });

    try {
      const typed = await apiFetch<DeepAnalysisResponse>('/api/fixtures/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fixtureId: fixture.id,
          homeTeam: fixture.homeTeam,
          awayTeam: fixture.awayTeam,
          competition: fixture.competition,
          date: requestedDate,
        }),
      });
      // A response for a date the user has left is discarded with its state.
      if (analysisDateRef.current !== requestedDate) return;
      setDeepAnalyses((prev) => ({ ...prev, [fixture.id]: typed }));
      if (typed.sources?.length) {
        setExtraSources((prev) => {
          const existing = new Set(prev.map((s) => s.uri));
          const additions = typed.sources.filter((s) => !existing.has(s.uri));
          return [...prev, ...additions];
        });
      }
    } catch (err) {
      if (analysisDateRef.current !== requestedDate) return;
      setAnalysisErrors((prev) => ({
        ...prev,
        [fixture.id]:
          err instanceof Error ? err.message : 'Unable to fetch live match report.',
      }));
    } finally {
      if (analysisDateRef.current === requestedDate) {
        setAnalyzingIds((prev) => ({ ...prev, [fixture.id]: false }));
      }
    }
  };

  return {
    deepAnalyses,
    analyzingIds,
    analysisErrors,
    extraSources,
    handleRequestDeepAnalysis,
  };
}
