import type { AiCompletePayload } from './aiReportModel';

/**
 * The AI pipeline runs server-side as soon as a study is uploaded. The worklist
 * only reads its state back from four study-level metadata flags and, once the
 * image analysis is done, asks the PACS to build the report.
 *
 *   analyzing ──► analyzed ──► queued ──► generating ──► ready
 *       │                          │           │
 *       ▼                          └───────────┴──► reportFailed
 *   analysisFailed
 */

export type AnalysisProgress = {
  status?: string;
  total?: number;
  analyzed?: number;
  skipped?: number;
  failed?: number;
  pending?: number;
  message?: string;
  [key: string]: any;
};

export type ReportProgress = {
  step?: number;
  total_steps?: number;
  status?: string;
  message?: string;
  [key: string]: any;
};

export type AiStudyFlags = {
  isMedGemmaAnalysisDone?: string;
  medGemmaAnalysisProgress?: string;
  isMedGemmaReportGenerated?: string;
  reportGenerationProgress?: string;
};

export type AiStage =
  | 'none'
  | 'analyzing'
  | 'analysisFailed'
  | 'analyzed'
  | 'queued'
  | 'generating'
  | 'reportFailed'
  | 'ready';

/** What the worklist has learned about a study since the row was fetched. */
export type AiLiveState = {
  analysisProgress?: AnalysisProgress | null;
  reportProgress?: ReportProgress | null;
  reportReady?: boolean;
  triggered?: boolean;
  error?: string;
  /**
   * A re-analysis was started from this viewer (1.6.61): until a new report is
   * ready the study follows its analysis, whatever the row's "report generated"
   * flag (fetched before the re-analysis) still says.
   */
  reanalysis?: boolean;
};

export type AiStudyState = {
  stage: AiStage;
  analysis: AnalysisProgress | null;
  report: ReportProgress | null;
  error?: string;
};

export const ACTIVE_STAGES: AiStage[] = ['analyzing', 'queued', 'generating'];

export const STAGE_LABELS: Record<AiStage, string> = {
  none: 'Not analyzed',
  analyzing: 'Analyzing',
  analysisFailed: 'Analysis failed',
  analyzed: 'Analysis complete',
  queued: 'Report queued',
  generating: 'Generating report',
  reportFailed: 'Report failed',
  ready: 'AI report ready',
};

type NormalizedStatus = 'done' | 'failed' | 'running' | '';

export function isYes(value: unknown) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  return text === 'yes' || text === 'true';
}

export function normalizeStatus(status: unknown): NormalizedStatus {
  const text = String(status ?? '')
    .trim()
    .toLowerCase();
  if (!text) {
    return '';
  }
  // `incomplete`: the analysis finished but some frames failed. It is final, and
  // the report can still be built from the frames that succeeded.
  if (
    ['done', 'complete', 'completed', 'success', 'succeeded', 'finished', 'incomplete'].includes(
      text
    )
  ) {
    return 'done';
  }
  if (['error', 'failed', 'failure', 'cancelled', 'canceled'].includes(text)) {
    return 'failed';
  }
  return 'running';
}

/**
 * The PACS stores these values as JSON strings, and the report text inside them
 * arrives with markdown escapes such as `\—` that are not legal JSON escapes.
 * Legal escapes (including `\\`) are kept; an illegal one loses its backslash,
 * which is also what a markdown renderer would have done with it.
 */
export function repairJsonEscapes(text: string) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])?/g, (match, escape) =>
    escape ? match : ''
  );
}

export function parseJsonLenient<T = any>(value: unknown): T | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'object') {
    return value as T;
  }
  if (typeof value !== 'string') {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    try {
      return JSON.parse(repairJsonEscapes(value));
    } catch {
      return null;
    }
  }
}

export function parseAnalysisProgress(value: unknown) {
  return parseJsonLenient<AnalysisProgress>(value);
}

export function parseReportProgress(value: unknown) {
  return parseJsonLenient<ReportProgress>(value);
}

/**
 * Analysis waiting for the AI server (plugin, Gate 2 2026-12-18: MedGemma not
 * answering - GPU stopped or starting; the study is read when it answers).
 */
export function isAnalysisWaiting(analysis: AnalysisProgress | null) {
  return (
    String(analysis?.status ?? '')
      .trim()
      .toLowerCase() === 'waiting'
  );
}

/** Analysis that finished with some frames failed (PACS status `incomplete`). */
export function isAnalysisIncomplete(analysis: AnalysisProgress | null) {
  return (
    String(analysis?.status ?? '')
      .trim()
      .toLowerCase() === 'incomplete'
  );
}

export function deriveAiState(flags: AiStudyFlags, live: AiLiveState = {}): AiStudyState {
  const analysis =
    live.analysisProgress !== undefined
      ? live.analysisProgress
      : parseAnalysisProgress(flags.medGemmaAnalysisProgress);
  const report =
    live.reportProgress !== undefined
      ? live.reportProgress
      : parseReportProgress(flags.reportGenerationProgress);
  const reportStatus = normalizeStatus(report?.status);
  const analysisStatus = normalizeStatus(analysis?.status);
  const state = (stage: AiStage, error?: string): AiStudyState => ({
    stage,
    analysis,
    report,
    error,
  });

  if (live.reportReady) {
    return state('ready');
  }
  // Re-analysis (1.6.61): analysing until the new analysis is done, then
  // "analyzed" (the worklist then starts the new report); a report started
  // after it is followed below like any other.
  if (live.reanalysis && !live.triggered && !live.error) {
    if (analysisStatus === 'done') {
      return state('analyzed');
    }
    if (analysisStatus === 'failed') {
      return state('analysisFailed', analysis?.message || 'Image analysis failed.');
    }
    return state('analyzing');
  }
  // A run started from this viewer (Regenerate) is queued, running or failed
  // until polling sees it finish: the study's "report generated" flag and the
  // stored progress still describe the previous report. Before, the dialog
  // stayed "ready", loaded the previous result at once and kept it, and a
  // failed run was hidden behind it (2026-10-31).
  if (live.triggered || live.error) {
    if (live.error) {
      return state('reportFailed', live.error);
    }
    if (reportStatus === 'failed') {
      return state('reportFailed', report?.message || 'Report generation failed.');
    }
    return state(reportStatus === 'running' ? 'generating' : 'queued');
  }
  if (isYes(flags.isMedGemmaReportGenerated) || reportStatus === 'done') {
    return state('ready');
  }
  if (reportStatus === 'failed') {
    return state('reportFailed', report?.message || 'Report generation failed.');
  }
  if (reportStatus === 'running') {
    return state('generating');
  }
  if (isYes(flags.isMedGemmaAnalysisDone) || analysisStatus === 'done') {
    return state('analyzed');
  }
  if (analysisStatus === 'failed') {
    return state('analysisFailed', analysis?.message || 'Image analysis failed.');
  }
  if (analysisStatus === 'running') {
    return state('analyzing');
  }
  return state('none');
}

/** Frames accounted for, including the ones the model skipped or failed on. */
export function getAnalysisPercent(analysis: AnalysisProgress | null) {
  const total = Number(analysis?.total) || 0;
  if (normalizeStatus(analysis?.status) === 'done') {
    return 100;
  }
  if (!total) {
    return 0;
  }
  const processed =
    (Number(analysis?.analyzed) || 0) +
    (Number(analysis?.skipped) || 0) +
    (Number(analysis?.failed) || 0);
  return Math.min(100, Math.round((processed / total) * 100));
}

/** A running step counts as half done, so step 1 of 4 does not read as 25% finished. */
export function getReportPercent(report: ReportProgress | null) {
  if (normalizeStatus(report?.status) === 'done') {
    return 100;
  }
  const total = Number(report?.total_steps) || 0;
  const step = Number(report?.step) || 0;
  if (!total || !step) {
    return 0;
  }
  return Math.min(99, Math.round(((step - 0.5) / total) * 100));
}

export function describeAnalysis(analysis: AnalysisProgress | null) {
  if (!analysis) {
    return '';
  }
  if (isAnalysisWaiting(analysis)) {
    return analysis.message || 'Waiting for the AI server; the study is read when it answers';
  }
  const total = Number(analysis.total) || 0;
  const analyzed = Number(analysis.analyzed) || 0;
  const skipped = Number(analysis.skipped) || 0;
  const failed = Number(analysis.failed) || 0;
  const parts = [total ? `${analyzed} of ${total} frames analyzed` : `${analyzed} frames analyzed`];
  if (skipped) {
    parts.push(`${skipped} skipped`);
  }
  if (failed) {
    parts.push(`${failed} failed`);
  }
  return parts.join(' · ');
}

export function describeReportStep(report: ReportProgress | null) {
  if (!report) {
    return '';
  }
  const step = Number(report.step) || 0;
  const total = Number(report.total_steps) || 0;
  const position = step && total ? `Step ${step} of ${total}` : '';
  return [position, report.message].filter(Boolean).join(' — ');
}

// ---------------------------------------------------------------------------
// PACS endpoints
// ---------------------------------------------------------------------------

type RequestOptions = {
  baseUrl: string;
  studyInstanceUid: string;
  authHeaders?: string;
  signal?: AbortSignal;
};

function studyUrl(baseUrl: string, studyInstanceUid: string, path: string) {
  return `${baseUrl.replace(/\/?$/, '/')}studies/${encodeURIComponent(studyInstanceUid)}/${path}`;
}

async function pacsRequest(url: string, authHeaders: string | undefined, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(authHeaders ? { Authorization: authHeaders } : {}),
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const error = new Error(`Request failed with HTTP ${response.status}`) as Error & {
      status?: number;
    };
    error.status = response.status;
    throw error;
  }

  return response;
}

/** Reads one study metadata key; the PACS answers `{ "<key>": "<value>" }`. */
async function fetchMetadataValue(key: string, options: RequestOptions) {
  const response = await pacsRequest(
    studyUrl(options.baseUrl, options.studyInstanceUid, `metadata/${key}`),
    options.authHeaders,
    { signal: options.signal }
  );
  const body = parseJsonLenient<Record<string, unknown>>(await response.text());
  return body && typeof body === 'object' && key in body ? body[key] : body;
}

/**
 * Starts a report run. headInjury (plugin 1.6.37): the "Head injury" box - the
 * plugin then reads head CT images in the bone window for fractures and writes
 * the trauma checklist, even when the DICOM request records no injury.
 */
export async function triggerReportGeneration(
  options: RequestOptions & { headInjury?: boolean; clinicalHistory?: string }
) {
  const url = studyUrl(options.baseUrl, options.studyInstanceUid, 'generate-report');
  // clinical_history (plugin 1.6.39): the patient's history from teleapp; injury
  // words in it ("RTA", "fall", "head injury") turn the head-injury reading on.
  const body: Record<string, unknown> = {};
  if (options.headInjury !== undefined) {
    body.head_injury = options.headInjury;
  }
  if (options.clinicalHistory) {
    body.clinical_history = options.clinicalHistory;
  }
  try {
    return await pacsRequest(url, options.authHeaders, {
      method: 'POST',
      signal: options.signal,
      ...(Object.keys(body).length
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
  } catch (error) {
    // Some deployments expose the trigger as GET only.
    if ((error as { status?: number }).status === 405) {
      return pacsRequest(url, options.authHeaders, { signal: options.signal });
    }
    throw error;
  }
}

/**
 * Why a study cannot be re-analysed now, "" when it can (1.6.61): not while the
 * AI is working on it, and not once a radiologist accepted the AI draft (as
 * Regenerate).
 */
export function reanalysisBlockedReason(state: AiStudyState, reviewDecision?: string | null) {
  if (ACTIVE_STAGES.includes(state.stage)) {
    return 'The AI is working on this study';
  }
  if (reviewDecision === 'accepted') {
    return 'A radiologist accepted the AI draft';
  }
  return '';
}

/** The question asked before a re-analysis. */
export function reanalysisConfirmText(state: AiStudyState) {
  const total = Number(state.analysis?.total) || 0;
  const images = total ? `All ${total} images` : 'All images';
  return (
    `Re-analyze this study with the AI?\n\n${images} will be read again (this takes several minutes), and a ` +
    'new AI report is generated when the analysis finishes. The current AI draft is replaced and the AI ' +
    'findings may change.\n\nTo rewrite the report from the same analysis instead, use Regenerate in the AI report.'
  );
}

/**
 * Starts a re-analysis of every image of the study (1.6.61, plugin
 * POST .../medgemma-analyze {"fresh": true}); answers the number of images.
 * A study the AI is already working on is refused (HTTP 409).
 */
export async function triggerReanalysis(options: RequestOptions & { headInjury?: boolean }): Promise<number> {
  const url = studyUrl(options.baseUrl, options.studyInstanceUid, 'medgemma-analyze');
  // head_injury (plugin, Gate 2 2026-12-18): the "Treat as head injury" choice,
  // kept by the plugin for the report it starts itself when the analysis
  // completes; an older plugin ignores it and the worklist sends it with the
  // report request instead.
  const body: Record<string, unknown> = { fresh: true };
  if (options.headInjury !== undefined) {
    body.head_injury = options.headInjury;
  }
  try {
    const response = await pacsRequest(url, options.authHeaders, {
      method: 'POST',
      signal: options.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const answer = parseJsonLenient<{ fresh_instances?: number }>(await response.text());
    return Number(answer?.fresh_instances) || 0;
  } catch (error) {
    if ((error as { status?: number }).status === 409) {
      throw new Error('the AI is already analysing this study or writing its report; try again when it has finished');
    }
    throw error;
  }
}

export type AiCancelTarget = 'analysis' | 'report';
export type AiCancelStatus = 'cancelling' | 'cancelled' | 'not_running';

/**
 * Cancels the study's image analysis or report run (plugin 2026-12-28,
 * POST .../ai-cancel {"what"}). "cancelling": the run stops at its next step
 * (the images being read finish first); "cancelled": nothing was running any
 * more (a run left "started" by a server restart, a study on the waiting list)
 * and the stored status now says cancelled; "not_running": nothing to cancel.
 * A plugin without the route answers 404 / 405.
 */
export async function cancelAiRun(options: RequestOptions & { what: AiCancelTarget }): Promise<AiCancelStatus> {
  const url = studyUrl(options.baseUrl, options.studyInstanceUid, 'ai-cancel');
  try {
    const response = await pacsRequest(url, options.authHeaders, {
      method: 'POST',
      signal: options.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ what: options.what }),
    });
    const answer = parseJsonLenient<{ status?: string }>(await response.text());
    const status = String(answer?.status || '');
    return status === 'cancelling' || status === 'cancelled' ? status : 'not_running';
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 404 || status === 405) {
      throw new Error('this PACS does not support cancelling yet (plugin update needed)');
    }
    if (status === 403) {
      throw new Error('you are not allowed to cancel AI runs');
    }
    throw error;
  }
}

/** The run was cancelled by a user (progress status "cancelled"). */
export function isCancelled(progress: { status?: string } | null | undefined) {
  return ['cancelled', 'canceled'].includes(
    String(progress?.status ?? '')
      .trim()
      .toLowerCase()
  );
}

/**
 * What a user cancelled, when the study's stopped stage is a cancel and not a
 * failure (normalizeStatus reads "cancelled" as failed). The stage's message
 * decides: a later viewer-side error (live.error) is a failure.
 */
export function cancelledTarget(state: AiStudyState): AiCancelTarget | null {
  const text = state.error || '';
  if (state.stage === 'reportFailed') {
    return /\bcancel+ed\b/i.test(text) || (!text && isCancelled(state.report)) ? 'report' : null;
  }
  if (state.stage === 'analysisFailed') {
    return /\bcancel+ed\b/i.test(text) || (!text && isCancelled(state.analysis)) ? 'analysis' : null;
  }
  return null;
}

/**
 * A failure message as the dialog shows it: one plain sentence, and the raw
 * text (URLs, HTTP codes, exception names) as details behind "Technical
 * details". The raw text came straight from the plugin ("Report generation
 * failed: 422 Client Error: Unprocessable Entity for url: https://...") and
 * its long unbroken URL pushed the dialog's buttons out of line.
 */
export function describeAiError(raw: string | undefined | null, fallback: string) {
  const text = String(raw || '').trim();
  if (!text) {
    return { summary: fallback, details: '' };
  }
  const plain = (summary: string) => ({ summary, details: text });
  if (/cancel+ed by/i.test(text)) {
    // "Report generation cancelled by <user> - press Try again ...": the card's
    // own buttons say what can be done next.
    return { summary: text.replace(/\s+-\s+.*$/, '').replace(/\.?$/, '.'), details: '' };
  }
  if (/server restart/i.test(text)) {
    return plain('The server restarted while the AI was working on this study. Start it again.');
  }
  if (/\b401\b|unauthori[sz]ed/i.test(text)) {
    return plain('The AI service refused the request (not authorised). The lab\'s AI key may be wrong or expired: contact support.');
  }
  if (/\b403\b|forbidden/i.test(text)) {
    return plain('The AI service refused the request (not permitted): contact support.');
  }
  if (/\b422\b|unprocessable/i.test(text)) {
    return plain('The AI service could not read the request: the PACS and the AI service versions do not match. Contact support.');
  }
  if (/timed? ?out|timeout|took too long/i.test(text)) {
    return plain('The AI service took too long to answer. Try again in a few minutes.');
  }
  if (/connection|unreachable|max retries|name or service|could not be reached/i.test(text)) {
    return plain('The AI service could not be reached. Check that the AI server is running, then try again.');
  }
  if (/\b5\d\d\b|bad gateway|service unavailable|internal server error/i.test(text)) {
    return plain('The AI service had an error or was not available. Try again in a few minutes.');
  }
  // Anything else: the message without URLs, cut at a sentence.
  const cleaned = text.replace(/\s*(for url:?\s*)?https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  const short = cleaned.length > 220 ? `${cleaned.slice(0, 217).replace(/\s+\S*$/, '')}…` : cleaned;
  return { summary: short || fallback, details: short === text ? '' : text };
}

export async function fetchReportProgress(options: RequestOptions) {
  return parseReportProgress(await fetchMetadataValue('reportGenerationProgress', options));
}

export async function fetchAnalysisProgress(options: RequestOptions) {
  return parseAnalysisProgress(await fetchMetadataValue('medGemmaAnalysisProgress', options));
}

export async function fetchReportResult(options: RequestOptions): Promise<AiCompletePayload> {
  const payload = parseJsonLenient<AiCompletePayload>(
    await fetchMetadataValue('reportGenerationResult', options)
  );

  if (!payload || typeof payload !== 'object') {
    throw new Error('The AI report is empty or could not be read.');
  }
  if (normalizeStatus(payload.status) === 'failed') {
    throw new Error(payload.message || 'The AI report finished with an error.');
  }

  return payload;
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read the frame image.'));
    reader.readAsDataURL(blob);
  });
}

export type FrameImages = {
  original: string;
  heatmap: string;
  annotated: string;
};

async function fetchImageDataUrl(url: string, authHeaders?: string, signal?: AbortSignal) {
  const response = await pacsRequest(url, authHeaders, {
    signal,
    headers: { Accept: 'image/png,image/*' },
  });
  return blobToDataUrl(await response.blob());
}

/** A missing image is expected (not every frame has every layer), not an error. */
function optional(request: Promise<string>) {
  return request.catch(() => '');
}

/** Where the analysis service writes its PNGs, and the route the viewer's domain serves them on. */
const AI_ANALYSIS_DIR = '/var/lib/orthanc/ai-analysis/';
const AI_ANALYSIS_FILES_ROUTE = '/ai-analysis-files/';

/**
 * Maps a saved analysis path to its URL on the viewer's domain:
 * `/var/lib/orthanc/ai-analysis/<study>/series_3/<frame>_heatmap.png` →
 * `/ai-analysis-files/<study>/series_3/<frame>_heatmap.png`. Anything outside
 * that folder maps to `''`.
 */
export function toAiAnalysisFileUrl(path?: string) {
  if (!path || !path.startsWith(AI_ANALYSIS_DIR)) {
    return '';
  }
  const segments = path.slice(AI_ANALYSIS_DIR.length).split('/');
  if (!segments.every(segment => segment && segment !== '.' && segment !== '..')) {
    return '';
  }
  return AI_ANALYSIS_FILES_ROUTE + segments.map(encodeURIComponent).join('/');
}

/** Tries each URL in turn and returns the first image that loads. */
async function fetchFirstImage(urls: string[], authHeaders?: string, signal?: AbortSignal) {
  let lastError: unknown = new Error('No image URL');
  for (const url of urls.filter(Boolean)) {
    try {
      return await fetchImageDataUrl(url, authHeaders, signal);
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * The stored report leaves every image out of `reportGenerationResult`; the
 * PACS keeps them on disk and serves them per frame from
 * `studies/{uid}/ai-image/{instanceId}/{original|heatmap|annotated}`.
 * `frame_key` is the Orthanc instance ID.
 *
 * All three images are read first from their saved paths under
 * `/ai-analysis-files/` (`original_output_path`, `output_path`,
 * `gemini_annotated_output_path`), falling back to the ai-image route where
 * that is not served. The original falls back last to Orthanc's own
 * `/instances/{id}/preview` (one level above the DICOMweb root) for results
 * saved before the PACS kept the original: that one shows the full CT range,
 * not the window the AI saw.
 *
 * Data URIs rather than object URLs: the printed report, the DOC export and the
 * sandboxed beta viewer all embed images as HTML strings.
 */
export async function fetchFrameImages({
  baseUrl,
  studyInstanceUid,
  instanceId,
  heatmapPath,
  annotatedPath,
  originalPath,
  authHeaders,
  signal,
}: {
  baseUrl: string;
  studyInstanceUid: string;
  instanceId: string;
  heatmapPath?: string;
  annotatedPath?: string;
  originalPath?: string;
  authHeaders?: string;
  signal?: AbortSignal;
}): Promise<FrameImages> {
  const imageUrl = (kind: keyof FrameImages) =>
    studyUrl(baseUrl, studyInstanceUid, `ai-image/${encodeURIComponent(instanceId)}/${kind}`);
  const orthancRoot = baseUrl.replace(/\/?$/, '/').replace(/dicom-web\/$/, '');
  const previewUrl = `${orthancRoot}instances/${encodeURIComponent(instanceId)}/preview`;

  const [original, heatmap, annotated] = await Promise.all([
    // The saved frame first (as the AI saw it: brain window for head CT), so
    // "Original" and "AI marking" show the same grey levels; /preview, which
    // stretches the full CT range, only for results saved before it existed.
    fetchFirstImage(
      [toAiAnalysisFileUrl(originalPath), imageUrl('original'), previewUrl],
      authHeaders,
      signal
    ),
    optional(
      fetchFirstImage(
        [toAiAnalysisFileUrl(heatmapPath), imageUrl('heatmap')],
        authHeaders,
        signal
      )
    ),
    optional(
      fetchFirstImage(
        [toAiAnalysisFileUrl(annotatedPath), imageUrl('annotated')],
        authHeaders,
        signal
      )
    ),
  ]);

  return { original, heatmap, annotated };
}
