/**
 * Builds the printable CIAI Teleradiology AI report.
 *
 * The layout follows the team-draft specification: every finding is presented
 * as original image first, then the human/lab marking, then the CIAI AI marking,
 * with the heatmap retained at the end as supporting evidence — AI overlays are
 * never allowed to stand in for the diagnostic image.
 *
 * Output is a self-contained HTML document sized for A4 printing. Each sheet
 * carries its own header and footer band so the page furniture survives the
 * browser's print pipeline, which does not support `@page` margin boxes.
 */

import {
  AiCompletePayload,
  AiFindingSummary,
  EvidenceFinding,
  GroupedFinding,
  buildAllFindingRecords,
  buildEvidenceFindings,
  formatDicomDate,
  frameImageKey,
  getAnomalyFindings,
  getImageSrc,
  getReportableFindings,
  isPhysiological,
  isReportableFinding,
  getTier,
  groupEvidenceFindings,
} from './aiReportModel';
import {
  escapeHtml,
  renderSafeReportMarkdown,
  splitReportSections,
} from './reportMarkdown';
import {
  FINDING_PANEL_CSS,
  findingStatus,
  plainDescription,
  shortReasonLabels,
  renderFindingPanelsHtml,
  shortReasons,
  shortStatusHtml,
  STATUS_LABELS,
  statusBadgeHtml,
  verifyReasons,
} from './findingPanels';

export type ReportBuildOptions = {
  payload: AiCompletePayload;
  evidence: EvidenceFinding[];
  study: {
    studyInstanceUid: string;
    patientName?: string;
    description?: string;
    date?: string;
  };
  /** Absolute URL for the CIAI Teleradiology logo. */
  logoUrl: string;
  /** Include the full narrative report after the evidence sheets. */
  includeNarrative?: boolean;
  /**
   * Verification state of the report. Everything this pipeline produces is a
   * draft until a radiologist signs it, and the team asked for that to be
   * unmissable rather than implied by a "TEAM DRAFT" label.
   */
  reportStatus?: 'draft' | 'verified';
  /**
   * Append the team-facing workflow specification and approval block.
   *
   * Off for patient reports: that page is the reference document's build
   * instruction rather than study data, and it states requirements this
   * pipeline does not yet meet (source-DICOM originals, stored measurement
   * coordinates).
   */
  includeSpecificationAppendix?: boolean;
  /**
   * Append the technical appendix (why findings are pending, the AI reports
   * set aside, the AI's own wording, image identifiers). Off: the clinical PDF
   * leaves it out (1.6.59); the data stays in the stored result.
   */
  includeTechnicalAppendix?: boolean;
  generatedAt?: Date;
};

/**
 * The backend narrative repeats every inspected structure in this table. The
 * report replaces it with an anomaly-only table, so the section is dropped to
 * avoid printing ~200 rows of normal anatomy.
 */
/** A finding with an evidence page: its name, the page's image number, its marked frame. */
type NarrativeImage = { name: string; number: number; thumb: string };

// The first page and the image-page headers (1.6.59).
const SUMMARY_CSS = `
  .sheet-summary .statusbar { margin: 0 0 3mm; }
  .summary-facts { display: grid; grid-template-columns: 27mm 1fr 27mm 1fr; font-size: 8pt; border: 1px solid var(--line); border-bottom: 0; margin-bottom: 2.5mm; }
  .summary-facts .key { background: var(--panel); color: var(--muted); font-weight: bold; font-size: 6.5pt; letter-spacing: 0.04em; text-transform: uppercase; padding: 1mm 2mm; border-bottom: 1px solid var(--line); }
  .summary-facts .val { padding: 1mm 2mm; border-bottom: 1px solid var(--line); }
  .summary-facts .val.wide { grid-column: span 3; }
  h2.compact { font-size: 10.5pt; color: var(--navy); margin: 2.5mm 0 1.2mm; }
  table.grid.summary-table th, table.grid.summary-table td { font-size: 7.5pt; padding: 1.3mm 2mm; }
  .summary-none { margin-top: 0; }
  .impression { font-size: 8pt; line-height: 1.4; }
  .impression ol, .impression ul { margin: 0 0 1mm; padding-left: 5mm; }
  .impression li { margin-bottom: 0.8mm; }
  .impression p { margin: 0 0 1mm; }
  .scope { border: 1px solid var(--line); background: var(--panel); padding: 1.8mm 3mm; margin-top: 2.5mm; font-size: 6.5pt; color: #3d4c5a; line-height: 1.4; break-inside: avoid; page-break-inside: avoid; }
  .scope-title { font-weight: bold; color: var(--navy); font-size: 7pt; letter-spacing: 0.05em; text-transform: uppercase; margin-bottom: 1mm; }
  .scope-line { margin-bottom: 0.6mm; }
  .scope-alert { color: #b3261e; font-weight: bold; }
  .summary-disclaimer { margin-top: 2mm; padding: 1.5mm 3mm; font-size: 6.5pt; line-height: 1.35; }
  .ev-series { font-size: 8pt; color: var(--muted); margin: -1mm 0 2mm; }
  .ev-head { border-left: 1mm solid var(--line-strong); padding: 0.8mm 0 0.8mm 3mm; margin-bottom: 2.5mm; break-inside: avoid; page-break-inside: avoid; }
  .ev-title { font-size: 9.5pt; color: var(--navy); }
  .ev-title .id { font-size: 8pt; color: var(--muted); margin-right: 1mm; }
  .ev-meta { font-size: 8pt; margin-top: 0.8mm; }
  .ev-notes { font-size: 8pt; color: #3d4c5a; margin-top: 0.8mm; line-height: 1.45; }
`;

const IMAGE_TOKEN = /@@AIIMG(\d+)@@/g;
const BLOCK_START = '@@AIBLOCK@@';
const BLOCK_END = '@@AIEND@@';
const REF_TOKEN = /\s*@@AIREF(\d+)@@/g;

function imageFor(text: string, images: NarrativeImage[], used?: Set<NarrativeImage>) {
  // The longest name the text starts with ("Right frontal lobe mass" before
  // "Right frontal lobe"). A pending finding is written "Possible <name>"
  // (ai-analysis narrative): the word is left out on both sides (1.6.42; only
  // names that began with it, "Possible acute haemorrhage ...", were linked).
  const bare = (value: string) => value.trim().toLowerCase().replace(/^possible\s+/, '');
  const lower = bare(text);
  const matches = images
    .filter(image => image.name && lower.startsWith(bare(image.name)))
    .sort((left, right) => right.name.length - left.name.length);
  // Two findings with one name each take their own image, in order (1.6.52:
  // both of two same-named findings linked to the first one's image).
  const longest = matches.filter(image => image.name.length === matches[0]?.name.length);
  const pick = longest.find(image => !used?.has(image)) || longest[0];
  if (pick) {
    used?.add(pick);
  }
  return pick;
}

/**
 * Marks, in the narrative markdown, where each finding with an evidence page is
 * named: after a Findings block ("### [PRIORITY] Name") its marked frame, and
 * after an Impression item or verification entry "(Image N)". Each Findings
 * block is enclosed in block tokens, so its heading, list and frame print on
 * one page (2026-11-12). The tokens are plain text, so they pass through the
 * markdown renderer unchanged.
 */
function markImageReferences(title: string, body: string, images: NarrativeImage[]) {
  if (/^findings$/i.test(title.trim())) {
    const out: string[] = [];
    const used = new Set<NarrativeImage>();
    let pending: NarrativeImage | undefined;
    let open = false;
    const close = () => {
      if (pending) {
        // The entry, not the image number: two findings on one image each
        // show their own box (2026-11-12; both showed the last one's).
        out.push('', `@@AIIMG${images.indexOf(pending)}@@`, '');
        pending = undefined;
      }
      if (open) {
        out.push('', BLOCK_END, '');
        open = false;
      }
    };
    body.split(/\r?\n/).forEach(line => {
      const heading = line.match(/^###\s+(?:\[[^\]]*\]\s*)?(.+?)\s*$/);
      if (heading) {
        close();
        pending = imageFor(heading[1], images, used);
        out.push('', BLOCK_START, '');
        open = true;
        out.push(heading[1] && pending ? `${line} @@AIREF${pending.number}@@` : line);
        return;
      }
      // A paragraph after the last block ("**Observations:** ...") is not part of it.
      if (open && /^\*\*/.test(line.trim())) {
        close();
      }
      out.push(line);
    });
    close();
    return out.join('\n');
  }
  if (!images.length) {
    return body;
  }
  if (/^impression/i.test(title.trim())) {
    const used = new Set<NarrativeImage>();
    return body
      .split(/\r?\n/)
      .map(line => {
        const item = line.match(/^(\s*\d+\.\s+)(.*)$/);
        if (!item) {
          return line;
        }
        const parts = item[2].split('; ').map(part => {
          // The first name of the low-priority line follows its lead-in (ai-analysis
          // narrative_check._also_item: "Also listed for radiologist verification
          // (low priority, see the findings table): Calcification - ..."); with the
          // lead-in left on, that name was never linked to its image (1.6.54).
          const name = part.replace(
            /^((?:also\s+)?listed for radiologist verification[^:]*:\s*|Findings needing radiologist verification:\s*|and\s+)/i,
            ''
          );
          const image = imageFor(name, images, used);
          if (!image) {
            return part;
          }
          return part.endsWith('.')
            ? `${part.slice(0, -1)} @@AIREF${image.number}@@.`
            : `${part} @@AIREF${image.number}@@`;
        });
        return `${item[1]}${parts.join('; ')}`;
      })
      .join('\n');
  }
  return body;
}

/** Replaces the tokens with the link to the image page and the marked frame. */
function withImageLinks(html: string, images: NarrativeImage[]) {
  return html
    .replace(/<p>\s*@@AIBLOCK@@\s*<\/p>/g, '<div class="finding-block">')
    .replace(/<p>\s*@@AIEND@@\s*<\/p>/g, '</div>')
    .replace(/<p>\s*@@AIIMG(\d+)@@\s*<\/p>/g, (_, index) => {
      const image = images[Number(index)];
      return image?.thumb
        ? `<div class="narrative-thumb">${image.thumb}<a class="img-ref" href="#ai-image-${image.number}">Image ${image.number}</a></div>`
        : '';
    })
    .replace(IMAGE_TOKEN, '')
    .replace(REF_TOKEN, (_, number) => ` <a class="img-ref" href="#ai-image-${number}">(Image ${number})</a>`);
}

const WORKFLOW_STAGES: [string, string][] = [
  [
    '1. Original',
    'Exact unmodified DICOM image at the AI-detected location. This is the largest and primary clinical image.',
  ],
  [
    '2. Human / lab',
    'Same DICOM slice with manual caliper/marking. Measurement in mm must appear directly above the measurement line.',
  ],
  [
    '3. CIAI AI',
    'Same DICOM slice with CIAI localization and calibrated AI calipers. AI measurement in mm appears directly above the line.',
  ],
  [
    '4. Compare',
    'Manual mm, CIAI mm, absolute difference, image-level AI score and radiologist-confirmed value together.',
  ],
  [
    '5. Heatmap - final evidence',
    'Heatmap/segmentation shown after the original and measurement views. It supports the finding but does not replace the original DICOM.',
  ],
  [
    '6. Mismatch engine',
    'Image-level measurement/score and narrative measurement/score are compared automatically. Differences are visibly flagged.',
  ],
  [
    '7. DICOM proof',
    'Save Study UID, Series UID/Number, SOP Instance UID/Image Number, Frame Number and measurement coordinates.',
  ],
  [
    '8. Radiologist control',
    'Open exact slice, toggle Human / CIAI / Heatmap, then Accept / Modify / Reject. Final signed measurement is radiologist-controlled.',
  ],
  [
    '9. Audit',
    'Preserve AI engine/model version, image measurement, narrative output, manual value, radiologist value and timestamps.',
  ],
];

const REPORT_CSS = `
  :root {
    --navy: #082a4b;
    --navy-soft: #16496f;
    --teal: #0b7c69;
    --teal-soft: #e6f4f1;
    --panel: #f0f6f9;
    --line: #dfe7ee;
    --line-strong: #c3d2dd;
    --muted: #667787;
    --ink: #1f2c38;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #8f9aa5;
    color: var(--ink);
    font-family: Helvetica, Arial, sans-serif;
    font-size: 10pt;
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet {
    position: relative;
    width: 210mm;
    /* Deliberately a few mm under A4's 297mm. At exactly 297 any sub-pixel
       rounding in the print pipeline tips the sheet onto a second page, which
       shows up as a blank page carrying nothing but the footer. */
    min-height: 288mm;
    margin: 0 auto 8mm;
    padding: 12mm 14mm 14mm;
    background: #ffffff;
    display: flex;
    flex-direction: column;
    page-break-after: always;
    break-after: page;
  }
  .sheet:last-child { page-break-after: auto; break-after: auto; margin-bottom: 0; }
  .sheet-body { flex: 1 1 auto; }
  .sheet-cover { padding-top: 0; }

  .sheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12mm;
    border-bottom: 2px solid var(--teal);
    padding-bottom: 3.5mm;
    margin-bottom: 6mm;
  }
  .sheet-header img { height: 10mm; width: auto; object-fit: contain; }
  .sheet-header .ident { text-align: right; line-height: 1.35; }
  .sheet-header .ident strong { display: block; font-size: 8pt; letter-spacing: 0.06em; color: var(--navy); }
  .sheet-header .ident span { font-size: 7pt; color: var(--muted); letter-spacing: 0.04em; }

  .sheet-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-top: 1px solid var(--line);
    margin-top: 6mm;
    padding-top: 2.5mm;
    color: var(--muted);
    font-size: 7pt;
    letter-spacing: 0.02em;
  }

  /* ---- cover ---- */
  .cover-brand { display: flex; align-items: center; justify-content: space-between; padding: 6mm 0 5mm; }
  .cover-brand img { height: 13mm; width: auto; }
  .cover-brand .stamp { text-align: right; font-size: 7.5pt; color: var(--muted); line-height: 1.5; }
  .cover-brand .stamp b { display: block; color: var(--navy); font-size: 8pt; letter-spacing: 0.06em; }

  .hero {
    background: linear-gradient(135deg, var(--navy) 0%, #0d3c66 100%);
    color: #ffffff;
    padding: 8mm 12mm;
    margin-bottom: 5mm;
    border-left: 3mm solid var(--teal);
  }
  .hero h1 { margin: 0; font-size: 26pt; line-height: 1.12; letter-spacing: -0.015em; }
  .hero .pipeline {
    margin-top: 6mm;
    font-size: 9.5pt;
    color: #cfe3f2;
    letter-spacing: 0.04em;
    border-top: 1px solid rgba(255,255,255,0.25);
    padding-top: 4mm;
  }
  .cover-tagline { color: var(--navy); font-size: 16pt; font-weight: bold; margin: 0 0 2.5mm; }
  .cover-lede { margin: 0 0 4mm; font-size: 9pt; color: #3d4c5a; }
  /* A cover with limitation lines: a lower banner, so the disclaimer stays on
     the cover (2026-11-12; three head CT lines pushed it onto a page of its own). */
  .hero.is-compact { padding: 4mm 12mm; margin-bottom: 4mm; }
  .hero.is-compact h1 { font-size: 19pt; }
  .hero.is-compact .pipeline { margin-top: 3mm; padding-top: 2.5mm; font-size: 8.5pt; }
  .cover-tagline.is-compact { font-size: 13pt; margin-bottom: 1.5mm; }
  .cover-lede.is-compact { font-size: 8.5pt; margin-bottom: 2mm; }
  .cover-brand.is-compact { padding: 3mm 0 3mm; }
  .cover-brand.is-compact img { height: 11mm; }
  .tiles.is-compact { margin-bottom: 3mm; }
  .facts.is-compact { margin-bottom: 2mm; }
  .verdict .detail.limitation { font-size: 8pt; line-height: 1.4; }
  .disclaimer.is-compact { margin-top: 3mm; }
  /* A long verdict box (four or more limitation lines, names to verify first):
     smaller limitation text and tighter tables; at the longest the paragraph on
     the three panels goes (each image page's captions say the same). Above
     about 297 mm the footer lands on a page of its own (1.6.45: L. Durga's
     cover was 309 mm, P. Mastani's 319 mm). */
  .verdict.is-tight .detail.limitation { font-size: 7.5pt; line-height: 1.3; }
  .tiles.is-tight .tile { padding: 2.2mm 2mm; }
  .facts.is-tight .key, .facts.is-tight .val { padding-top: 1.3mm; padding-bottom: 1.3mm; }
  .disclaimer.is-tight { margin-top: 2mm; padding: 2mm 3mm; line-height: 1.4; }
  .cover-lede.is-tightest { display: none; }

  .verdict {
    display: flex;
    align-items: center;
    gap: 5mm;
    border: 1px solid var(--line-strong);
    border-left: 2.5mm solid var(--teal);
    background: var(--teal-soft);
    padding: 3.5mm 5mm;
    margin-bottom: 5mm;
  }
  .verdict .headline { font-size: 13pt; font-weight: bold; color: var(--navy); }
  .verdict .detail { font-size: 8.5pt; color: #3d4c5a; margin-top: 0.8mm; }
  .verdict .limitation { color: #7a1f1f; font-weight: bold; border-left: 2px solid #b42318; padding-left: 2mm; margin-top: 1.5mm; }
  .verdict.is-critical { border-left-color: #b3261e; background: #fdf0ef; }
  /* A flagged finding rated medium or above (possible haemorrhage...) waits
     for verification: the cover says so next to the confirmed severity. */
  .verdict.is-verify { border-left-color: #F59E0B; background: #fff8eb; }
  .verdict-badges { display: flex; flex-direction: column; align-items: center; gap: 1.5mm; }
  .sev-verify { background: #F59E0B; color: #2b1a00; white-space: nowrap; }

  .tiles { display: flex; gap: 3mm; margin-bottom: 6mm; }
  .tile {
    flex: 1 1 0;
    background: var(--panel);
    border: 1px solid var(--line);
    border-top: 1.2mm solid var(--teal);
    text-align: center;
    padding: 3.5mm 2mm;
  }
  .tile .value { font-size: 16pt; font-weight: bold; color: var(--navy); }
  .tile .label { margin-top: 1.5mm; font-size: 6pt; font-weight: bold; letter-spacing: 0.06em; color: var(--muted); text-transform: uppercase; line-height: 1.4; }

  .facts { font-size: 8.5pt; margin-bottom: 5mm; border: 1px solid var(--line); }
  .facts .row { display: flex; border-bottom: 1px solid var(--line); }
  .facts .row:last-child { border-bottom: 0; }
  .facts .key { width: 32mm; background: var(--panel); color: var(--muted); font-weight: bold; font-size: 7.5pt; padding: 2.2mm 3mm; text-transform: uppercase; letter-spacing: 0.04em; }
  .facts .val { flex: 1; padding: 2.2mm 3mm; word-break: break-word; }

  /* ---- shared ---- */
  h2.section { color: var(--navy); font-size: 14pt; margin: 0 0 1.5mm; }
  .section-rule { width: 18mm; height: 1mm; background: var(--teal); margin-bottom: 4mm; }
  h2.finding { color: var(--navy); font-size: 18pt; margin: 0 0 2mm; line-height: 1.2; }
  .finding-meta { font-size: 8.5pt; color: var(--ink); margin-bottom: 4mm; }
  .finding-meta b { color: var(--navy); }

  .sev { display: inline-block; padding: 0.5mm 2mm; border-radius: 1mm; font-size: 7pt; font-weight: bold; letter-spacing: 0.05em; text-transform: uppercase; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* Pastel severity with deep same-hue text; stays legible in print. */
  .sev-critical { background: #ffd9d3; color: #8e2414; }
  .sev-high { background: #ffe3c7; color: #8a4510; }
  .sev-medium { background: #fbf0bf; color: #6b5500; }
  .sev-low { background: #e3e9ef; color: #3b4f60; }
  .ident-draft { color: #b3261e !important; font-weight: bold; }
  .ident-verified { color: #157f68 !important; font-weight: bold; }

  .statusbar {
    border: 1px solid #f0b5c0;
    background: #fbeaee;
    color: #ad2d45;
    font-size: 9pt;
    font-weight: bold;
    letter-spacing: 0.08em;
    text-align: center;
    padding: 2.2mm;
    margin-bottom: 3.5mm;
  }
  .statusbar.is-verified { border-color: #a5e2d3; background: #e6f7f2; color: #157f68; }

  .trace { color: var(--muted); font-size: 6.5pt; font-weight: normal; margin-top: 0.8mm; word-break: break-all; }

  .stages { display: flex; gap: 2mm; margin-bottom: 4mm; }
  .stage-step { flex: 1 1 0; border: 1px solid var(--line); border-top: 1mm solid var(--line-strong); padding: 2mm; }
  .stage-step.is-done { border-top-color: var(--teal); background: var(--panel); }
  .stage-num { display: block; font-size: 7pt; font-weight: bold; color: var(--muted); }
  .stage-label { display: block; font-size: 7.5pt; font-weight: bold; color: var(--navy); margin-top: 0.5mm; line-height: 1.25; }
  .stage-note { display: block; font-size: 6.5pt; color: var(--muted); margin-top: 0.5mm; }
  .stage-step.is-pending .stage-label { color: var(--muted); }

  .sevdot { display: inline-block; width: 2mm; height: 2mm; border-radius: 50%; vertical-align: middle; margin-right: 1.5mm; }
  /* A 2 mm dot needs the palette's mid-tone; the pastel fill would vanish. */
  .sevdot { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sevdot.sev-critical { background: #ef6b54; }
  .sevdot.sev-high { background: #f0a060; }
  .sevdot.sev-medium { background: #e3c04a; }
  .sevdot.sev-low { background: #94a3b8; }
  .sevword { font-size: 7.5pt; text-transform: capitalize; color: var(--muted); vertical-align: middle; }
  .occ { display: inline-block; margin-left: 1.5mm; padding: 0.3mm 1.6mm; border-radius: 1mm; background: var(--panel); border: 1px solid var(--line); color: var(--muted); font-size: 6.5pt; font-weight: bold; white-space: nowrap; }

  table.grid { width: 100%; border-collapse: collapse; font-size: 8pt; }
  table.grid th { background: var(--navy); color: #ffffff; text-align: left; font-size: 7pt; letter-spacing: 0.06em; text-transform: uppercase; padding: 2.4mm; }
  table.grid td { border: 1px solid var(--line); padding: 2.2mm 2.4mm; vertical-align: top; }
  table.grid tr { page-break-inside: avoid; break-inside: avoid; }
  table.grid tbody tr:nth-child(even) td { background: #f8fbfc; }
  table.grid .id { font-weight: bold; color: var(--navy); white-space: nowrap; }
  table.grid .sub { color: var(--muted); font-size: 7pt; }
  .note { font-size: 7.5pt; color: var(--muted); margin-top: 3.5mm; line-height: 1.5; }

  .group-head { background: var(--teal-soft) !important; }
  .group-head td { font-weight: bold; color: var(--navy); font-size: 7.5pt; letter-spacing: 0.06em; text-transform: uppercase; border-color: var(--line-strong); }

  /* ---- evidence panels ---- */
  .panel { border: 1px solid var(--line); margin-bottom: 3.5mm; page-break-inside: avoid; break-inside: avoid; }
  .panel > .panel-label { background: var(--panel); color: var(--navy); font-size: 7pt; font-weight: bold; letter-spacing: 0.07em; text-transform: uppercase; padding: 2mm 3mm; border-bottom: 1px solid var(--line); }
  .panel .stage { background: #000000; text-align: center; padding: 3mm; }
  .panel .caption { font-size: 7pt; color: var(--muted); padding: 2mm 3mm; border-top: 1px solid var(--line); line-height: 1.5; }
  .panel .caption b { color: var(--ink); }
  .panel-row { display: flex; gap: 3.5mm; }
  .panel-row > .panel { flex: 1 1 0; min-width: 0; }

  .frame { position: relative; display: inline-block; max-width: 100%; line-height: 0; }
  .frame img { display: block; max-width: 100%; height: auto; }
  /* A finding's evidence fits one printed page: the three images sit side by
     side (original first), so the verification panel no longer continues
     overleaf onto a page carrying nothing else. */
  /* No break-inside: avoid on the whole image block: it starts its own page
     anyway, and when it is taller than a page the browser pushed it to the
     next one and left the page header alone (1.6.46 print check). Panels and
     table rows keep themselves together. */
  .evidence h2.finding { font-size: 15pt; margin-bottom: 1.5mm; }
  .evidence .finding-meta { margin-bottom: 3mm; }
  .evidence .stages { margin-bottom: 3mm; }
  .evidence .stage-step { padding: 1.2mm 1.8mm; }
  .evidence .panel-row { gap: 2.5mm; }
  .evidence .panel { margin-bottom: 3mm; }
  /* Equal label heights keep the three images level when one label wraps. */
  .evidence .panel > .panel-label { min-height: 8mm; display: flex; align-items: center; }
  /* Two panels instead of three, so each image can be half as large again. */
  .evidence .panel .stage { padding: 2mm; min-height: calc(var(--evidence-img, 88mm) + 4mm); display: flex; align-items: center; justify-content: center; }
  .evidence .panel .frame img { max-height: var(--evidence-img, 88mm); }
  .evidence table.evidence-findings { margin-bottom: 3mm; font-size: 7.5pt; }
  /* Fixed layout: the long source-frame id under each finding id used to set
     the ID column's width and squeeze the finding text into tall rows. */
  table.grid { table-layout: fixed; }
  table.grid .id .trace { white-space: normal; }
  .verify-flag { color: #ad2d45; font-size: 7pt; font-weight: bold; margin-top: 0.6mm; }
  table.grid .flag, .flag { color: #ad2d45; font-size: 7pt; font-weight: bold; }
  .evidence .panel .caption { padding: 1.5mm 2.5mm; font-size: 6.5pt; }
  table.verify.signoff { font-size: 7.5pt; }
  h3.appendix-title { font-size: 9.5pt; color: #0b2a4a; margin: 4mm 0 1.5mm; }
  p.note.appendix-note { margin: 0 0 2mm; }
  table.grid.appendix { font-size: 7.5pt; }
  table.grid.appendix td, table.grid.appendix th { padding: 1.2mm 2mm; }
  table.verify.signoff th, table.verify.signoff td { padding: 1.4mm 2.5mm; }
  .evidence .note { margin-top: 2.5mm; }


  .verify-title { background: var(--navy); color: #ffffff; font-size: 7.5pt; font-weight: bold; letter-spacing: 0.08em; text-transform: uppercase; padding: 2.4mm 3mm; }
  table.verify { width: 100%; border-collapse: collapse; font-size: 8pt; table-layout: fixed; }
  table.verify tr { page-break-inside: avoid; break-inside: avoid; }
  table.verify th { background: var(--panel); color: var(--muted); font-weight: normal; text-align: left; width: 22%; padding: 2.1mm 3mm; border: 1px solid var(--line); }
  table.verify td { padding: 2.1mm 3mm; border: 1px solid var(--line); width: 28%; word-wrap: break-word; }
  .flag { color: #b3261e; font-weight: bold; }
  .ok { color: #1c6b3f; font-weight: bold; }

  .block + .block { margin-top: 7mm; }
  .narrative + .narrative { margin-top: 6mm; }
  /* The narrative flows over pages. Its last section travels with the
     footer, so the footer never lands on a page of its own (2026-10-31). */
  .keep-with-footer { page-break-inside: avoid; break-inside: avoid; }
  .keep-with-footer .sheet-footer { margin-top: 8mm; }
  /* A sheet flowing over pages ends with its footer: its bottom padding came
     after the footer and, when the text filled the last page, printed a blank
     page of its own (1.6.53, Y. Venkata Ramana's narrative). */
  .sheet-flow { padding-bottom: 0; }
  /* A sheet's last small block and its footer (makeSheet with a tail). */
  .sheet-body.has-tail { display: flex; flex-direction: column; }
  .sheet-tail { flex: 1 0 auto; display: flex; flex-direction: column; page-break-inside: avoid; break-inside: avoid; }
  .sheet-tail-gap { flex: 1 0 auto; min-height: 4mm; }
  .sheet-tail .sheet-footer { margin-top: 0; }

  /* ---- narrative ---- */
  .narrative h2 { color: var(--navy); font-size: 14pt; margin: 0 0 3mm; }
  .narrative h3 { color: var(--navy); font-size: 12pt; margin: 0 0 3mm; }
  /* A finding's heading, its list and its marked frame stay on one page
     (2026-11-12: a heading alone at the foot of a page, a frame alone at the top). */
  .finding-block { break-inside: avoid; page-break-inside: avoid; }
  .narrative h4 { color: var(--navy); font-size: 9.5pt; margin: 4mm 0 1.5mm; padding-left: 2.5mm; border-left: 0.8mm solid var(--teal); }
  .narrative p { margin: 2mm 0; }
  .narrative-thumb { display: flex; align-items: flex-end; gap: 3mm; margin: 2mm 0 3mm; break-inside: avoid; page-break-inside: avoid; --fp-thumb: 38mm; }
  a.img-ref { color: var(--teal); font-weight: bold; text-decoration: none; white-space: nowrap; }
  .narrative ul, .narrative ol { margin: 2mm 0; padding-left: 6mm; }
  .narrative li { margin: 1mm 0; }
  .narrative table { width: 100%; border-collapse: collapse; font-size: 7.5pt; margin: 3mm 0; }
  .narrative th, .narrative td { border: 1px solid var(--line); padding: 1.6mm; text-align: left; vertical-align: top; }
  .narrative th { background: var(--panel); color: var(--navy); }
  .narrative tr { page-break-inside: avoid; break-inside: avoid; }
  /* A short list stays together with its heading (LAKSHMI 2026-10-31: the
     last recommendation alone on a page). */
  .narrative ul, .narrative ol { page-break-inside: avoid; break-inside: avoid; }
  h2.section, .section-rule { page-break-after: avoid; break-after: avoid; }
  .narrative hr { border: 0; border-top: 1px solid var(--line); margin: 4mm 0; }

  .signatures { display: flex; gap: 8mm; margin-top: 6mm; }
  .signatures div { flex: 1 1 0; font-size: 8pt; }
  .signatures .rule { margin-top: 12mm; border-top: 1px solid var(--navy); padding-top: 1.5mm; color: var(--muted); }

  .disclaimer { margin-top: 5mm; border: 1px solid var(--line); background: var(--panel); padding: 3mm 4mm; font-size: 7.5pt; color: var(--muted); line-height: 1.55; }

  @page { size: A4; margin: 0; }
  @media print {
    body { background: #ffffff; }
    .sheet { margin: 0; box-shadow: none; }
  }
`;

function severityClass(severity: string) {
  const value = (severity || 'low').toLowerCase();
  return ['critical', 'high', 'medium', 'low'].includes(value) ? `sev-${value}` : 'sev-low';
}

/** Stable short code so a reprint of the same study keeps its draft identifier. */
function draftHash(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16).toUpperCase().padStart(8, '0').slice(0, 8);
}

function buildDraftId(payload: AiCompletePayload, studyInstanceUid: string) {
  const studyDate = payload.study_info?.study_date || '00000000';
  const patientId = payload.patient_info?.patient_id || '000';
  return `CIAI-RAD-${studyDate}-${patientId}-${draftHash(studyInstanceUid)}`;
}

function renderFrame(image: string, alt: string) {
  if (!image) {
    return `<div style="color:#8fa2b3;font-size:8pt;padding:10mm 0">Image not returned by the analysis service.</div>`;
  }

  return `<span class="frame"><img src="${getImageSrc(image)}" alt="${escapeHtml(alt)}" /></span>`;
}

const STATUS_TEXT: Record<'draft' | 'verified', string> = {
  draft: 'AI DRAFT — RADIOLOGIST VERIFICATION PENDING',
  verified: 'RADIOLOGIST VERIFIED',
};

function sheetHeader(logoUrl: string, draftId: string, status: 'draft' | 'verified', withStatus = true) {
  const statusLabel = STATUS_TEXT[status];
  const statusClass = status === 'draft' ? 'ident-draft' : 'ident-verified';
  // The first page has the status in its banner (1.6.59): not twice.
  return `
    <header class="sheet-header">
      <img src="${logoUrl}" alt="CIAI Teleradiology" />
      <div class="ident">
        <strong>AI ANALYSIS REPORT</strong>
        ${withStatus ? `<span class="${statusClass}">${escapeHtml(statusLabel)} | ${escapeHtml(draftId)}</span>` : ''}
      </div>
    </header>
  `;
}

/**
 * A sheet can flow onto more than one printed page, so the footer names the
 * section rather than a page number it cannot compute — the browser's own print
 * settings remain available for true page numbering.
 */
function sheetFooter(sectionLabel: string) {
  return `
    <footer class="sheet-footer">
      <span>CIAI Teleradiology — AI analysis, radiologist verification required</span>
      <span>${escapeHtml(sectionLabel)}</span>
    </footer>
  `;
}

/**
 * A sheet. Its tail, when given (an image page's sign-off table, the cover's
 * disclaimer), stays with the footer: content that runs past one page takes
 * them both onto the next page, so the footer never prints on a page of its
 * own, whatever the study (1.6.45-1.6.46: Durga's cover, K. Venkata Ramana's
 * image page with its largest-extent row). On a page that fits, the footer
 * stays at the bottom.
 */
function makeSheet(body: string, sectionLabel: string, header: string, tail = '', sheetClass = '') {
  if (!tail) {
    return `
    <section class="sheet${sheetClass}">
      ${header}
      <div class="sheet-body">${body}</div>
      ${sheetFooter(sectionLabel)}
    </section>
  `;
  }
  return `
    <section class="sheet${sheetClass}">
      ${header}
      <div class="sheet-body has-tail">${body}
        <div class="sheet-tail">${tail}<div class="sheet-tail-gap"></div>${sheetFooter(sectionLabel)}</div>
      </div>
    </section>
  `;
}

function sectionHeading(title: string) {
  return `<h2 class="section">${escapeHtml(title)}</h2><div class="section-rule"></div>`;
}

/** Clinical indication on the first page, from the study and request data (1.6.59). */
function clinicalIndication(payload: AiCompletePayload, study: ReportBuildOptions['study']) {
  const info = payload.study_info || {};
  const parts: string[] = [];
  const description = String(info.study_description || study.description || '').trim();
  if (description) {
    parts.push(description);
  }
  if (info.head_injury === true) {
    parts.push(`Head injury recorded${info.head_injury_source ? ` (${info.head_injury_source})` : ''}`);
  }
  const notes = String(info.clinical_history || '').trim();
  // The injury source already quotes the notes when it came from them.
  if (notes && !String(info.head_injury_source || '').includes(notes.slice(0, 40))) {
    parts.push(`Clinical notes: ${notes.length > 160 ? `${notes.slice(0, 157)}...` : notes}`);
  } else if (!notes && info.head_injury !== true) {
    parts.push('No clinical history available to the AI');
  }
  return `${parts.map(part => part.replace(/\.\s*$/, '')).join('. ')}.`;
}

/** The narrative's Technique without the list of series not read (1.6.59: one or two lines). */
function techniqueText(sections: { title?: string; body: string }[]) {
  const section = sections.find(item => /^technique/i.test(item.title || ''));
  return (section?.body || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*Not read by the AI:.*$/i, '')
    .trim();
}

/** The narrative's Impression, with each finding linked to its image page. */
function impressionHtml(sections: { title?: string; body: string }[], images: NarrativeImage[]) {
  const section = sections.find(item => /^impression/i.test(item.title || ''));
  if (!section) {
    return '';
  }
  return withImageLinks(
    renderSafeReportMarkdown(markImageReferences(section.title || 'Impression', section.body, images)),
    images
  );
}

/**
 * The first page (1.6.59, radiologist-facing layout): status, patient and
 * study, the findings table, the Impression and what the AI covers. It
 * replaces the cover, the findings-table sheets and the narrative report.
 */
function renderSummaryPage(
  options: ReportBuildOptions,
  draftId: string,
  rows: GroupedFinding[],
  imageOf: Map<GroupedFinding, number>,
  impression: string,
  technique: string
): { body: string; tail: string } {
  const { payload, study } = options;
  const patient = payload.patient_info || {};
  const studyInfo = payload.study_info || {};
  const analysed = payload.total_series_analyzed ?? 0;
  const inStudy = payload.total_series_in_study;
  const series =
    typeof inStudy === 'number' && inStudy !== analysed
      ? `${analysed} of ${inStudy} series analysed`
      : `${analysed} series analysed`;
  const facts: [string, string][] = [
    ['Patient', patient.patient_name || study.patientName || 'Not available'],
    [
      'Sex / ID',
      [patient.patient_sex, patient.patient_id ? `ID ${patient.patient_id}` : ''].filter(Boolean).join('  |  ') ||
        'Not available',
    ],
    ['Study date', formatDicomDate(studyInfo.study_date || study.date)],
    ['Series analysed', `${series}  |  ${payload.total_frames_processed ?? 0} images`],
    ['Clinical indication', clinicalIndication(payload, study)],
  ];
  const tableRows = rows
    .map(finding => {
      const image = imageOf.get(finding);
      const marked = finding.tier === 'measured';
      const slice = marked ? (finding.sliceLabel || '').replace(/^Image\s+/i, '') : '';
      return `
      <tr>
        <td>${severityTag(finding.severity)}</td>
        <td class="id">${escapeHtml(finding.findingId || '—')}</td>
        <td><b>${escapeHtml(finding.name)}</b><div class="badge-line">${shortStatusHtml(finding)}</div></td>
        <td>${escapeHtml(finding.locations.join('; ') || finding.location || '—')}</td>
        <td>${escapeHtml(marked && finding.imageMeasurement.measurable ? finding.imageMeasurement.display : '—')}</td>
        <td>${escapeHtml(slice || '—')}${
          image ? `<div><a class="img-ref" href="#ai-image-${image}">Image ${image}</a></div>` : ''
        }</td>
      </tr>`;
    })
    .join('');
  const table = rows.length
    ? `<table class="grid summary-table">
        <thead>
          <tr>
            <th style="width:10%">Severity</th>
            <th style="width:13%">ID</th>
            <th style="width:35%">Finding</th>
            <th style="width:17%">Location</th>
            <th style="width:12%">Box size</th>
            <th style="width:13%">Slice #</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
      </table>`
    : '<p class="note summary-none">No AI finding passed the automated checks.</p>';
  const limitations = (payload.limitations || []).filter(Boolean);
  const scope = `
    <div class="scope">
      <div class="scope-title">Technique &amp; AI scope</div>
      ${technique ? `<div class="scope-line"><b>Technique:</b> ${escapeHtml(technique)}</div>` : ''}
      ${limitations
        .map(
          line =>
            `<div class="scope-line${/^AI analysis (failed|incomplete)/i.test(line) ? ' scope-alert' : ''}">${escapeHtml(
              line
            )}</div>`
        )
        .join('')}
      <div class="scope-line"><b>Image pages:</b> 1. the original frame as the AI read it; 2. the AI's box
        (blue: passed the automated checks, amber: verify); 3. a heatmap centred on the CT density measured in
        the box, or on the box - where the AI marked the finding, not an AI probability.</div>
    </div>`;
  const body = `
    <div class="statusbar ${options.reportStatus === 'verified' ? 'is-verified' : ''}">
      ${escapeHtml(STATUS_TEXT[options.reportStatus || 'draft'])} &nbsp;|&nbsp; ${escapeHtml(draftId)}
    </div>
    <div class="summary-facts">
      ${facts
        .map(
          ([key, value], index) =>
            // Two facts a row; the clinical indication, the last, the whole width.
            `<div class="key">${escapeHtml(key)}</div><div class="val${
              index === facts.length - 1 ? ' wide' : ''
            }">${escapeHtml(value)}</div>`
        )
        .join('')}
    </div>
    <h2 class="compact">Findings</h2>
    ${table}
    ${impression ? `<h2 class="compact">Impression</h2><div class="impression">${impression}</div>` : ''}
    ${scope}
  `;
  const tail = `
    <div class="disclaimer summary-disclaimer">
      AI-generated decision support, not a diagnosis. Every finding, marking and measurement requires
      radiologist verification before clinical use; the radiologist remains the final decision-maker.
      <div class="trace">Study UID ${escapeHtml(study.studyInstanceUid)}</div>
    </div>`;
  return { body, tail };
}

/** Severity as a compact dot + word, so it stays visible without owning a column. */
function severityTag(severity: string) {
  const value = (severity || 'low').toLowerCase();
  return `<span class="sevdot ${severityClass(value)}"></span><span class="sevword">${escapeHtml(
    value
  )}</span>`;
}

// ai-analysis ends the description of a merged lesion with its other names.
// An image page lists the first few: L. Durga's 25 names pushed the page's
// footer onto a page of its own (1.6.45). The findings table lists them all.
const ALSO_REPORTED = 'Also reported on neighbouring slices as: ';
const ALSO_REPORTED_ON_IMAGE_PAGE = 6;

function shortenAlsoReported(text: string, maxNames: number) {
  const at = text.indexOf(ALSO_REPORTED);
  if (at < 0) {
    return text;
  }
  const names = text
    .slice(at + ALSO_REPORTED.length)
    .trim()
    .replace(/\.$/, '')
    .split(', ');
  if (names.length <= maxNames) {
    return text;
  }
  return `${text.slice(0, at)}${ALSO_REPORTED}${names.slice(0, maxNames).join(', ')} and ${
    names.length - maxNames
  } more.`;
}

/**
 * Rough printed height of one findings row. A fixed rows-per-sheet count cannot
 * work here: descriptions run from four words to three lines, so ten short rows
 * fit comfortably while ten long ones overflow and strand the footer on a page
 * of its own.
 */
function estimateRowMm(finding: GroupedFinding, descriptionColumnChars: number) {
  // Calibrated on a printed findings table (fixed layout): ~0.7 of the
  // description width fits the bold 8pt name; the 7pt flag and description
  // lines are 3.2 mm; the wrapped source-frame id under the finding id is
  // ~11 characters per 2.8 mm line.
  // The badge line replaces the review's long note: the status and its short
  // reasons wrap onto a second line ("PENDING VERIFICATION measured: blood
  // along the skull", 1.6.53).
  const rest = plainDescription(finding.description || '');
  const status = findingStatus(finding);
  const badge = [STATUS_LABELS[status], ...(status === 'pending' ? shortReasons(finding.description) : [])].join(' ');
  const text =
    Math.ceil((finding.name || '').length / (descriptionColumnChars * 0.7)) * 3.6 +
    Math.ceil(badge.length / (descriptionColumnChars * 0.8)) * 3.4 +
    (rest ? Math.ceil(rest.length / descriptionColumnChars) * 3.2 : 0);
  const id = 3.5;
  const location = Math.ceil((finding.locations.join('; ') || '-').length / 16) * 3.6;
  // The narrow marked-box column: "6.8 × 21 mm (largest of 2 boxes)" takes five
  // lines (1.6.53: M. Pedda Narasamma's table pushed its footer onto a page of its own).
  const box = finding.tier === 'measured' ? Math.ceil(finding.imageMeasurement.display.length / 7) * 3.6 : 3.6;
  return Math.max(text, id, location, box, 4) + 5.5;
}

/** Heading, intro note and header row of one table block, plus the gap before it. */
const TABLE_BLOCK_OVERHEAD_MM = 36;
/** Sheet body height left for blocks once the header and footer bands are taken out. */
const SHEET_BODY_BUDGET_MM = 188;

type SheetBlock = { body: string; label: string };

type TableSpec<T = GroupedFinding> = {
  rows: T[];
  descriptionColumnChars: number;
  label: string;
  render: (rows: T[], part: number, partCount: number) => string;
  /** Printed row height in mm; required for rows that are not findings. */
  estimate?: (row: T) => number;
  /** Heading, note and table header in mm (default TABLE_BLOCK_OVERHEAD_MM). */
  overheadMm?: number;
};

/**
 * An AI report that is not in the findings table, for the appendix that lists
 * them: a low-rated finding (isReportableFinding) or one the study review set
 * aside.
 */
type SetAsideRow = { name: string; location: string; series: string; status: string; reasons: string[] };

/**
 * Flows the findings tables across sheets as one continuous run. Each table
 * used to open a sheet of its own and be split on its own, so a short table,
 * or the last few rows of a long one, printed as a page that was mostly white
 * space. Here a table starts wherever the previous one ended and only breaks
 * to a new sheet when its next row would not fit.
 */
function flowTables<T = GroupedFinding>(tables: TableSpec<T>[], budgetMm = SHEET_BODY_BUDGET_MM) {
  const placed: { table: TableSpec<T>; rows: T[]; sheet: number }[] = [];
  let sheet = 0;
  let used = 0;

  tables.forEach(table => {
    let index = 0;
    while (index < table.rows.length) {
      const rows: T[] = [];
      let height = table.overheadMm ?? TABLE_BLOCK_OVERHEAD_MM;
      while (index < table.rows.length) {
        const rowMm = table.estimate
          ? table.estimate(table.rows[index])
          : estimateRowMm(table.rows[index] as unknown as GroupedFinding, table.descriptionColumnChars);
        // A row taller than a whole sheet still has to go somewhere, so an
        // empty sheet always takes at least one.
        if (used + height + rowMm > budgetMm && (rows.length || used > 0)) {
          break;
        }
        rows.push(table.rows[index]);
        height += rowMm;
        index += 1;
      }
      if (rows.length) {
        placed.push({ table, rows, sheet });
        used += height;
      }
      if (index < table.rows.length) {
        sheet += 1;
        used = 0;
      }
    }
  });

  // Part numbers ("2 of 3") are only known once every table has been placed.
  const sheets: SheetBlock[][] = [];
  tables.forEach(table => {
    const parts = placed.filter(part => part.table === table);
    parts.forEach((part, index) => {
      if (!sheets[part.sheet]) {
        sheets[part.sheet] = [];
      }
      sheets[part.sheet].push({
        body: table.render(part.rows, index + 1, parts.length),
        label: `${table.label}${parts.length > 1 ? ` ${index + 1}/${parts.length}` : ''}`,
      });
    });
  });

  return { sheets: sheets.filter(Boolean), lastSheetUsedMm: used };
}


/**
 * One evidence page per image, listing every finding marked on it. A frame
 * with several findings used to get a page per finding, repeating the same
 * pictures up to eleven times in one report.
 */
function renderEvidenceBody(
  findings: GroupedFinding[],
  imageNumber: number
): { body: string; tail: string } {
  const lead = findings[0];
  // One lesion seen on several slices: its largest box, drawn on another
  // frame, is the second image (ai-analysis 1.6.33 groups the slices).
  const view = findings.length === 1 && lead.largestView?.originalImage ? lead.largestView : null;
  const panelMm = view ? 40 : Math.max(52, 66 - Math.max(0, findings.length - 1) * 7);
  // The heatmap is explained once, on the first page (1.6.59).
  const threePanels = renderFindingPanelsHtml(
    findings,
    lead.originalImage,
    { orientation: lead.orientation, sliceLabel: lead.sliceLabel, seriesLabel: lead.seriesLabel },
    lead.name,
    { heatCaption: false }
  );
  // Results without the original frame (before ai-analysis 1.6.22): the
  // analysis service's marking image.
  const marking = lead.annotatedImage || lead.heatmapImage;
  const fallback = `<div class="panel-row">${[
    ['1. Original diagnostic image', lead.originalImage],
    ...(marking ? [['2. CIAI AI marking', marking]] : []),
  ]
    .map(
      ([label, image]) => `
      <div class="panel">
        <div class="panel-label">${label}</div>
        <div class="stage">${renderFrame(image, `${lead.name} — ${label}`)}</div>
      </div>`
    )
    .join('')}</div>`;

  const heads = findings
    .map(finding => {
      const range = finding.imageRange && finding.imageRange[1] > finding.imageRange[0] ? finding.imageRange : null;
      const extent = typeof finding.craniocaudalMm === 'number' ? `~${finding.craniocaudalMm} mm` : '';
      const where = [
        finding.location ? `<b>Location:</b> ${escapeHtml(finding.location)}` : '',
        finding.sliceLabel ? `<b>${escapeHtml(finding.sliceLabel)}</b>` : '',
        range ? `Range: images ${range[0]}&ndash;${range[1]}${extent ? `, ${extent}` : ''}` : extent,
        finding.imageMeasurement.measurable ? `Box ${escapeHtml(finding.imageMeasurement.display)}` : '',
      ].filter(Boolean);
      const repeated =
        Boolean(finding.positionText) &&
        plainPosition(finding.location || '').includes(plainPosition(finding.positionText || ''));
      const notes = [
        shortenAlsoReported(plainDescription(finding.description), ALSO_REPORTED_ON_IMAGE_PAGE),
        finding.positionText && !repeated ? `Position (measured): ${finding.positionText}.` : '',
        finding.associated?.length ? `The AI also describes ${finding.associated.join(', ')}.` : '',
      ].filter(Boolean);
      return `
      <div class="ev-head">
        <div class="ev-title"><span class="id">${escapeHtml(finding.findingId || '')}</span>
          <b>${escapeHtml(finding.name)}</b>
          <span class="sev ${severityClass(finding.severity)}">${escapeHtml(finding.severity || 'low')}</span>
          ${shortStatusHtml(finding)}</div>
        ${where.length ? `<div class="ev-meta">${where.join(' &nbsp;|&nbsp; ')}</div>` : ''}
        ${notes.length ? `<div class="ev-notes">${escapeHtml(notes.join(' '))}</div>` : ''}
      </div>`;
    })
    .join('');

  const largestPanels = view
    ? renderFindingPanelsHtml(
        [{ ...lead, bbox: view.bbox, boxMm: view.boxMm, heatBox: view.heatBox, heatBasis: view.heatBasis, extraBoxes: null }],
        view.originalImage,
        { orientation: view.orientation, sliceLabel: view.sliceLabel, seriesLabel: view.seriesLabel },
        `${lead.name} — largest extent`,
        { heatCaption: false }
      )
    : '';
  const largestNote = view
    ? `<div class="ev-meta"><b>Largest extent of this finding:</b> ${escapeHtml(
        [view.sliceLabel, view.boxMm ? `${view.boxMm.map(value => +value.toFixed(1)).join(' × ')} mm` : '']
          .filter(Boolean)
          .join(', ')
      )}${
        view.regionName && view.regionName !== lead.name
          ? ` (marked there as "${escapeHtml(view.regionName)}")`
          : ''
      }</div>`
    : '';

  const body = `
    <div class="evidence" style="--fp-img:${panelMm}mm">
    <h2 class="finding" id="ai-image-${imageNumber}">Image ${imageNumber} — ${escapeHtml(
      findings.length === 1 ? lead.name : findings.map(finding => finding.name).join(' · ')
    )}</h2>
    <div class="ev-series">Series: ${escapeHtml(lead.seriesLabel || 'Not stated')}</div>
    ${heads}
    ${threePanels || fallback}
    ${largestPanels ? `${largestNote}${largestPanels}` : ''}
    </div>
  `;
  const tail = `
    <table class="verify signoff">
      <tbody>
        <tr>
          <th>Radiologist</th><td>Accept / Modify / Reject</td>
          <th>Confirmed value</th><td>__________________</td>
          <th>Initials</th><td>__________</td>
        </tr>
      </tbody>
    </table>
  `;
  return { body, tail };
}

/** Where the focus lies (measured from the pixels) and the images it was reported on (1.6.51, plan B1 / B2). */
/** The position words without their glosses ("near the surface (cortical / subcortical)"). */
const plainPosition = (text: string) => text.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();

/**
 * Findings the study review set aside (wrong sequence, one slice of one MRI
 * sequence, bone in the box, no restriction on ADC ...). They are not part of
 * the report; the Impression counts them and this lists them with the reasons
 * (1.6.29). Findings merged into another one at the same spot are left out.
 */
// Set aside without being listed (ai-analysis consolidation UNLISTED_FLAGS):
// merged into another finding, a normal structure, or a physiological
// calcification never shown on an image (1.6.50).
const UNLISTED_FLAGS = ['same_spot', 'normal_structure', 'physiological_not_shown'];

function setAsideRows(payload: AiCompletePayload): SetAsideRow[] {
  return (payload.series_with_findings || []).flatMap(series =>
    (series?.findings || [])
      .filter(
        (finding: { tier?: string; flags?: string[] }) =>
          finding?.tier === 'suppressed' && !(finding.flags || []).some(flag => UNLISTED_FLAGS.includes(flag))
      )
      .map((finding: { name?: string; location?: string; description?: string }) => ({
        name: finding.name || 'Unnamed finding',
        location: finding.location || '',
        series: series?.modality_info?.series_description || '',
        status: 'Set aside',
        reasons: verifyReasons(finding.description),
      }))
  );
}

/**
 * Findings rated low, kept out of the findings table (isReportableFinding) but
 * counted or named in the Impression: listed at the end so the reader can see
 * them (MRI 2026-10-31: a pending "white matter lesions" was only a count).
 */
const LOW_PENDING_STATUS = 'Pending verification, rated low';

function lowRatedRows(payload: AiCompletePayload): SetAsideRow[] {
  return (payload.series_with_findings || []).flatMap(series =>
    getAnomalyFindings(
      (series?.findings || []).filter(
        (finding: { tier?: string; severity?: string; name?: string }) =>
          (finding?.tier === 'verify' || finding?.tier === 'confirmed') && !isReportableFinding(finding)
      )
    ).map((finding: { name?: string; location?: string; description?: string; tier?: string }) => ({
      name: finding.name || 'Unnamed finding',
      location: finding.location || '',
      series: series?.modality_info?.series_description || '',
      status: finding.tier === 'verify' ? LOW_PENDING_STATUS : 'Confirmed, rated low',
      reasons: finding.tier === 'verify' ? verifyReasons(finding.description) : [],
    }))
  );
}

/**
 * Head CT screen measurements with no head injury recorded (ai-analysis
 * 1.6.43): their own list, after the findings, never counted as findings.
 * Radiologist review 2026-11-19: 23 of the screen's 24 collections were bone
 * partial volume at the skull base, but one was a true extradural haematoma,
 * so they stay visible with their images.
 */
const linesMm = (text: string, charsPerLine: number) =>
  Math.max(1, Math.ceil((text || '').length / charsPerLine)) * APPENDIX_LINE_MM;

function appendixTable(
  title: string,
  note: string,
  headers: [string, number][],
  rows: AppendixRow[],
  first: boolean
): TableSpec<AppendixRow> {
  return {
    rows,
    descriptionColumnChars: 0,
    label: 'Technical appendix',
    estimate: row => row.mm + 3,
    // Its own small heading and note; the section heading on the first table.
    overheadMm: first ? 32 : 18,
    render: (part, index) => `
      ${first && index === 1 ? sectionHeading('Technical appendix') : ''}
      <h3 class="appendix-title">${escapeHtml(title)}${index > 1 ? ' (continued)' : ''}</h3>
      ${index === 1 && note ? `<p class="note appendix-note">${note}</p>` : ''}
      <table class="grid appendix">
        <thead><tr>${headers.map(([name, width]) => `<th style="width:${width}%">${name}</th>`).join('')}</tr></thead>
        <tbody>${part.map(row => `<tr>${row.cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`,
  };
}

/**
 * The technical appendix (1.6.51, plan B4): what a radiologist may want to
 * check but should not have to read through in the report itself.
 */
function technicalAppendix(
  payload: AiCompletePayload,
  grouped: GroupedFinding[],
  imagePages: ImagePage[],
  studyInstanceUid: string
): TableSpec<AppendixRow>[] {
  const tables: TableSpec<AppendixRow>[] = [];
  const add = (title: string, note: string, headers: [string, number][], rows: AppendixRow[]) => {
    if (rows.length) {
      tables.push(appendixTable(title, note, headers, rows, tables.length === 0));
    }
  };

  const pending = grouped.filter(finding => findingStatus(finding) === 'pending');
  add(
    'Why findings are pending verification',
    'As written by the automated study review. CT densities in Hounsfield units (HU), measured inside the AI box.',
    [['ID', 13], ['Finding', 27], ['Reasons', 60]],
    pending.map(finding => {
      const reasons = verifyReasons(finding.description);
      return {
        cells: [
          escapeHtml(finding.findingId || '—'),
          `<b>${escapeHtml(finding.name)}</b>`,
          reasons.map(reason => `<div>${escapeHtml(reason)}</div>`).join(''),
        ],
        mm: Math.max(linesMm(finding.name, 30), reasons.reduce((mm, reason) => mm + linesMm(reason, 95), 0)),
      };
    })
  );

  const notStated = [...lowRatedRows(payload), ...setAsideRows(payload)];
  add(
    'AI reports not in the report',
    'Rated low (left out of the findings table) or set aside by the automated checks, listed so that nothing the AI reported is hidden.',
    [['AI report', 46], ['Status', 22], ['Reason', 32]],
    notStated.map(row => {
      const reasons = shortReasonLabels(row.reasons).join(', ') || '—';
      return {
        cells: [`<b>${escapeHtml(row.name)}</b>`, escapeHtml(row.status), escapeHtml(reasons)],
        mm: Math.max(linesMm(row.name, 48), linesMm(reasons, 32)),
      };
    })
  );

  const worded = grouped.filter(
    finding =>
      (finding.aiName && finding.aiName !== finding.name) || finding.aiWords || (finding.mergedNames || []).length
  );
  add(
    "The AI's own wording",
    'The model\'s name and description of findings the report names and describes from the measurements, and the other names it gave the same finding on neighbouring slices.',
    [['ID', 13], ["AI's name and description", 47], ['Also reported as', 40]],
    worded.map(finding => {
      const words = [finding.aiName, finding.aiWords].filter(Boolean).join(': ');
      const names = finding.mergedNames || [];
      const also = names.slice(0, 12).join(', ') + (names.length > 12 ? ` and ${names.length - 12} more` : '');
      return {
        cells: [escapeHtml(finding.findingId || '—'), escapeHtml(words || '—'), escapeHtml(also || '—')],
        mm: Math.max(linesMm(words, 55), linesMm(also, 45)),
      };
    })
  );

  add(
    'Image identifiers',
    `Study ${escapeHtml(studyInstanceUid)}.`,
    [['Image', 12], ['Slice', 18], ['Source frame', 35], ['Series', 35]],
    imagePages.map(page => ({
      cells: [
        `<a class="img-ref" href="#ai-image-${page.number}">Image ${page.number}</a>`,
        escapeHtml(page.finding.sliceLabel || '—'),
        escapeHtml(page.finding.frameKey || '—'),
        escapeHtml(page.finding.seriesId || '—'),
      ],
      mm: APPENDIX_LINE_MM * 2,
    }))
  );
  return tables;
}


function renderWorkflowBody() {
  return `
    ${sectionHeading('Final Team Draft - Build This Workflow')}
    <p class="cover-lede">This is the CIAI AI-part output structure this report implements.</p>
    <table class="grid">
      <thead>
        <tr><th style="width:26%">Stage</th><th>What must appear</th></tr>
      </thead>
      <tbody>
        ${WORKFLOW_STAGES.map(
          ([stage, detail]) =>
            `<tr><td class="id">${escapeHtml(stage)}</td><td>${escapeHtml(detail)}</td></tr>`
        ).join('')}
      </tbody>
    </table>
    <p class="note">
      Implementation note: the original panel is populated from the frame returned by the analysis
      service for the detected location. Manual and AI calipers are drawn from the stored image-level
      region coordinates; once a radiologist records a manual caliper in the viewer, the manual value
      replaces the seeded draft.
    </p>
    <div class="verify-title" style="margin-top:6mm">Team approval / notes</div>
    <div class="signatures">
      <div><div class="rule">Engineering</div></div>
      <div><div class="rule">Radiology / Clinical</div></div>
      <div><div class="rule">Product</div></div>
    </div>
  `;
}

export function buildCiaiReportHtml(options: ReportBuildOptions) {
  const {
    payload,
    study,
    logoUrl,
    includeSpecificationAppendix = false,
    includeTechnicalAppendix = false,
    reportStatus = 'draft',
  } = options;
  const generatedAt = options.generatedAt || new Date();
  const draftId = buildDraftId(payload, study.studyInstanceUid);
  const header = sheetHeader(logoUrl, draftId, reportStatus);

  // Physiological calcifications are never shown (radiologist 2026-11-29;
  // ai-analysis 1.6.59 no longer sends them).
  const grouped = getReportableFindings(groupEvidenceFindings(buildAllFindingRecords(payload))).filter(
    finding => !isPhysiological(finding)
  );
  const measured = getTier(grouped, 'measured');

  const sheets: string[] = [];
  const addSheet = (body: string, sectionLabel: string, tail = '') => {
    sheets.push(makeSheet(body, sectionLabel, header, tail));
  };

  // One image page per marked frame: findings on one image share it.
  const imageKey = (finding: GroupedFinding) =>
    (finding.frameKey && frameImageKey(finding)) || finding.findingId || finding.name;
  const byFrame = new Map<string, GroupedFinding[]>();
  measured.forEach(finding => {
    const key = imageKey(finding);
    byFrame.set(key, [...(byFrame.get(key) || []), finding]);
  });
  const imageOf = new Map<GroupedFinding, number>();
  const imageLinks: NarrativeImage[] = [];
  const imagePages: ImagePage[] = [];
  Array.from(byFrame.values()).forEach((findings, index) => {
    findings.forEach(finding => {
      imageOf.set(finding, index + 1);
      imageLinks.push({ name: finding.name, number: index + 1, thumb: '' });
    });
    imagePages.push({ number: index + 1, finding: findings[0] });
  });

  // Page 1 (1.6.59): the summary, with the narrative's Impression and Technique;
  // the rest of the narrative (checklist, Findings blocks, Recommendations) is
  // not printed - the Word report and the report editor keep it.
  const sections = payload.report?.report_text ? splitReportSections(payload.report.report_text) : [];
  const summary = renderSummaryPage(
    options,
    draftId,
    grouped,
    imageOf,
    impressionHtml(sections, imageLinks),
    techniqueText(sections)
  );
  sheets.push(
    makeSheet(summary.body, 'Summary', sheetHeader(logoUrl, draftId, reportStatus, false), summary.tail, ' sheet-summary')
  );

  Array.from(byFrame.values()).forEach((findings, index) => {
    const page = renderEvidenceBody(findings, index + 1);
    addSheet(
      page.body,
      `Image ${index + 1} · ${findings.map(finding => finding.findingId || finding.name).join(', ')}`,
      page.tail
    );
  });

  // The technical appendix (set-aside reports, reasons, the AI's own words,
  // image identifiers) is not part of the clinical PDF (1.6.59); the data stays
  // in the stored result and can be printed for audit or support.
  if (includeTechnicalAppendix) {
    const appendix = technicalAppendix(payload, grouped, imagePages, study.studyInstanceUid);
    if (appendix.length) {
      flowTables<AppendixRow>(appendix).sheets.forEach(blocks => {
        addSheet(blocks.map(block => `<div class="block">${block.body}</div>`).join(''), 'Technical appendix');
      });
    }
  }

  if (includeSpecificationAppendix) {
    addSheet(renderWorkflowBody(), 'Workflow specification');
  }

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>CIAI AI Analysis Report — ${escapeHtml(
      payload.patient_info?.patient_name || study.patientName || study.studyInstanceUid
    )}</title>
    <style>${REPORT_CSS}${FINDING_PANEL_CSS}${SUMMARY_CSS}</style>
  </head>
  <body>
    ${sheets.join('')}
    <div style="display:none" data-generated-at="${generatedAt.toISOString()}"></div>
  </body>
</html>`;
}

export { buildDraftId };
