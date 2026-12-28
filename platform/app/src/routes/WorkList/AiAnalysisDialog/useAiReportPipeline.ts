import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AiCompletePayload } from './aiReportModel';
import {
  ACTIVE_STAGES,
  AiLiveState,
  AiStudyFlags,
  AiCancelStatus,
  AiCancelTarget,
  AiStudyState,
  cancelAiRun,
  deriveAiState,
  fetchAnalysisProgress,
  fetchFrameImages,
  FrameImages,
  fetchReportProgress,
  fetchReportResult,
  isAnalysisIncomplete,
  normalizeStatus,
  triggerReanalysis,
  triggerReportGeneration,
} from './aiPipeline';

type PipelineStudy = AiStudyFlags & { studyInstanceUid: string };

type Options = {
  studies: PipelineStudy[];
  /** PACS DICOMweb root, e.g. `/pacs/dicom-web/`. */
  baseUrl?: string;
  authHeaders?: string;
  /** Ask the PACS for a report as soon as a study's image analysis finishes. */
  autoGenerate?: boolean;
  /**
   * The patient's clinical history (teleapp) for a study, sent with every
   * report request; "" when there is none or it cannot be read.
   */
  clinicalHistory?: (studyInstanceUid: string) => Promise<string>;
  pollIntervalMs?: number;
};

const TRIGGERED_STORAGE_KEY = 'aiReportTriggeredStudies';
/** Report generation calls an LLM; a full page of finished studies should not start at once. */
const MAX_CONCURRENT_AUTO_REPORTS = 2;
/** A queued report whose progress never appears is treated as not started (~2 min). */
const MAX_EMPTY_QUEUED_POLLS = 6;
const MAX_CONSECUTIVE_POLL_FAILURES = 5;

function readTriggered(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(TRIGGERED_STORAGE_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function writeTriggered(triggered: Set<string>) {
  try {
    sessionStorage.setItem(TRIGGERED_STORAGE_KEY, JSON.stringify([...triggered]));
  } catch {
    // Storage is a convenience: without it a reload may re-request a report.
  }
}

/**
 * Tracks the automated AI pipeline for every study on the current worklist page.
 *
 * Row flags from `/allstudies` are the starting point; one shared poller then
 * follows every study that is still moving (analyzing, queued, generating), so
 * a page of 25 studies costs at most one request per active study per tick
 * rather than a timer per row. Polling pauses while the tab is hidden.
 */
export default function useAiReportPipeline({
  studies,
  baseUrl,
  authHeaders,
  autoGenerate = true,
  pollIntervalMs = 25000,
  clinicalHistory,
}: Options) {
  const [live, setLive] = useState<Record<string, AiLiveState>>({});
  const [triggered, setTriggered] = useState<Set<string>>(readTriggered);
  const resultCache = useRef(new Map<string, Promise<AiCompletePayload>>());
  const frameCache = useRef(new Map<string, Promise<FrameImages>>());
  const inFlight = useRef(new Set<string>());
  const emptyPolls = useRef(new Map<string, number>());
  const pollFailures = useRef(new Map<string, number>());
  // The "Treat as head injury" choice made with a re-analysis, used for the
  // report started when that analysis finishes (1.6.61).
  const pendingHeadInjury = useRef(new Map<string, boolean>());

  const states = useMemo(() => {
    const next: Record<string, AiStudyState> = {};
    studies.forEach(study => {
      const uid = study.studyInstanceUid;
      if (uid) {
        next[uid] = deriveAiState(study, {
          ...live[uid],
          triggered: live[uid]?.triggered ?? triggered.has(uid),
        });
      }
    });
    return next;
  }, [studies, live, triggered]);

  const statesRef = useRef(states);
  statesRef.current = states;

  const patchLive = useCallback((uid: string, patch: AiLiveState) => {
    setLive(current => ({ ...current, [uid]: { ...current[uid], ...patch } }));
  }, []);

  const markTriggered = useCallback((uid: string, value: boolean) => {
    setTriggered(current => {
      const next = new Set(current);
      if (value) {
        next.add(uid);
      } else {
        next.delete(uid);
      }
      writeTriggered(next);
      return next;
    });
  }, []);

  // A report run rewrites a study's frame images under the same paths, so the
  // images cached for the study are dropped whenever its result is requested
  // again (earlier case E1 2026-10-30: the PDF showed the previous run's markings).
  const forgetFrames = useCallback((uid: string) => {
    for (const key of [...frameCache.current.keys()]) {
      if (key.startsWith(`${uid}:`)) {
        frameCache.current.delete(key);
      }
    }
  }, []);

  // headInjury: the AI dialog's "Head injury" box (sent to the plugin; leaving
  // it out lets the plugin decide from the DICOM request alone).
  const generateReport = useCallback(
    async (uid: string, { headInjury }: { headInjury?: boolean } = {}) => {
      if (!baseUrl || !authHeaders || inFlight.current.has(`trigger:${uid}`)) {
        return;
      }
      inFlight.current.add(`trigger:${uid}`);
      emptyPolls.current.delete(uid);
      pollFailures.current.delete(uid);
      resultCache.current.delete(uid);
      forgetFrames(uid);
      markTriggered(uid, true);
      patchLive(uid, {
        triggered: true,
        error: undefined,
        reportReady: false,
        reportProgress: null,
      });

      try {
        // A history that cannot be read does not hold the report back.
        const history = clinicalHistory ? await clinicalHistory(uid).catch(() => '') : '';
        await triggerReportGeneration({
          baseUrl,
          studyInstanceUid: uid,
          authHeaders,
          headInjury,
          clinicalHistory: history,
        });
      } catch (error) {
        patchLive(uid, {
          triggered: false,
          error: `Could not start report generation (${error instanceof Error ? error.message : 'unknown error'
            }).`,
        });
      } finally {
        inFlight.current.delete(`trigger:${uid}`);
      }
    },
    [authHeaders, baseUrl, clinicalHistory, forgetFrames, markTriggered, patchLive]
  );

  // Re-analysis (1.6.61): every image read again, then a new report - started
  // by the effect below when the analysis finishes, as after an upload. Rejects
  // with the reason when the PACS refuses (the AI is already working on it).
  const reanalyze = useCallback(
    async (uid: string, { headInjury }: { headInjury?: boolean } = {}) => {
      if (!baseUrl || !authHeaders) {
        throw new Error('the PACS URL is not configured');
      }
      if (inFlight.current.has(`reanalyze:${uid}`)) {
        return;
      }
      inFlight.current.add(`reanalyze:${uid}`);
      try {
        const total = await triggerReanalysis({ baseUrl, studyInstanceUid: uid, authHeaders, headInjury });
        emptyPolls.current.delete(uid);
        pollFailures.current.delete(uid);
        resultCache.current.delete(uid);
        forgetFrames(uid);
        markTriggered(uid, false);
        if (headInjury === undefined) {
          pendingHeadInjury.current.delete(uid);
        } else {
          pendingHeadInjury.current.set(uid, headInjury);
        }
        patchLive(uid, {
          reanalysis: true,
          triggered: false,
          error: undefined,
          reportReady: false,
          reportProgress: null,
          analysisProgress: { status: 'started', total, analyzed: 0, skipped: 0, failed: 0, pending: total },
        });
      } finally {
        inFlight.current.delete(`reanalyze:${uid}`);
      }
    },
    [authHeaders, baseUrl, forgetFrames, markTriggered, patchLive]
  );

  // Cancel (2026-12-28): asks the PACS to stop the study's analysis or report
  // run. When nothing is running any more (a run left "started" by a server
  // restart), the stored status is read at once instead of at the next tick.
  const cancel = useCallback(
    async (uid: string, what: AiCancelTarget): Promise<AiCancelStatus> => {
      if (!baseUrl || !authHeaders) {
        throw new Error('the PACS URL is not configured');
      }
      const request = { baseUrl, studyInstanceUid: uid, authHeaders };
      const status = await cancelAiRun({ ...request, what });
      if (status !== 'cancelling') {
        try {
          if (what === 'analysis') {
            patchLive(uid, { analysisProgress: await fetchAnalysisProgress(request) });
          } else {
            const reportProgress = await fetchReportProgress(request);
            if (normalizeStatus(reportProgress?.status) !== 'running') {
              markTriggered(uid, false);
            }
            patchLive(uid, { reportProgress, triggered: false });
          }
        } catch {
          // The next poll reads it.
        }
      }
      return status;
    },
    [authHeaders, baseUrl, markTriggered, patchLive]
  );

  const loadReportResult = useCallback(
    (uid: string, { force = false } = {}) => {
      if (!baseUrl) {
        return Promise.reject(new Error('The PACS URL is not configured.'));
      }
      if (force || !resultCache.current.has(uid)) {
        forgetFrames(uid);
        const request = fetchReportResult({ baseUrl, studyInstanceUid: uid, authHeaders });
        // A failed load must not stick: the next open should try again.
        request.catch(() => resultCache.current.delete(uid));
        resultCache.current.set(uid, request);
      }
      return resultCache.current.get(uid) as Promise<AiCompletePayload>;
    },
    [authHeaders, baseUrl, forgetFrames]
  );

  const loadFrameImages = useCallback(
    (
      studyInstanceUid: string,
      instanceId: string,
      paths: { heatmapPath?: string; annotatedPath?: string; originalPath?: string } = {}
    ) => {
      if (!baseUrl) {
        return Promise.reject(new Error('The PACS URL is not configured.'));
      }
      // One instance can be marked by several series (brain, subdural and bone
      // windows, head CT screen), each with images of its own (1.6.42).
      const key = `${studyInstanceUid}:${instanceId}:${paths.originalPath || ''}:${paths.heatmapPath || ''}`;
      if (!frameCache.current.has(key)) {
        const request = fetchFrameImages({
          baseUrl,
          studyInstanceUid,
          instanceId,
          ...paths,
          authHeaders,
        });
        // A frame without its AI layers is not cached: the PACS may not serve
        // them yet (route not deployed, report still writing its PNGs), and a
        // cached miss would hide them until the page is reloaded.
        request
          .then(images => {
            if (!images.heatmap && !images.annotated) {
              frameCache.current.delete(key);
            }
          })
          .catch(() => frameCache.current.delete(key));
        frameCache.current.set(key, request);
      }
      return frameCache.current.get(key) as Promise<FrameImages>;
    },
    [authHeaders, baseUrl]
  );

  // Start reports for studies whose analysis has finished, a few at a time.
  // Since Gate 2 (2026-12-18) the plugin starts the report itself when the
  // analysis completes (AI_AUTO_REPORT); this request then gets
  // "already_in_progress" and the worklist follows that run. It still starts
  // reports where the plugin did not (older plugins, the setting off).
  useEffect(() => {
    if (!autoGenerate || !baseUrl || !authHeaders) {
      return;
    }
    const values = Object.entries(states);
    let slots =
      MAX_CONCURRENT_AUTO_REPORTS -
      values.filter(([, state]) => state.stage === 'queued' || state.stage === 'generating').length;

    for (const [uid, state] of values) {
      if (slots <= 0) {
        break;
      }
      // Not after an incomplete analysis (1.6.43): a report built from the images
      // that were read would read as complete; "Generate" stays available, and
      // the plugin reads the missing images again first.
      if (state.stage === 'analyzed' && !isAnalysisIncomplete(state.analysis) && !triggered.has(uid)) {
        slots -= 1;
        const headInjury = pendingHeadInjury.current.get(uid);
        pendingHeadInjury.current.delete(uid);
        generateReport(uid, headInjury === undefined ? {} : { headInjury });
      }
    }
  }, [authHeaders, autoGenerate, baseUrl, generateReport, states, triggered]);

  const hasActiveStudies = Object.values(states).some(state =>
    ACTIVE_STAGES.includes(state.stage)
  );

  useEffect(() => {
    if (!hasActiveStudies || !baseUrl || !authHeaders) {
      return;
    }
    const controller = new AbortController();

    const pollStudy = async (uid: string, state: AiStudyState) => {
      const key = `poll:${uid}`;
      if (inFlight.current.has(key) || inFlight.current.has(`trigger:${uid}`)) {
        return;
      }
      inFlight.current.add(key);
      const request = { baseUrl, studyInstanceUid: uid, authHeaders, signal: controller.signal };

      try {
        if (state.stage === 'analyzing') {
          patchLive(uid, { analysisProgress: await fetchAnalysisProgress(request) });
        } else {
          const reportProgress = await fetchReportProgress(request);
          const status = normalizeStatus(reportProgress?.status);

          if (!reportProgress && state.stage === 'queued') {
            const count = (emptyPolls.current.get(uid) || 0) + 1;
            emptyPolls.current.set(uid, count);
            if (count >= MAX_EMPTY_QUEUED_POLLS) {
              markTriggered(uid, false);
              patchLive(uid, {
                triggered: false,
                error: 'Report generation did not start. Try again.',
              });
            }
          } else {
            emptyPolls.current.delete(uid);
            patchLive(uid, { reportProgress, reportReady: status === 'done' });
            if (status === 'done' || status === 'failed') {
              markTriggered(uid, false);
            }
          }
        }
        pollFailures.current.delete(uid);
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        const failures = (pollFailures.current.get(uid) || 0) + 1;
        pollFailures.current.set(uid, failures);
        if (failures >= MAX_CONSECUTIVE_POLL_FAILURES && state.stage !== 'analyzing') {
          markTriggered(uid, false);
          patchLive(uid, {
            triggered: false,
            error: `Lost track of report progress (${error instanceof Error ? error.message : 'network error'
              }).`,
          });
        }
      } finally {
        inFlight.current.delete(key);
      }
    };

    const tick = () => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      Object.entries(statesRef.current).forEach(([uid, state]) => {
        if (ACTIVE_STAGES.includes(state.stage)) {
          pollStudy(uid, state);
        }
      });
    };

    tick();
    const intervalId = window.setInterval(tick, pollIntervalMs);
    document.addEventListener('visibilitychange', tick);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [authHeaders, baseUrl, hasActiveStudies, markTriggered, patchLive, pollIntervalMs]);

  const getState = useCallback(
    (uid: string): AiStudyState =>
      statesRef.current[uid] || { stage: 'none', analysis: null, report: null },
    []
  );

  return { states, getState, generateReport, reanalyze, cancel, loadReportResult, loadFrameImages };
}
