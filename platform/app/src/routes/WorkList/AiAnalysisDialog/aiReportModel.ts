/**
 * Data model for the AI analysis stream payload.
 *
 * The analyze endpoint returns two parallel descriptions of the same study:
 *
 *  - `findings_summary` — the narrative layer. One entry per reported finding,
 *    carrying a stable `finding_id` (BRN-M-01), region, severity and the
 *    measurement the narrative model wrote down.
 *  - `series_with_findings[].heatmaps[].anomaly_regions` — the image layer. The
 *    measurement and score recovered directly from pixel analysis, plus a
 *    normalised `bbox` locating it on the frame.
 *
 * Both layers are keyed on `frame_key`. They routinely disagree, and the report
 * format requires that disagreement to be preserved and flagged rather than
 * silently reconciled, so this module joins them without collapsing them.
 */

export type AiAnomalyRegion = {
  name?: string;
  confidence?: number;
  severity?: string;
  description?: string;
  size_estimate?: string;
  bbox?: number[];
  /** Width x height of the marked box in mm, from DICOM pixel spacing (ai-analysis 1.6.5+). */
  extent_mm?: number[];
  extent_basis?: string;
  /**
   * CT numbers measured in the box by the PACS plugin. blood_box / spot_box
   * (plugin 1.6.48): where the largest blood-range patch and the densest
   * calcium spot lie, normalised like bbox.
   */
  density?: {
    inside_fraction?: number;
    blood_patch_mm2?: number | null;
    inside_blood_patch_mm2?: number | null;
    blood_box?: number[] | null;
    spot_box?: number[] | null;
    [key: string]: any;
  };
};

export type AiHeatmap = {
  frame_key?: string;
  anomaly_regions?: AiAnomalyRegion[];
  original_image_b64?: string;
  heatmap_image_b64?: string;
  gemini_annotated_image_b64?: string;
  summary?: string;
  output_path?: string;
  gemini_annotated_output_path?: string;
  /** The frame as the AI saw it (head CT: brain window), saved by the PACS plugin. */
  original_output_path?: string;
  /** Patient direction at each image edge, from DICOM orientation (ai-analysis 1.6.25+). */
  orientation_labels?: { top?: string; bottom?: string; left?: string; right?: string };
  /** Anatomical slice number of the frame in its series, and the series length (plugin 1.6.25+). */
  slice_number?: number;
  total_slices?: number;
  analysis_json_path?: string;
  /** Attached during collection so a heatmap can name its own series. */
  seriesId?: string;
  seriesLabel?: string;
  modality?: string;
  [key: string]: any;
};

export type AiFindingSummary = {
  finding_id?: string;
  region?: string;
  series?: string;
  modality?: string;
  name?: string;
  /**
   * Display name set by the study review (ai-analysis 1.6.36), e.g. a
   * haemorrhage the model called a "mass"; `name` stays the key to the images.
   */
  label?: string;
  /**
   * Study review tier (ai-analysis 1.6.36): confirmed / verify / physiological
   * (1.6.37, a normal calcification listed as an observation).
   */
  tier?: string;
  /** Stated on its own in the Impression (ai-analysis 1.6.36): always gets a table row. */
  key_finding?: boolean;
  /**
   * Where its heatmap blob goes (ai-analysis 1.6.48): "blood" on the blood
   * patch measured in the box, "calcium" on the dense spot, "" on the box.
   */
  heat_basis?: string;
  /** Where the focus lies on its image, measured from the pixels (ai-analysis 1.6.51). */
  position_text?: string;
  /** First and last image the finding was reported on (plugin 1.6.51). */
  image_range?: number[];
  /** The model's own name and words, and its other names - technical appendix only (1.6.51). */
  ai_name?: string;
  ai_words?: string;
  merged_names?: string[];
  /** Head CT screen findings (ai-analysis 1.6.41): measured thickness and top-to-bottom extent in mm. */
  measured_thickness_mm?: number | null;
  measured_extent_mm?: number | null;
  /** ai-analysis 1.6.69: enlarged ventricles measured in 3D (Evans index). */
  measured_evans_index?: number | null;
  /**
   * ai-analysis 1.6.57 (narrative_check.urgency_rank): 0 blood or a possible
   * acute infarct, 1 air inside the skull, 2 another time-critical reading,
   * 3 the rest. Sorted on after the severity, as the Impression orders them.
   */
  urgency?: number | null;
  /** Head CT screen air (ai-analysis 1.6.58): the measured area in mm², sorted on after the thickness. */
  measured_area_mm2?: number | null;
  /** ai-analysis 1.6.59 (the PDF's image page): what the AI also describes ("mass effect"). */
  associated?: string[];
  /** Top-to-bottom extent of the lesion over its images, mm (ai-analysis 1.6.59). */
  craniocaudal_mm?: number | null;
  /** No size shown: air in the soft tissues is not measured (radiologist 2026-11-29). */
  size_hidden?: boolean;
  severity?: string;
  confidence?: number;
  location?: string;
  size_estimate?: string;
  /** Measured size of the marked box, e.g. "32 × 28 mm" (ai-analysis 1.6.5+). */
  marked_box?: string;
  description?: string;
  frame_key?: string;
  /** The series the row's finding belongs to (ai-analysis 1.6.42): tells apart frames shared by several series. */
  series_id?: string;
  /**
   * One lesion reported on several slices (ai-analysis 1.6.33 study review):
   * the frame where its largest box was drawn, when that is not frame_key.
   */
  largest_view?: {
    frame_key?: string;
    name?: string;
    bbox?: number[];
    extent_mm?: number[];
    slice_number?: number;
    total_slices?: number;
  } | null;
};

export type AiCompletePayload = {
  study_id?: string;
  patient_info?: Record<string, any>;
  study_info?: Record<string, any>;
  series_with_findings?: any[];
  findings_summary?: AiFindingSummary[];
  /** Head CT screen measurements with no head injury recorded (ai-analysis 1.6.43), listed apart. */
  candidates_summary?: AiFindingSummary[];
  /** Images the AI actually read, and the images of the analysed series (plugin 1.6.43). */
  images_read?: number;
  images_total?: number;
  total_series_analyzed?: number;
  /** Every series in the study (plugin 1.6.27); total_series_analyzed is the ones the AI read. */
  total_series_in_study?: number;
  /** What this AI version does not detect in the study (ai-analysis 1.6.34; brain MRI, head CT). */
  limitations?: string[];
  total_frames_processed?: number;
  total_anomalies_found?: number;
  output_directory?: string;
  processing_errors?: string[];
  report?: {
    report_text?: string;
    output_path?: string;
    docx_output_path?: string;
    user_docx_output_path?: string;
    template_used?: string;
    [key: string]: any;
  };
  [key: string]: any;
};

export type Measurement = {
  /** Verbatim `size_estimate` from the payload. */
  raw: string;
  /** True when a millimetre value could be recovered. */
  measurable: boolean;
  /** Primary value in mm — the lower bound of a range. */
  mm: number | null;
  /** Upper bound in mm for ranges and second axis for `A x B` sizes. */
  mmMax: number | null;
  kind: 'single' | 'range' | 'product' | 'qualitative' | 'none';
  /** Presentation string: `15 mm (1.5 cm)`, or the raw text when qualitative. */
  display: string;
};

export type Consistency = 'match' | 'mismatch' | 'image-only' | 'narrative-only' | 'unmeasured';

export type EvidenceFinding = {
  findingId: string;
  name: string;
  region: string;
  severity: string;
  modality: string;
  seriesLabel: string;
  seriesId: string;
  location: string;
  description: string;
  frameKey: string;
  /** Name the image layer gave the region, when it differs from the narrative. */
  imageRegionName: string;
  imageMeasurement: Measurement;
  imageScore: number | null;
  narrativeMeasurement: Measurement;
  narrativeScore: number | null;
  consistency: Consistency;
  /** |image - narrative| in mm, when both layers measured. */
  differenceMm: number | null;
  bbox: number[] | null;
  /** Width and height of the marked box in mm (DICOM pixel spacing), or null. */
  boxMm: number[] | null;
  /** The lesion measured inside the box, for the heatmap (heatBoxOf), or null. */
  heatBox: number[] | null;
  /** "blood" / "calcium" when heatBox is set, else "". */
  heatBasis: string;
  /** Patient direction at each image edge, or null when unknown or oblique. */
  orientation: { top?: string; bottom?: string; left?: string; right?: string } | null;
  /** "Image 128/257" (anatomical order), or "" when unknown. */
  sliceLabel: string;
  originalImage: string;
  heatmapImage: string;
  annotatedImage: string;
  summary: string;
  /** False for normal-structure entries the models emit alongside findings. */
  isAnomaly: boolean;
  /** The same lesion's largest box, on another frame (second evidence image). */
  largestView?: LargestView | null;
  /**
   * The finding's other boxes on the same image (ai-analysis 1.6.52: one
   * "Calcifications" box on each choroid plexus); bbox / boxMm are the largest.
   */
  extraBoxes?: MarkedBox[];
  /** Study review tier of the summary row (AiFindingSummary.tier). */
  reviewTier?: string;
  /** Stated in the Impression (AiFindingSummary.key_finding). */
  keyFinding?: boolean;
  /** Measured by the head CT screen, not read by a model (no model score). */
  measured?: boolean;
  /** Its measured thickness in mm (null for air, measured by its spread). */
  measuredMm?: number | null;
  /** AiFindingSummary.urgency (null for results before ai-analysis 1.6.57). */
  urgency?: number | null;
  /** AiFindingSummary.measured_area_mm2: air has no thickness (ai-analysis 1.6.58). */
  measuredArea?: number | null;
  /** AiFindingSummary.associated / craniocaudal_mm (ai-analysis 1.6.59). */
  associated?: string[];
  craniocaudalMm?: number | null;
  /** Measured position words, image span, and the model's words (technical appendix). */
  positionText?: string;
  imageRange?: number[] | null;
  aiName?: string;
  aiWords?: string;
  mergedNames?: string[];
};

export type MarkedBox = {
  bbox: number[];
  boxMm: number[] | null;
  heatBox: number[] | null;
  heatBasis: string;
};

export type LargestView = {
  originalImage: string;
  bbox: number[];
  boxMm: number[] | null;
  heatBox: number[] | null;
  heatBasis: string;
  sliceLabel: string;
  orientation: { top?: string; bottom?: string; left?: string; right?: string } | null;
  /** The name the box was drawn for on that frame. */
  regionName: string;
  seriesLabel: string;
};

function orientationOf(heatmap?: AiHeatmap) {
  return heatmap?.orientation_labels &&
    ['top', 'bottom', 'left', 'right'].every(edge => heatmap.orientation_labels?.[edge])
    ? heatmap.orientation_labels
    : null;
}

// The smallest blood patch (mm2) the study review reads as blood (ai-analysis
// consolidation _BLOOD_PATCH_MM2, heat_style HEAT_MIN_BLOOD_MM2).
const HEAT_MIN_BLOOD_MM2 = 20;

/**
 * Where the heatmap blob goes inside a marked box (same rule as ai-analysis
 * heat_style.hotspot_box): the blood patch for a blood reading, the calcium
 * spot for a calcification, as the plugin measured them (1.6.48); null for
 * the box itself.
 */
export function heatBoxOf(region: AiAnomalyRegion | undefined, basis?: string): number[] | null {
  const density = region?.density;
  const box = basis === 'blood' ? density?.blood_box : basis === 'calcium' ? density?.spot_box : null;
  const ai = region?.bbox;
  const valid = (b?: number[] | null): b is number[] =>
    Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1];
  if (!valid(box) || !valid(ai)) {
    return null;
  }
  if (basis === 'blood') {
    const patch =
      typeof density?.inside_fraction === 'number' ? density.inside_blood_patch_mm2 : density?.blood_patch_mm2;
    if (typeof patch !== 'number' || patch < HEAT_MIN_BLOOD_MM2) {
      return null;
    }
  }
  const overlaps = Math.min(box[2], ai[2]) > Math.max(box[0], ai[0]) && Math.min(box[3], ai[3]) > Math.max(box[1], ai[1]);
  return overlaps ? box : null;
}

function boxArea(region: AiAnomalyRegion) {
  const extent = (region.extent_mm || []).filter(value => typeof value === 'number' && value > 0);
  if (extent.length === 2) {
    return extent[0] * extent[1];
  }
  const box = region.bbox || [];
  return box.length === 4 ? (box[2] - box[0]) * (box[3] - box[1]) : 0;
}

/**
 * Every box drawn on this image under the region's name, largest first
 * (1.6.52): the largest is the finding's box and size, as ai-analysis
 * narrative_check.marked_box_text gives it; the others are drawn too.
 */
function sameNameRegions(heatmap: AiHeatmap | undefined, region: AiAnomalyRegion | undefined) {
  if (!heatmap || !region) {
    return [];
  }
  const key = normalizeFindingKey(region.name);
  return (heatmap.anomaly_regions || [])
    .filter(
      candidate =>
        normalizeFindingKey(candidate.name) === key && Array.isArray(candidate.bbox) && candidate.bbox.length === 4
    )
    .sort((left, right) => boxArea(right) - boxArea(left));
}

function largestViewOf(finding: AiFindingSummary, heatmapsByFrame: Map<string, AiHeatmap[]>): LargestView | null {
  const view = finding.largest_view;
  const heatmap = heatmapOf(heatmapsByFrame, view?.frame_key, { series_id: finding.series_id, name: view?.name });
  if (!view || !heatmap || !Array.isArray(view.bbox) || view.bbox.length !== 4) {
    return null;
  }
  const region = (heatmap.anomaly_regions || []).find(
    candidate => normalizeFindingKey(candidate.name) === normalizeFindingKey(view.name)
  );
  const heatBox = heatBoxOf(region, finding.heat_basis);
  return {
    originalImage: heatmap.original_image_b64 || '',
    bbox: view.bbox,
    boxMm: Array.isArray(view.extent_mm) && view.extent_mm.length === 2 ? view.extent_mm : null,
    heatBox,
    heatBasis: heatBox ? finding.heat_basis || '' : '',
    sliceLabel: view.slice_number && view.total_slices ? `Image ${view.slice_number}/${view.total_slices}` : '',
    orientation: orientationOf(heatmap),
    regionName: view.name || '',
    seriesLabel: heatmap.seriesLabel || '',
  };
}

export type SeverityCounts = {
  critical: number;
  high: number;
  medium: number;
  low: number;
};

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

/** `size_estimate` values that carry no measurement at all. */
const NO_MEASUREMENT = /^(not measured|none|n\/?a|normal|unknown|not applicable|-{1,2})?$/i;

/** Values that describe a size in words rather than numbers. */
const QUALITATIVE_WORDS = /^(large|small|moderate|mild|tiny|massive|extensive|minimal)$/i;

function roundTo(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function trimNumber(value: number) {
  return String(roundTo(value, 1)).replace(/\.0$/, '');
}

function toMm(value: number, unit: string) {
  return /^cm$/i.test(unit) ? value * 10 : value;
}

/** Sub-centimetre sizes read better in mm alone than as `3 mm (0.3 cm)`. */
function formatMm(mm: number) {
  return mm >= 10 ? `${trimNumber(mm)} mm (${trimNumber(mm / 10)} cm)` : `${trimNumber(mm)} mm`;
}

function qualitativeMeasurement(raw: string): Measurement {
  return { raw, measurable: false, mm: null, mmMax: null, kind: 'qualitative', display: raw };
}

/**
 * Recovers a millimetre value from the free-text `size_estimate` the models
 * emit — `~1 cm`, `5-6 mm`, `~3.5 cm to 5 cm`, `~3.5 cm x 4 cm`, and so on.
 *
 * Percentages ("~50% of visible left hemisphere") and word sizes ("Large") are
 * real clinical content but are not measurements, so they are kept verbatim and
 * marked unmeasurable rather than being coerced into a number.
 */
export function parseMeasurement(raw?: string): Measurement {
  const text = (raw || '').trim();

  if (NO_MEASUREMENT.test(text)) {
    return { raw: text, measurable: false, mm: null, mmMax: null, kind: 'none', display: 'Not measured' };
  }

  if (QUALITATIVE_WORDS.test(text) || /%/.test(text) || /cannot be determined/i.test(text)) {
    return qualitativeMeasurement(text);
  }

  const tokens = Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*(mm|cm)?/gi));
  if (!tokens.length) {
    return qualitativeMeasurement(text);
  }

  // A range may state its unit only once (`3.5 cm to 5 cm` but also `5-6 mm`),
  // so an explicit unit anywhere in the string applies to the bare numbers too.
  const explicitUnit = tokens.map(token => token[2]).filter(Boolean).pop();
  if (!explicitUnit) {
    return qualitativeMeasurement(text);
  }

  const values = tokens.map(token => toMm(Number(token[1]), token[2] || explicitUnit));
  const isProduct = /[x×]/i.test(text);

  if (values.length === 1) {
    const mm = roundTo(values[0]);
    return {
      raw: text,
      measurable: true,
      mm,
      mmMax: mm,
      kind: 'single',
      display: formatMm(mm),
    };
  }

  const low = roundTo(Math.min(...values));
  const high = roundTo(Math.max(...values));

  if (isProduct) {
    return {
      raw: text,
      measurable: true,
      mm: high,
      mmMax: high,
      kind: 'product',
      display: `${trimNumber(low)} × ${trimNumber(high)} mm`,
    };
  }

  return {
    raw: text,
    measurable: true,
    mm: low,
    mmMax: high,
    kind: 'range',
    display:
      high >= 10
        ? `${trimNumber(low)}–${trimNumber(high)} mm (${trimNumber(low / 10)}–${trimNumber(
            high / 10
          )} cm)`
        : `${trimNumber(low)}–${trimNumber(high)} mm`,
  };
}

/**
 * The models enumerate every structure they inspect, so `findings_summary`
 * mixes real anomalies with negative statements ("No skull fracture") and plain
 * anatomy inventory ("The left pons is visualized"). Roughly half the entries in
 * a normal study are the latter, which drowns the actual findings.
 *
 * These patterns identify the non-findings. Anything not matched is treated as
 * an anomaly, so an unfamiliar phrasing errs towards being shown rather than
 * hidden.
 */
const NEGATIVE_NAME = /^\s*(no|normal|unremarkable|negative)\b/i;

const NEGATIVE_BODY = new RegExp(
  [
    /^\s*normal\b/, // "Normal calvarium."
    /^\s*unremarkable\b/,
    /no\s+evidence/,
    /within\s+normal\s+limits/,
    /no\s+significant/,
    /no\s+acute/,
    /no\s+focal/,
    /not\s+identified/,
    /showing\s+(?:a\s+)?normal\s+\w+/,
    /^\s*(?:no|normal)\b/,
    /^the\s+image\s+shows\s+a\s+ct\s+scan/,
  ]
    .map(pattern => pattern.source)
    .join('|'),
  'i'
);

/**
 * Matches a description that is *entirely* a statement of normality, such as
 * "The cerebral cortex appears normal." A trailing clause stops the match, so
 * "Multiple calcifications are present, likely incidental." stays a finding.
 */
const NORMAL_STATEMENT =
  /^\s*(the\s+)?[^.]{0,70}?\s+(?:is|are|appears?|appear|remains?|remain)\s+(?:to\s+be\s+)?(?:present|visible|visualized|visualised|seen|identified|patent|preserved|unremarkable|intact(?:\s+and\s+well[-\s]defined)?|within\s+normal\s+limits|normal(?:\s+in\s+[a-z\s,]+)?)\s*\.?\s*$/i;

/** True when a finding reports something abnormal rather than a normal structure. */
export function isAnomalyFinding(finding: {
  severity?: string;
  name?: string;
  description?: string;
}) {
  if (['critical', 'high', 'medium'].includes((finding.severity || 'low').toLowerCase())) {
    return true;
  }

  const name = (finding.name || '').trim();
  const description = (finding.description || '').trim();

  if (NEGATIVE_NAME.test(name)) {
    return false;
  }

  if (description && NEGATIVE_BODY.test(description)) {
    return false;
  }

  return !NORMAL_STATEMENT.test(description) && !NORMAL_STATEMENT.test(name);
}

export function getAnomalyFindings<T extends { severity?: string; name?: string; description?: string }>(
  findings: T[]
): T[] {
  return findings.filter(isAnomalyFinding);
}

export type EvidenceTier = 'measured' | 'reported';

export const TIER_LABELS: Record<EvidenceTier, string> = {
  measured: 'Marked on image',
  reported: 'Not marked',
};

const CALCIFICATION = /calcif/i;

/**
 * Findings below this severity are left out of the report altogether.
 *
 * The models rate roughly two thirds of a study "low", and on every study
 * reviewed so far none of those carried a measurement recoverable from the
 * image — so nothing verifiable is lost by excluding them.
 *
 * Calcifications are the exception: the radiologist review (2026-10-15)
 * requires them to be reported, and the analysis rates physiological ones
 * (pineal, choroid plexus) "low" on purpose.
 */
export function isReportableFinding(finding: {
  severity?: string;
  name?: string;
  keyFinding?: boolean;
  key_finding?: boolean;
}) {
  // A finding the Impression states always has its row and evidence page
  // (1.6.37; earlier case E2: a stated low-rated small-vessel change had neither).
  return (
    finding.keyFinding === true ||
    finding.key_finding === true ||
    (finding.severity || 'low').toLowerCase() !== 'low' ||
    CALCIFICATION.test(finding.name || '')
  );
}

/** A normal calcification the study review lists as an observation (ai-analysis 1.6.37). */
export function isPhysiological(finding: { reviewTier?: string }) {
  return finding.reviewTier === 'physiological';
}

// The AI is not validated to call a study normal (MRI radiologist feedback
// 2026-10-30): the narrative's own sentence, never "no anomalies".
export const NO_FINDING_HEADLINE = 'No AI finding passed the automated checks';

/**
 * The study result line (PDF cover, beta report page): what the Impression
 * states (ai-analysis 1.6.36 key_finding; before it, every row of the table),
 * then the low-priority rest and the physiological calcifications, which are
 * observations, not findings (1.6.37; earlier case E4, normal, read "6 distinct
 * findings"). grouped: the findings table rows.
 */
export function studyHeadline(
  payload: AiCompletePayload | null,
  grouped: { reviewTier?: string; keyFinding?: boolean }[]
) {
  // Images the AI could not read (plugin 1.6.43) come first: a headline from
  // part of the study must not read as the whole study.
  const read = payload?.images_read;
  const total = payload?.images_total;
  const unread =
    typeof read === 'number' && typeof total === 'number' && read < total
      ? read === 0
        ? `AI analysis failed: none of the ${total} images were read`
        : `AI analysis incomplete: ${read} of ${total} images read`
      : '';
  const keyed = (payload?.findings_summary || []).some(row => typeof row?.key_finding === 'boolean');
  const findingsOnly = grouped.filter(finding => !isPhysiological(finding));
  const stated = keyed ? findingsOnly.filter(finding => finding.keyFinding) : findingsOnly;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const lowPriority = findingsOnly.length - stated.length;
  const physiological = grouped.length - findingsOnly.length;
  return [
    unread,
    stated.length
      ? count(stated.length, 'finding stated in the Impression', 'findings stated in the Impression')
      : NO_FINDING_HEADLINE,
    lowPriority ? count(lowPriority, 'low-priority report listed', 'low-priority reports listed') : '',
    physiological
      ? count(physiological, 'physiological calcification noted', 'physiological calcifications noted')
      : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function getReportableFindings<T extends { severity?: string; name?: string; keyFinding?: boolean }>(
  findings: T[]
): T[] {
  return findings.filter(isReportableFinding);
}

/**
 * Sorts a finding by what a radiologist can actually do with it.
 *
 * `measured` can be verified against a picture — it has a recovered millimetre
 * value, a bounding box and a frame. `reported` is the narrative model asserting
 * something with no measurable evidence. Severity does not decide this: the
 * models rate almost everything 95% confident.
 */
export function getEvidenceTier(finding: {
  imageMeasurement: Measurement;
  bbox: number[] | null;
  originalImage: string;
  name: string;
  description: string;
  severity: string;
}): EvidenceTier {
  if (finding.bbox && finding.originalImage) {
    return 'measured';
  }

  return 'reported';
}

/** Words that carry no distinguishing meaning when matching two finding names. */
const NAME_NOISE = new Set([
  'the', 'a', 'an', 'of', 'in', 'and', 'with',
  'gland', 'region', 'area', 'areas', 'lobe',
  'image', 'imaging', 'scan', 'ct',
]);

/**
 * Collapses a finding name to a comparable key. "Pineal calcification" and
 * "Pineal gland calcification" reduce to the same key; so do "Artifact",
 * "Imaging Artifact" and "Image artifact".
 */
export function normalizeFindingKey(name?: string) {
  return (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.replace(/(ies|s)$/, ''))
    .filter(word => word && !NAME_NOISE.has(word))
    .sort()
    .join(' ');
}

export type GroupedFinding = EvidenceFinding & {
  tier: EvidenceTier;
  /** How many raw entries collapsed into this one. */
  occurrences: number;
  /** Every frame the same finding was reported on. */
  frameKeys: string[];
  seriesLabels: string[];
  locations: string[];
};

/** Results before ai-analysis 1.6.57 carry no urgency: all alike, order unchanged. */
function urgencyOf(finding: { urgency?: number | null }) {
  return typeof finding.urgency === 'number' ? finding.urgency : 3;
}

function tierRank(tier: EvidenceTier) {
  return ['measured', 'reported'].indexOf(tier);
}

/**
 * Merges the same finding reported on different slices and series into one row.
 *
 * The analysis runs per frame, so a single lesion surfaces once per slice it
 * appears on — a printed report carried the same pineal calcification four
 * times and the same brain mass twice off one frame. Entries merge when their
 * names reduce to the same key and they share either a frame or a region; the
 * best-evidenced instance is kept and the rest become an occurrence count.
 */
export function groupEvidenceFindings(evidence: EvidenceFinding[]): GroupedFinding[] {
  const groups = new Map<string, GroupedFinding>();

  evidence.forEach(finding => {
    const tier = getEvidenceTier(finding);
    const nameKey = normalizeFindingKey(finding.name);
    // Region keeps genuinely different sites apart; the frame catches the case
    // where one frame yields two names for the same thing.
    const key = `${nameKey}::${(finding.region || finding.frameKey || '').toLowerCase()}`;
    const existing = groups.get(key);

    if (!existing) {
      groups.set(key, {
        ...finding,
        tier,
        occurrences: 1,
        frameKeys: finding.frameKey ? [finding.frameKey] : [],
        seriesLabels: finding.seriesLabel ? [finding.seriesLabel] : [],
        locations: finding.location ? [finding.location] : [],
      });
      return;
    }

    existing.occurrences += 1;
    if (finding.frameKey && !existing.frameKeys.includes(finding.frameKey)) {
      existing.frameKeys.push(finding.frameKey);
    }
    if (finding.seriesLabel && !existing.seriesLabels.includes(finding.seriesLabel)) {
      existing.seriesLabels.push(finding.seriesLabel);
    }
    if (finding.location && !existing.locations.includes(finding.location)) {
      existing.locations.push(finding.location);
    }

    // Promote the better-evidenced instance to be the one shown: marked on an
    // image first, then one the study review did not flag for verification
    // (e.g. a tight box on the axial slice over a loose one on a reformat),
    // then the more severe.
    const flagged = (item: { description?: string }) => /^\[Verify:/.test(item.description || '');
    const sameTier = tierRank(tier) === tierRank(existing.tier);
    const betterTier = tierRank(tier) < tierRank(existing.tier);
    const sameTierUnflagged = sameTier && flagged(existing) && !flagged(finding);
    const sameTierMoreSevere =
      sameTier &&
      flagged(existing) === flagged(finding) &&
      compareSeverity(finding.severity, existing.severity) < 0;

    if (betterTier || sameTierUnflagged || sameTierMoreSevere) {
      const { occurrences, frameKeys, seriesLabels, locations } = existing;
      groups.set(key, {
        ...finding,
        tier,
        occurrences,
        frameKeys,
        seriesLabels,
        locations,
        keyFinding: Boolean(existing.keyFinding || finding.keyFinding),
      });
    } else if (finding.keyFinding) {
      existing.keyFinding = true;
    }
  });

  return Array.from(groups.values()).sort((left, right) => {
    const byTier = tierRank(left.tier) - tierRank(right.tier);
    if (byTier !== 0) {
      return byTier;
    }

    const bySeverity = compareSeverity(left.severity, right.severity);
    if (bySeverity !== 0) {
      return bySeverity;
    }
    // Blood before air inside the skull before the other time-critical
    // readings (ai-analysis 1.6.57; case 25: 4.5 mm² of air at the eyelid
    // came before her 91 ml bleed, both high, ordered by finding ID).
    const byUrgency = urgencyOf(left) - urgencyOf(right);
    if (byUrgency !== 0) {
      return byUrgency;
    }
    // Head CT screen findings: the largest first, as in the Impression (1.6.41).
    const byMeasured = (right.measuredMm ?? 0) - (left.measuredMm ?? 0);
    if (byMeasured !== 0) {
      return byMeasured;
    }
    // Air has no thickness: the largest area first (ai-analysis 1.6.58).
    const byArea = (right.measuredArea ?? 0) - (left.measuredArea ?? 0);
    if (byArea !== 0) {
      return byArea;
    }

    return left.findingId.localeCompare(right.findingId);
  });
}

/** Every reported anomaly, with image evidence attached wherever a frame resolved. */
export function buildAllFindingRecords(payload: AiCompletePayload | null) {
  return buildEvidenceFindings(payload, { requireEvidence: false }).filter(
    finding => finding.isAnomaly
  );
}

export function getTier(findings: GroupedFinding[], tier: EvidenceTier) {
  return findings.filter(finding => finding.tier === tier);
}

export function formatConfidence(confidence?: number | null) {
  if (confidence === null || confidence === undefined || Number.isNaN(Number(confidence))) {
    return 'Not scored';
  }

  const value = Number(confidence);
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(percent)}%`;
}

/**
 * A finding's score for display. Head CT screen findings (ai-analysis 1.6.39)
 * are measured from the CT numbers and have no model score: "Measured", not
 * the 100% their placeholder confidence would show (1.6.41).
 */
export function formatFindingScore(finding: { measured?: boolean }, confidence?: number | null) {
  return finding.measured ? 'Measured' : formatConfidence(confidence);
}

/** Detects the encoding so JPEG originals are not mislabelled as PNG. */
export function getImageSrc(base64?: string) {
  if (!base64) {
    return '';
  }

  if (base64.startsWith('data:')) {
    return base64;
  }

  const mime = base64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
  return `data:${mime};base64,${base64}`;
}

/**
 * `requireImage: false` keeps heatmaps whose pictures were not embedded — the
 * stored PACS result carries frame keys and regions but no base64 images, and
 * the frame key is still what ties a finding to its slice.
 */
export function collectHeatmaps(
  payload: AiCompletePayload | null,
  { requireImage = true }: { requireImage?: boolean } = {}
): AiHeatmap[] {
  if (!payload) {
    return [];
  }

  const direct: AiHeatmap[] = Array.isArray(payload.heatmaps) ? payload.heatmaps : [];
  const fromReport: AiHeatmap[] = Array.isArray(payload.report?.heatmaps)
    ? payload.report.heatmaps
    : [];
  const fromSeries: AiHeatmap[] = (payload.series_with_findings || []).flatMap(series => {
    const heatmaps: AiHeatmap[] = Array.isArray(series?.heatmaps) ? series.heatmaps : [];
    const modality = series?.modality_info?.modality || '';
    const description = series?.modality_info?.series_description || '';

    return heatmaps.map(heatmap => ({
      ...heatmap,
      seriesId: series?.series_id || '',
      modality,
      seriesLabel: [modality, description].filter(Boolean).join(' — '),
    }));
  });

  return [...direct, ...fromReport, ...fromSeries].filter(
    heatmap =>
      (!requireImage && heatmap?.frame_key) ||
      heatmap?.original_image_b64 ||
      heatmap?.heatmap_image_b64 ||
      heatmap?.gemini_annotated_image_b64
  );
}

function getSeriesLabel(series: any) {
  const info = series?.modality_info || {};
  return [info.modality, info.series_description].filter(Boolean).join(' — ');
}

/** Shortest unambiguous series tag for finding IDs: `CT3` for CT series 3. */
function getSeriesTag(series: any, index: number) {
  const info = series?.modality_info || {};
  return `${info.modality || 'S'}${info.series_number || index + 1}`;
}

/** Below this, two names share only incidental words ("right", "lung"). */
const MIN_FRAME_MATCH = 0.6;

/**
 * Rebuilds the narrative layer for results that arrive without
 * `findings_summary` — the report stored on the PACS keeps findings per series
 * (`series_with_findings[].findings`) and no frame reference on them.
 *
 * Each series finding is tied to a frame through the heatmap regions of the
 * same series: an exact or close name match wins, and a finding with no match
 * stays in the list without a frame rather than being attached to a guess.
 */
export function deriveFindingsSummary(payload: AiCompletePayload | null): AiFindingSummary[] {
  if (!payload) {
    return [];
  }

  return (payload.series_with_findings || []).flatMap((series, seriesIndex) => {
    // Suppressed findings (study review tier, ai-analysis 1.6.11+) stay in the
    // stored data for the audit but are never listed or reported.
    const findings: any[] = (Array.isArray(series?.findings) ? series.findings : []).filter(
      finding => finding?.tier !== 'suppressed'
    );
    const heatmaps: AiHeatmap[] = Array.isArray(series?.heatmaps) ? series.heatmaps : [];
    const seriesLabel = getSeriesLabel(series);
    const tag = getSeriesTag(series, seriesIndex);

    return findings.map((finding, findingIndex) => {
      let best: { frameKey?: string; score: number } = { score: 0 };
      heatmaps.forEach(heatmap => {
        (heatmap.anomaly_regions || []).forEach(region => {
          const score = nameSimilarity(region.name, finding.name);
          if (score > best.score) {
            best = { frameKey: heatmap.frame_key, score };
          }
        });
      });

      return {
        finding_id: `${tag}-${String(findingIndex + 1).padStart(2, '0')}`,
        region: finding.location || '',
        series: seriesLabel,
        modality: series?.modality_info?.modality || '',
        name: finding.name,
        severity: finding.severity,
        confidence: finding.confidence,
        location: finding.location,
        size_estimate: finding.size_estimate,
        description: finding.description,
        frame_key: best.score >= MIN_FRAME_MATCH ? best.frameKey : undefined,
      };
    });
  });
}

/**
 * Brings every result shape to the one this module was written against. The
 * live analysis stream sends `findings_summary`; the report stored on the
 * PACS does not, so it is derived. The input is not mutated.
 */
export function normalizeAiPayload(payload: AiCompletePayload | null): AiCompletePayload | null {
  if (!payload || payload.findings_summary?.length) {
    return payload;
  }

  const derived = deriveFindingsSummary(payload);
  return derived.length ? { ...payload, findings_summary: derived } : payload;
}

/**
 * The key of a frame's images and markings. One instance is read in several
 * windows (brain, subdural, bone) and measured by the head CT screen, each a
 * series of its own with the same frame_key (the instance ID): the series tells
 * them apart (1.6.42; case 32: the screen's left frontal collection was
 * shown with the brain series' calcification box on image 70). Results from
 * before 1.6.42 carry no series on the heatmaps listed outside a series.
 */
export function frameImageKey(item: { seriesId?: string; frame_key?: string; frameKey?: string }) {
  const frame = item.frame_key || item.frameKey || '';
  return item.seriesId && frame ? `${item.seriesId}|${frame}` : frame;
}

/**
 * The marking a finding points at: its own series' (series_id, ai-analysis
 * 1.6.42), else the one with the finding's own box, else one it was sent for
 * marking with, else the first.
 */
function heatmapOf(
  heatmapsByFrame: Map<string, AiHeatmap[]>,
  frameKey: string | undefined,
  finding: { series_id?: string; name?: string }
): AiHeatmap | undefined {
  const candidates = (frameKey && heatmapsByFrame.get(frameKey)) || [];
  if (candidates.length <= 1) {
    return candidates[0];
  }
  const key = normalizeFindingKey(finding.name);
  return (
    (finding.series_id && candidates.find(heatmap => heatmap.seriesId === finding.series_id)) ||
    candidates.find(heatmap =>
      (heatmap.anomaly_regions || []).some(region => normalizeFindingKey(region.name) === key)
    ) ||
    candidates.find(heatmap => attemptedNames(heatmap).some(name => normalizeFindingKey(name) === key)) ||
    candidates[0]
  );
}

/** A frame to fetch images for, with the saved paths of its AI layers. */
export type FrameImageRequest = {
  /** frameImageKey: where the fetched images are kept. */
  imageKey: string;
  /** The Orthanc instance ID. */
  frameKey: string;
  heatmapPath?: string;
  annotatedPath?: string;
  originalPath?: string;
};

/** Heatmap frames that carry a frame key but no embedded original image. */
export function getFramesMissingImages(payload: AiCompletePayload | null): FrameImageRequest[] {
  const frames = new Map<string, FrameImageRequest>();
  collectHeatmaps(payload, { requireImage: false })
    .filter(heatmap => heatmap.frame_key && !heatmap.original_image_b64)
    .forEach(heatmap => {
      const frameKey = heatmap.frame_key as string;
      const imageKey = frameImageKey(heatmap);
      const known = frames.get(imageKey);
      frames.set(imageKey, {
        imageKey,
        frameKey,
        heatmapPath: known?.heatmapPath || heatmap.output_path || '',
        annotatedPath: known?.annotatedPath || heatmap.gemini_annotated_output_path || '',
        originalPath: known?.originalPath || heatmap.original_output_path || '',
      });
    });
  return Array.from(frames.values());
}

export type FetchedFrameImages = { original?: string; heatmap?: string; annotated?: string };

/**
 * Copies fetched frame images into the heatmaps, so every consumer — tabs,
 * printed report, beta viewer — sees one payload. Embedded images win.
 */
export function withFrameImages(
  payload: AiCompletePayload | null,
  images: Record<string, FetchedFrameImages>
): AiCompletePayload | null {
  if (!payload || !Object.keys(images).length) {
    return payload;
  }

  const fill = (heatmap: AiHeatmap, seriesId?: string) => {
    const fetched = heatmap?.frame_key ? images[frameImageKey({ ...heatmap, seriesId })] : undefined;
    if (!fetched) {
      return heatmap;
    }
    return {
      ...heatmap,
      original_image_b64: heatmap.original_image_b64 || fetched.original || '',
      heatmap_image_b64: heatmap.heatmap_image_b64 || fetched.heatmap || '',
      gemini_annotated_image_b64: heatmap.gemini_annotated_image_b64 || fetched.annotated || '',
    };
  };

  return {
    ...payload,
    heatmaps: Array.isArray(payload.heatmaps)
      ? payload.heatmaps.map(heatmap => fill(heatmap))
      : payload.heatmaps,
    series_with_findings: (payload.series_with_findings || []).map(series =>
      Array.isArray(series?.heatmaps)
        ? { ...series, heatmaps: series.heatmaps.map(heatmap => fill(heatmap, series?.series_id || '')) }
        : series
    ),
  };
}

function normalizeName(value?: string) {
  return (value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Scores how well an image-level region matches a narrative finding. Both
 * layers name the same lesion independently ("Right frontal lobe lesion" vs
 * "Right frontal lobe hyperdense lesion"), so shared words decide the pairing.
 */
/** Finding names sent for marking on a frame: "Heatmap composite for CT: name1, name2". */
function attemptedNames(heatmap?: AiHeatmap) {
  const summary = String(heatmap?.summary || '');
  const colon = summary.indexOf(':');
  return colon < 0
    ? []
    : summary
        .slice(colon + 1)
        .split(',')
        .map(name => name.trim())
        .filter(Boolean);
}

/**
 * The marked region that belongs to this finding, or none. ai-analysis
 * 1.6.21+ names every box exactly after its finding. A finding the marking
 * step did not find ("not located") has no box of its own and never borrows
 * another finding's box on the same frame: two reports (2026-10-29) showed a
 * not-located basal ganglia calcification as "Marked on image" with the falx
 * calcification's box. Older results: a region whose name holds every word of
 * the finding's ("Right pineal calcification"), when only one does, or the
 * frame's only region when this finding was the only one sent for marking.
 */
function findOwnRegion(
  heatmap: AiHeatmap | undefined,
  finding: { name?: string; description?: string }
): AiAnomalyRegion | undefined {
  const regions = heatmap?.anomaly_regions || [];
  if (!regions.length || /not located on the image/i.test(finding.description || '')) {
    return undefined;
  }
  const key = normalizeFindingKey(finding.name);
  const exact = regions.find(region => normalizeFindingKey(region.name) === key);
  if (exact) {
    return exact;
  }
  const words = key.split(' ').filter(Boolean);
  const containing = regions.filter(region => {
    const regionWords = new Set(normalizeFindingKey(region.name).split(' '));
    return words.length > 0 && words.every(word => regionWords.has(word));
  });
  if (containing.length === 1) {
    return containing[0];
  }
  // The frame's only region, when this finding was the only one sent for
  // marking (Gemini renamed it): not when another finding was.
  const attempted = attemptedNames(heatmap);
  return regions.length === 1 &&
    (!attempted.length || (attempted.length === 1 && normalizeFindingKey(attempted[0]) === key))
    ? regions[0]
    : undefined;
}

function nameSimilarity(left?: string, right?: string) {
  const a = normalizeName(left);
  const b = normalizeName(right);

  if (!a || !b) {
    return 0;
  }

  if (a === b) {
    return 1;
  }

  const aWords = new Set(a.split(' '));
  const bWords = b.split(' ');
  const shared = bWords.filter(word => aWords.has(word)).length;

  return shared / Math.max(aWords.size, bWords.length);
}

function compareSeverity(left: string, right: string) {
  const leftIndex = SEVERITY_ORDER.indexOf((left || 'low').toLowerCase());
  const rightIndex = SEVERITY_ORDER.indexOf((right || 'low').toLowerCase());
  return (leftIndex < 0 ? SEVERITY_ORDER.length : leftIndex) -
    (rightIndex < 0 ? SEVERITY_ORDER.length : rightIndex);
}

/** Midpoint of a measurement's interval — the value the two layers are compared on. */
function representativeMm(measurement: Measurement) {
  return ((measurement.mm as number) + (measurement.mmMax as number)) / 2;
}

/**
 * How far apart the two layers are, in mm, or null when only one of them
 * measured anything.
 *
 * Comparing interval midpoints rather than testing for overlap is what keeps
 * the verdict and the number in step. The previous rule called intervals that
 * merely touched — 35–50 mm against 50–70 mm — an agreement, so a finding could
 * report "Consistent" and "15 mm difference" in the same panel.
 */
export function getDifferenceMm(image: Measurement, narrative: Measurement) {
  if (!image.measurable || !narrative.measurable) {
    return null;
  }

  return roundTo(Math.abs(representativeMm(image) - representativeMm(narrative)));
}

export const CONSISTENCY_LABELS: Record<Consistency, string> = {
  match: 'AI estimate fits marked box',
  mismatch: 'AI estimate larger than marked box - verify',
  'image-only': 'No AI size estimate',
  'narrative-only': 'No marked box - estimate unverified',
  unmeasured: 'Not measured',
};

/**
 * The marked box, measured in mm from DICOM pixel spacing by ai-analysis. It
 * is the box drawn around the finding, so it bounds the lesion's in-plane
 * size from above rather than tracing it.
 */
export function markedBoxMeasurement(region?: AiAnomalyRegion, boxes = 1): Measurement {
  const extent = (region?.extent_mm || []).filter(value => typeof value === 'number' && value > 0);
  if (extent.length !== 2) {
    return { raw: '', measurable: false, mm: null, mmMax: null, kind: 'none', display: 'Not measured' };
  }
  const [width, height] = extent;
  const fmt = (value: number) => (value >= 10 ? String(Math.round(value)) : trimNumber(value));
  const atDetector = /detector/i.test(region?.extent_basis || '') ? ' (at detector)' : '';
  return {
    raw: `${width} x ${height} mm`,
    measurable: true,
    mm: roundTo(Math.min(width, height)),
    mmMax: roundTo(Math.max(width, height)),
    kind: 'product',
    display: `${fmt(width)} × ${fmt(height)} mm${atDetector}${boxes > 1 ? ` (largest of ${boxes} boxes)` : ''}`,
  };
}

/**
 * The box is an upper bound, so an AI estimate smaller than it agrees with it;
 * only an estimate clearly larger than the box's longest side is a conflict.
 */
function classifyAgainstBox(box: Measurement, estimate: Measurement): Consistency {
  if (box.measurable && estimate.measurable) {
    const limit = (box.mmMax as number) * 1.15 + 2;
    return (estimate.mmMax as number) <= limit ? 'match' : 'mismatch';
  }
  if (box.measurable) {
    return 'image-only';
  }
  if (estimate.measurable) {
    return 'narrative-only';
  }
  return 'unmeasured';
}

/**
 * Joins the narrative findings to their image evidence.
 *
 * Only findings that resolve to a heatmap frame can be shown as evidence, since
 * the report format requires the original diagnostic image for every finding it
 * renders.
 */
export function buildEvidenceFindings(
  payload: AiCompletePayload | null,
  { requireEvidence = true }: { requireEvidence?: boolean } = {}
): EvidenceFinding[] {
  if (!payload) {
    return [];
  }

  const heatmaps = collectHeatmaps(payload, { requireImage: false });
  // Every marking of a frame: several series can mark one (frameImageKey).
  const heatmapsByFrame = new Map<string, AiHeatmap[]>();
  heatmaps.forEach(heatmap => {
    if (heatmap.frame_key) {
      heatmapsByFrame.set(heatmap.frame_key, [...(heatmapsByFrame.get(heatmap.frame_key) || []), heatmap]);
    }
  });

  const summaries = payload.findings_summary || [];
  const evidence: EvidenceFinding[] = [];

  summaries.forEach(finding => {
    const heatmap = heatmapOf(heatmapsByFrame, finding.frame_key, finding);

    // The findings table has to account for every reported anomaly, including
    // the majority that never resolve to a frame; the evidence pages and the
    // viewer only want the ones there is a picture for.
    if (!heatmap && requireEvidence) {
      return;
    }

    // One lesion on several slices (ai-analysis study review merge): its
    // largest box is the single image shown (1.6.51, plan B2: the frame of the
    // kept name and a second "largest extent" row showed one lesion twice);
    // the text gives the span of images.
    const view = finding.largest_view;
    const viewHeatmap = view?.frame_key
      ? heatmapOf(heatmapsByFrame, view.frame_key, { series_id: finding.series_id, name: view.name })
      : undefined;
    const viewRegion = (viewHeatmap?.anomaly_regions || []).find(
      candidate => normalizeFindingKey(candidate.name) === normalizeFindingKey(view?.name)
    );
    const usesView = Boolean(viewHeatmap && Array.isArray(viewRegion?.bbox) && viewRegion?.bbox?.length === 4);
    const shown = usesView ? (viewHeatmap as AiHeatmap) : heatmap;
    const ownRegion = usesView ? viewRegion : findOwnRegion(heatmap, finding);
    // Several boxes for the finding on its image: the largest leads, all are drawn.
    const ownRegions = sameNameRegions(shown, ownRegion);
    const region = ownRegions[0] || ownRegion;

    // Image measurement = the marked box measured from pixel spacing. Results
    // from before ai-analysis 1.6.5 carry no extent; their region size is
    // MedGemma's own text copied over, so comparing it with the estimate
    // would only compare the AI with itself — it is shown as not measured.
    // Air in the soft tissues is not measured (ai-analysis 1.6.59, radiologist
    // 2026-11-29): its box is drawn without a size.
    const imageMeasurement = finding.size_hidden
      ? markedBoxMeasurement(undefined)
      : markedBoxMeasurement(region, ownRegions.length);
    const narrativeMeasurement = parseMeasurement(finding.size_estimate);
    const consistency = classifyAgainstBox(imageMeasurement, narrativeMeasurement);
    const differenceMm =
      consistency === 'mismatch'
        ? roundTo((narrativeMeasurement.mmMax as number) - (imageMeasurement.mmMax as number))
        : null;

    evidence.push({
      findingId: finding.finding_id || '',
      // The review's label when there is one; the region was found by name above.
      name: finding.label || finding.name || 'Unnamed finding',
      region: finding.region || '',
      severity: (finding.severity || 'low').toLowerCase(),
      modality: finding.modality || shown?.modality || '',
      seriesLabel: finding.series || shown?.seriesLabel || '',
      seriesId: shown?.seriesId || '',
      location: finding.location || '',
      description: finding.description || region?.description || '',
      frameKey: (usesView ? view?.frame_key : finding.frame_key) || '',
      imageRegionName: region?.name || '',
      imageMeasurement,
      imageScore: region?.confidence ?? null,
      narrativeMeasurement,
      narrativeScore: finding.confidence ?? null,
      consistency,
      differenceMm,
      bbox: Array.isArray(region?.bbox) && region?.bbox.length === 4 ? region.bbox : null,
      boxMm: imageMeasurement.measurable ? (region?.extent_mm as number[]) : null,
      heatBox: heatBoxOf(region, finding.heat_basis),
      heatBasis: heatBoxOf(region, finding.heat_basis) ? finding.heat_basis || '' : '',
      orientation: orientationOf(shown),
      sliceLabel: shown?.slice_number && shown?.total_slices ? `Image ${shown.slice_number}/${shown.total_slices}` : '',
      originalImage: shown?.original_image_b64 || '',
      heatmapImage: shown?.heatmap_image_b64 || '',
      annotatedImage: shown?.gemini_annotated_image_b64 || '',
      summary: shown?.summary || '',
      isAnomaly: isAnomalyFinding(finding),
      largestView: usesView ? null : largestViewOf(finding, heatmapsByFrame),
      extraBoxes: ownRegions.slice(1).map(other => {
        const extent = (other.extent_mm || []).filter(value => typeof value === 'number' && value > 0);
        const otherHeat = heatBoxOf(other, finding.heat_basis);
        return {
          bbox: other.bbox as number[],
          boxMm: extent.length === 2 && !finding.size_hidden ? extent : null,
          heatBox: otherHeat,
          heatBasis: otherHeat ? finding.heat_basis || '' : '',
        };
      }),
      positionText: finding.position_text || '',
      imageRange: Array.isArray(finding.image_range) && finding.image_range.length === 2 ? finding.image_range : null,
      aiName: finding.ai_name || '',
      aiWords: finding.ai_words || '',
      mergedNames: Array.isArray(finding.merged_names) ? finding.merged_names : [],
      reviewTier: finding.tier || '',
      keyFinding: finding.key_finding === true,
      measured:
        typeof finding.measured_thickness_mm === 'number' ||
        typeof finding.measured_extent_mm === 'number' ||
        typeof finding.measured_evans_index === 'number' ||
        // ai-analysis 1.6.70: a 3D ventricle outline too large to give an index.
        // Track A part 2: acute blood the 3D bleed model found.
        /measured in 3D by a (ventricle|bleed) model/i.test(String(finding.description || '')),
      measuredMm: typeof finding.measured_thickness_mm === 'number' ? finding.measured_thickness_mm : null,
      urgency: typeof finding.urgency === 'number' ? finding.urgency : null,
      measuredArea: typeof finding.measured_area_mm2 === 'number' ? finding.measured_area_mm2 : null,
      associated: Array.isArray(finding.associated) ? finding.associated : [],
      craniocaudalMm: typeof finding.craniocaudal_mm === 'number' ? finding.craniocaudal_mm : null,
    });
  });

  return evidence.sort((left, right) => {
    const bySeverity = compareSeverity(left.severity, right.severity);
    if (bySeverity !== 0) {
      return bySeverity;
    }
    const byUrgency = urgencyOf(left) - urgencyOf(right);
    if (byUrgency !== 0) {
      return byUrgency;
    }
    const byMeasured = (right.measuredMm ?? 0) - (left.measuredMm ?? 0);
    if (byMeasured !== 0) {
      return byMeasured;
    }
    // Air has no thickness: the largest area first (ai-analysis 1.6.58).
    const byArea = (right.measuredArea ?? 0) - (left.measuredArea ?? 0);
    if (byArea !== 0) {
      return byArea;
    }

    const byScore = (right.imageScore ?? 0) - (left.imageScore ?? 0);
    if (byScore !== 0) {
      return byScore;
    }

    return left.findingId.localeCompare(right.findingId);
  });
}

/** Findings the image layer actually measured — the report's headline count. */
export function getImageSupportedFindings(evidence: EvidenceFinding[]) {
  return evidence.filter(finding => finding.imageMeasurement.measurable);
}

/** A finding the study review flagged for verification (description starts "[Verify: …]"). */
export function isFlaggedFinding(finding: { description?: string }) {
  return /^\[Verify:/.test(finding.description || '');
}

const RAISED_SEVERITIES = ['critical', 'high', 'medium'];

/**
 * The study result counts confirmed findings only; findings flagged for
 * verification are counted apart (radiologist feedback 2026-10-30: unconfirmed
 * findings made a study read MEDIUM, while a possible haemorrhage awaiting
 * verification did not show on a LOW cover). `verifyFirst`: flagged findings
 * rated medium or above, to name on the cover.
 */
export function summarizeStudySeverities<
  T extends { severity?: string; description?: string; reviewTier?: string }
>(findings: T[]) {
  // A physiological calcification not marked on an image keeps the review's
  // "[Verify: not marked ...]" note, but it is not pending (1.6.45: case 25's
  // cover counted 4 of them as flagged for verification).
  const flagged = findings.filter(finding => isFlaggedFinding(finding) && !isPhysiological(finding));
  return {
    // Physiological calcifications are not findings (1.6.37): not counted.
    confirmed: summarizeSeverities(
      findings.filter(finding => !isFlaggedFinding(finding) && !isPhysiological(finding))
    ),
    toVerify: flagged.length,
    verifyFirst: flagged.filter(finding =>
      RAISED_SEVERITIES.includes((finding.severity || 'low').toLowerCase())
    ),
  };
}

export function worstSeverity(counts: SeverityCounts) {
  return counts.critical ? 'critical' : counts.high ? 'high' : counts.medium ? 'medium' : 'low';
}

export function summarizeSeverities(findings: { severity?: string }[]): SeverityCounts {
  return findings.reduce<SeverityCounts>(
    (counts, finding) => {
      const severity = (finding.severity || 'low').toLowerCase();
      if (severity in counts) {
        counts[severity] += 1;
      }
      return counts;
    },
    { critical: 0, high: 0, medium: 0, low: 0 }
  );
}

/** Spread of image-level measurements, shown on the report cover. */
export function getMeasurementRange(evidence: EvidenceFinding[]) {
  const values = getImageSupportedFindings(evidence).flatMap(finding =>
    [finding.imageMeasurement.mm, finding.imageMeasurement.mmMax].filter(
      (value): value is number => typeof value === 'number'
    )
  );

  if (!values.length) {
    return 'Not measured';
  }

  const low = Math.min(...values);
  const high = Math.max(...values);
  // As the table writes a box (markedBoxMeasurement): whole mm from 10 mm
  // (the cover read "6-29.8 mm" beside a "30 × 28 mm" box in the table).
  const fmt = (value: number) => (value >= 10 ? String(Math.round(value)) : trimNumber(value));

  return fmt(low) === fmt(high) ? `${fmt(low)} mm` : `${fmt(low)}-${fmt(high)} mm`;
}

export function getMaxDifferenceMm(evidence: EvidenceFinding[]) {
  const differences = evidence
    .map(finding => finding.differenceMm)
    .filter((value): value is number => typeof value === 'number');

  return differences.length ? Math.max(...differences) : 0;
}

export function sortFindingsSummary(findings: AiFindingSummary[]) {
  return [...findings].sort((left, right) => {
    const bySeverity = compareSeverity(left.severity || '', right.severity || '');
    if (bySeverity !== 0) {
      return bySeverity;
    }

    return (right.confidence || 0) - (left.confidence || 0);
  });
}

export function formatDicomDate(date?: string) {
  if (!date || !/^\d{8}$/.test(date)) {
    return date || 'Not available';
  }

  return `${date.slice(6, 8)}-${date.slice(4, 6)}-${date.slice(0, 4)}`;
}

export { SEVERITY_ORDER, compareSeverity };
