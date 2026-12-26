/**
 * Pure helpers for the AI report editor: AI draft → editor HTML, removing and
 * restoring one finding's block, word-level "show changes", local autosave and
 * the printable (PDF) document. No React here, so they stay cheap to call.
 */
import { renderSafeReportMarkdown } from '../../routes/WorkList/AiAnalysisDialog/reportMarkdown';
import type { AiDraftSection, StudyHeader } from './reportsApi';
import {
  DRAFT_DISCLAIMER,
  type ReportSigner,
  cleanReportHtml,
  formatTimestamp,
  patientRows,
  reportTitle,
} from './reportExport';

export const DEFAULT_SECTIONS = ['Clinical Indication', 'Technique', 'Findings', 'Impression', 'Recommendations'];

export const escapeHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Editor HTML: one <h2> per section, the AI's markdown rendered beneath. */
export function aiDraftToHtml(sections: AiDraftSection[]) {
  return sections
    .map(section => `<h2>${escapeHtml(section.title)}</h2>${renderSafeReportMarkdown(section.markdown) || '<p><br></p>'}`)
    .join('');
}

/** Empty report with the standard sections, for a report written from scratch. */
export function emptyReportHtml() {
  return DEFAULT_SECTIONS.map(title => `<h2>${title}</h2><p><br></p>`).join('');
}

export function htmlToText(html: string) {
  if (!html) {
    return '';
  }
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  doc.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  doc.querySelectorAll('p,div,li,h1,h2,h3,h4,tr').forEach(el => el.append('\n'));
  return (doc.body.textContent || '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Lower-case words without "[Verify: …]" notes, priority labels or punctuation. */
export function normalizeName(text: string) {
  return String(text || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const isHeading = (el: Element | null, levels: string[]) => !!el && levels.includes(el.tagName);

/** A paragraph that starts with bold text: a finding's name in the clinical draft ("**Name** — verify"). */
const isBoldLead = (el: Element | null) => {
  if (!el || el.tagName !== 'P') {
    return false;
  }
  const lead = el.firstElementChild;
  return (
    !!lead &&
    (lead.tagName === 'STRONG' || lead.tagName === 'B') &&
    (el.textContent || '').trim().startsWith((lead.textContent || '').trim())
  );
};

const namesFinding = (el: Element, target: string) => {
  const text = normalizeName(el.textContent || '');
  return !!target && (text === target || text.includes(target) || (text.length > 8 && target.includes(text)));
};

/** The finding's block: its heading (<h3>/<h4>, or a bold-led paragraph) and what follows up to the next block. */
function findingBlock(doc: Document, target: string): Element[] {
  const heading = Array.from(doc.body.querySelectorAll('h3,h4,p')).find(
    el => (el.tagName !== 'P' || isBoldLead(el)) && namesFinding(el, target)
  );
  if (!heading) {
    return [];
  }
  const block: Element[] = [heading];
  if (heading.tagName === 'P') {
    // The clinical draft's block: the bold name and its one list ("- Location / Images / description").
    const list = heading.nextElementSibling;
    if (list && list.tagName === 'UL') {
      block.push(list);
    }
    return block;
  }
  let next = heading.nextElementSibling;
  while (next && !isHeading(next, ['H1', 'H2', 'H3', 'H4'])) {
    block.push(next);
    next = next.nextElementSibling;
  }
  return block;
}

/** The Impression section's list items that name the finding. */
function impressionItems(doc: Document, target: string): Element[] {
  const heading = Array.from(doc.body.querySelectorAll('h2')).find(el =>
    /^impression\b/i.test((el.textContent || '').trim())
  );
  const items: Element[] = [];
  let next = heading?.nextElementSibling || null;
  while (next && next.tagName !== 'H2') {
    // Only items that contain the whole name: a short item ("Calcification.") is not taken for it.
    next.querySelectorAll('li').forEach(li => target && normalizeName(li.textContent || '').includes(target) && items.push(li));
    next = next.nextElementSibling;
  }
  return items;
}

/**
 * Removes the report block for one finding - the <h3> whose text names the
 * finding (the AI writes "### [HIGH PRIORITY] Name"), or the bold-led paragraph
 * of the clinical draft ("**Name** — verify", ai-analysis 1.6.62), and what
 * follows up to the next block - and its Impression items. Returns the removed
 * HTML so it can be restored.
 */
export function removeFindingBlock(html: string, findingName: string) {
  const target = normalizeName(findingName);
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const removed = findingBlock(doc, target);
  if (!removed.length) {
    return { html, removedHtml: '', removedImpressionHtml: '', found: false };
  }
  const items = impressionItems(doc, target);
  const removedHtml = removed.map(el => el.outerHTML).join('');
  const removedImpressionHtml = items.map(el => el.outerHTML).join('');
  removed.forEach(el => el.remove());
  items.forEach(el => el.remove());
  return { html: doc.body.innerHTML, removedHtml, removedImpressionHtml, found: true };
}

/** Puts a removed finding block back at the end of the Findings section (and its Impression items). */
export function restoreFindingBlock(html: string, removedHtml: string, removedImpressionHtml = '') {
  if (!removedHtml) {
    return html;
  }
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const fragment = new DOMParser().parseFromString(`<body>${removedHtml}</body>`, 'text/html').body;
  const findingsHeading = Array.from(doc.body.querySelectorAll('h2')).find(el =>
    /^findings\b/i.test((el.textContent || '').trim())
  );
  let anchor: Element | null = null;
  if (findingsHeading) {
    anchor = findingsHeading.nextElementSibling;
    while (anchor && anchor.tagName !== 'H2') {
      anchor = anchor.nextElementSibling;
    }
  }
  Array.from(fragment.children).forEach(child => {
    const node = doc.importNode(child, true);
    if (anchor) {
      anchor.before(node);
    } else {
      doc.body.append(node);
    }
  });
  if (removedImpressionHtml) {
    const impression = Array.from(doc.body.querySelectorAll('h2')).find(el =>
      /^impression\b/i.test((el.textContent || '').trim())
    );
    let list = impression?.nextElementSibling || null;
    while (list && list.tagName !== 'H2' && list.tagName !== 'OL' && list.tagName !== 'UL') {
      list = list.nextElementSibling;
    }
    if (list && (list.tagName === 'OL' || list.tagName === 'UL')) {
      const items = new DOMParser().parseFromString(`<body><ol>${removedImpressionHtml}</ol></body>`, 'text/html');
      items.body.querySelectorAll('li').forEach(li => list!.append(doc.importNode(li, true)));
    }
  }
  return doc.body.innerHTML;
}

/**
 * The draft cue of blood only the 3D model found (ai-analysis 1.6.74,
 * radiologist 2026-12-25: "an unverified line the radiologist accepts or
 * rejects before sign-off"), taken out of the finding's block and Impression
 * items when the radiologist keeps it.
 */
export const UNVERIFIED_3D_CUE = /\s*—\s*UNVERIFIED AI 3D MEASUREMENT: accept or reject before signing/g;
const UNVERIFIED_3D_SENTENCE = /\s*Accept \(Keep\) or reject \(Remove\) before signing\./g;

export function acceptUnverifiedFinding(html: string, findingName: string) {
  const target = normalizeName(findingName);
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  [...findingBlock(doc, target), ...impressionItems(doc, target)].forEach(el => {
    el.innerHTML = el.innerHTML.replace(UNVERIFIED_3D_CUE, '').replace(UNVERIFIED_3D_SENTENCE, '');
  });
  return doc.body.innerHTML;
}

const tokenize = (text: string) => text.match(/\s+|[^\s]+/g) || [];

/**
 * Word-level diff of two plain texts as HTML (<ins>/<del>). LCS over words; for
 * very long texts (beyond ~4M cell comparisons) it falls back to a block diff.
 */
export function wordDiffHtml(before: string, after: string) {
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length * b.length > 4_000_000) {
    return before === after
      ? escapeHtml(after)
      : `<del>${escapeHtml(before)}</del><ins>${escapeHtml(after)}</ins>`;
  }
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i * width + j] = a[i] === b[j]
        ? lcs[(i + 1) * width + j + 1] + 1
        : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  const push = (tag: '' | 'ins' | 'del', text: string) => {
    const last = out.length ? out[out.length - 1] : '';
    const open = tag ? `<${tag}>` : '';
    if (tag && last.startsWith(open)) {
      out[out.length - 1] = last.replace(new RegExp(`</${tag}>$`), `${escapeHtml(text)}</${tag}>`);
    } else {
      out.push(tag ? `${open}${escapeHtml(text)}</${tag}>` : escapeHtml(text));
    }
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('', a[i]);
      i += 1;
      j += 1;
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
      push('del', a[i]);
      i += 1;
    } else {
      push('ins', b[j]);
      j += 1;
    }
  }
  while (i < n) {
    push('del', a[i]);
    i += 1;
  }
  while (j < m) {
    push('ins', b[j]);
    j += 1;
  }
  return out.join('').replace(/\n/g, '<br>');
}

// ---- local autosave (per browser, never the record of truth) ----

export type LocalDraft = { html: string; baseVersion: number; basedOn: number | null; savedAt: string };
const draftKey = (studyUid: string) => `aiReportEditorDraft:${studyUid}`;

export function readLocalDraft(studyUid: string): LocalDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(studyUid));
    return raw ? (JSON.parse(raw) as LocalDraft) : null;
  } catch {
    return null;
  }
}

export function writeLocalDraft(studyUid: string, draft: LocalDraft) {
  try {
    localStorage.setItem(draftKey(studyUid), JSON.stringify(draft));
  } catch {
    // storage full or blocked: the editor still works, only crash recovery is lost
  }
}

export function clearLocalDraft(studyUid: string) {
  try {
    localStorage.removeItem(draftKey(studyUid));
  } catch {
    // ignore
  }
}

// ---- printable document (PDF via the browser's print dialog) ----

// A finding's heading paragraph and the list under it (the clinical draft's
// "**Name** — verify" + "- Location / Images / description"): kept on one page.
const FINDING_BLOCK = /(<p>(?:(?!<\/p>)[\s\S])*?<strong>(?:(?!<\/p>)[\s\S])*?<\/p>\s*<ul>[\s\S]*?<\/ul>)/g;

/**
 * A4 report page, the same for every modality and for the Word export
 * (reportExport.ts): the lab's logo and name; the patient table; the title
 * ("CT BRAIN – REPORT"); the report.
 * 2026-12-02 (clinical layout): the page margin is 0 so the browser prints no
 * header or footer of its own (URL, date, title, page numbers); a repeated
 * table header / footer gives every page its top and bottom margin. Findings
 * are kept whole on a page. Draft: "DRAFT — NOT SIGNED", the verify cues and
 * one disclaimer line. Signed: none of these, and the radiologist's signature
 * block. No version label. The window title is the file name, so "Save as
 * PDF" proposes it.
 */
export function buildPrintableReport({
  header,
  bodyHtml,
  isDraft,
  lab,
  logoUrl,
  fileTitle,
  generatedAt = new Date(),
  signer = null,
}: {
  header: StudyHeader | null;
  bodyHtml: string;
  isDraft: boolean;
  /** Kept for callers; no longer printed (2026-12-02). */
  versionLabel?: string;
  lab: string;
  logoUrl: string;
  fileTitle: string;
  generatedAt?: Date;
  signer?: ReportSigner | null;
}) {
  const reportedAt = (!isDraft && signer?.at) || generatedAt;
  const rows = patientRows(header, reportedAt);
  const body = cleanReportHtml(bodyHtml, !isDraft).replace(FINDING_BLOCK, '<div class="block">$1</div>');
  const signature = isDraft
    ? ''
    : `<div class="sign">
  <div class="sign-title">Reported by</div>
  <div class="sign-name">${escapeHtml(signer?.name || '')}</div>
  <div class="sign-line"><span>Qualification</span><i></i></div>
  <div class="sign-line"><span>Registration No.</span><i></i></div>
  <div class="sign-line"><span>Signature</span><i></i></div>
  <div class="sign-line"><span>Date / Time</span><b>${escapeHtml(formatTimestamp(reportedAt))}</b></div>
</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(fileTitle)}</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { font: 10.5pt/1.38 Calibri, Carlito, "Segoe UI", Arial, sans-serif; color: #111; padding: 0 15mm; }
  table.page { width: 100%; border-collapse: collapse; }
  table.page > thead td { height: 11mm; padding: 0; }
  table.page > tfoot td { height: 12mm; padding: 0; }
  table.page > tbody > tr > td { padding: 0; vertical-align: top; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; border-bottom: 2px solid #0a7c6c; padding-bottom: 5px; margin-bottom: 7px; }
  .head img { height: 12mm; max-width: 65mm; object-fit: contain; }
  .lab { text-align: right; font-size: 14pt; font-weight: bold; color: #0a7c6c; }
  table.patient { width: 100%; border-collapse: collapse; margin: 0 0 4px; font-size: 9.5pt; }
  table.patient th { background: #e3e3e3; text-align: left; width: 17%; padding: 2px 6px; border: 1px solid #bfbfbf; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  table.patient td { width: 33%; padding: 2px 6px; border: 1px solid #bfbfbf; }
  h1.title { text-align: center; font-size: 13pt; text-decoration: underline; margin: 9px 0 4px; }
  .draft { text-align: center; color: #c81e1e; font-weight: bold; font-size: 10pt; margin: 0 0 4px; letter-spacing: .04em; }
  .report h2 { font-size: 10.5pt; text-transform: uppercase; letter-spacing: .04em; color: #0a5c51; border-bottom: 1px solid #d6e4e1; padding-bottom: 1px; margin: 9px 0 4px; break-after: avoid; page-break-after: avoid; }
  .report h3, .report h4 { font-size: 10.5pt; margin: 6px 0 2px; break-after: avoid; page-break-after: avoid; }
  .report p { margin: 0 0 4px; }
  .report ul, .report ol { margin: 0 0 5px; padding-left: 18px; }
  .report li { margin: 0 0 1px; }
  .report p, .report li { orphans: 3; widows: 3; }
  .report .block { break-inside: avoid; page-break-inside: avoid; margin-bottom: 4px; }
  .report table { border-collapse: collapse; width: 100%; }
  .report td, .report th { border: 1px solid #c9d3d6; padding: 3px 6px; font-size: 9.5pt; }
  .draft-mark { position: fixed; top: 42%; left: 0; right: 0; text-align: center; transform: rotate(-28deg); font-size: 60pt; font-weight: 900; color: rgba(200, 30, 30, .08); pointer-events: none; }
  .foot { margin-top: 10px; padding-top: 4px; border-top: 1px solid #d6e4e1; font-size: 8.5pt; color: #5f6e74; break-inside: avoid; }
  .sign { margin: 16px 0 0 auto; width: 78mm; font-size: 9.5pt; break-inside: avoid; page-break-inside: avoid; }
  .sign-title { font-weight: bold; color: #0a5c51; margin-bottom: 2px; }
  .sign-name { font-weight: bold; min-height: 14px; border-bottom: 1px solid #bfbfbf; margin-bottom: 5px; }
  .sign-line { display: flex; align-items: flex-end; gap: 6px; margin-top: 7px; }
  .sign-line span { white-space: nowrap; color: #4b5b63; }
  .sign-line i { flex: 1; border-bottom: 1px solid #bfbfbf; height: 12px; }
  .sign-line b { font-weight: normal; }
</style></head><body>
${isDraft ? '<div class="draft-mark">DRAFT — NOT SIGNED</div>' : ''}
<table class="page"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td>
<div class="head">${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="Logo">` : '<span></span>'}
<div class="lab">${escapeHtml(lab || 'Radiology report')}</div></div>
<table class="patient">${rows
    .map(([l1, v1, l2, v2]) => `<tr><th>${escapeHtml(l1)}</th><td>${escapeHtml(v1)}</td><th>${escapeHtml(l2)}</th><td>${escapeHtml(v2)}</td></tr>`)
    .join('')}</table>
<h1 class="title">${escapeHtml(reportTitle(header))}</h1>
${isDraft ? '<p class="draft">DRAFT — NOT SIGNED</p>' : ''}
<div class="report">${body}</div>
${isDraft ? `<div class="foot">${escapeHtml(DRAFT_DISCLAIMER)}</div>` : signature}
</td></tr></tbody></table>
</body></html>`;
}

/** Opens the printable report in a new window and starts printing (Save as PDF). */
export function printReport(html: string) {
  const printWindow = window.open('', '_blank', 'width=1000,height=1200');
  if (!printWindow) {
    return false;
  }
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => printWindow.print(), 300);
  return true;
}
