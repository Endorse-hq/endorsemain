import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

/**
 * Finds the blank lines people sign on (____, ----, ...., or a drawn rule) by looking at the
 * rendered page, so it also works for scans. Sizes are in "units": the page is always 800 wide,
 * which matches how placed fields are sized in PDFViewer and pdfUtils.
 */
export const PAGE_UNITS = 800;

export interface SigningLine { x0: number; x1: number; y: number }
/** The part of an image that has ink, as fractions of its size. */
export interface InkBox { left: number; right: number; bottom: number; top: number; width: number; height: number }

const DARK = 190;
const MIN_LENGTH = 40;
const MAX_LENGTH = PAGE_UNITS * 0.75; // longer rules are page dividers

export const detectSigningLines = ({ data, width, height }: ImageData): SigningLine[] => {
  const s = width / PAGE_UNITS;
  const dark = new Uint8Array(width * height);
  for (let i = 0; i < dark.length; i++) {
    const p = i * 4;
    if (data[p + 3] > 60 && (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000 < DARK) dark[i] = 1;
  }
  const px = (units: number) => Math.max(1, Math.round(units * s));
  const maxGap = px(9);

  // Running count of dark pixels down each column, so a stretch of column can be checked in one step.
  const down = new Uint16Array(width * (height + 1));
  for (let i = 0; i < dark.length; i++) down[i + width] = down[i] + dark[i];
  const inkBetween = (x: number, y0: number, y1: number) =>
    down[Math.min(height, Math.max(0, y1 + 1)) * width + x] - down[Math.min(height, Math.max(0, y0)) * width + x];

  /** A vertical stroke meeting the line, from above or below, means it is the edge of a table or box. */
  const hasVerticalEdge = (x0: number, x1: number, y: number) => {
    for (let x = Math.max(0, x0 - px(6)); x <= Math.min(width - 1, x1 + px(6)); x++) {
      const reach = px(13) - px(3) + 1;
      if (inkBetween(x, y - px(13), y - px(3)) === reach || inkBetween(x, y + px(3), y + px(13)) === reach) return true;
    }
    return false;
  };

  const found: (SigningLine & { ink: number })[] = [];
  const check = (x0: number, x1: number, y: number, ink: number) => {
    const length = (x1 - x0 + 1) / s;
    if (length < MIN_LENGTH || length > MAX_LENGTH || ink / (x1 - x0 + 1) < 0.15) return;
    if (hasVerticalEdge(x0, x1, y)) return;
    const line = { x0: x0 / s, x1: (x1 + 1) / s, y: (y + 0.5) / s, ink };
    // Rows of the same thick line: keep the strongest one.
    const same = found.find((f) => Math.abs(f.y - line.y) < 5 && f.x0 < line.x1 && line.x0 < f.x1);
    if (!same) found.push(line);
    else if (ink > same.ink) Object.assign(same, line);
  };

  const near = px(2.5);
  const blocked = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    // A line is thin with room to sign above it. Columns with ink just above or below belong to
    // letters (or underlined words), and so do their close neighbours.
    blocked.fill(0);
    for (let x = 0; x < width; x++) {
      if (inkBetween(x, y - px(13), y - near) || inkBetween(x, y + near, y + px(5))) {
        blocked[Math.max(0, x - near)]++;
        if (x + near + 1 < width) blocked[x + near + 1]--;
      }
    }
    for (let x = 1; x < width; x++) blocked[x] += blocked[x - 1];
    let start = -1;
    let last = -1;
    let ink = 0;
    for (let x = 0; x < width; x++) {
      if (!dark[y * width + x] || blocked[x] > 0) continue;
      if (start >= 0 && x - last > maxGap) {
        check(start, last, y, ink);
        start = -1;
      }
      if (start < 0) { start = x; ink = 0; }
      last = x;
      ink++;
    }
    if (start >= 0) check(start, last, y, ink);
  }
  return found.map(({ x0, x1, y }) => ({ x0, x1, y }));
};

/** Draws a sharp copy of the page, so results don't depend on the screen size or zoom, and reads it. */
export const linesOfPage = async (page: PDFPageProxy): Promise<SigningLine[]> => {
  const viewport = page.getViewport({ scale: (PAGE_UNITS * 2) / page.getViewport({ scale: 1 }).width });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const canvasContext = canvas.getContext("2d", { willReadFrequently: true });
  if (!canvasContext) return [];
  await page.render({ canvasContext, viewport }).promise;
  return detectSigningLines(canvasContext.getImageData(0, 0, canvas.width, canvas.height));
};

/** The line a click at (x, y) is meant for: on it, just above it or just below it. */
export const lineAt = (lines: SigningLine[], x: number, y: number, above = 45, below = 14) => {
  let best: SigningLine | null = null;
  let bestScore = Infinity;
  for (const line of lines) {
    const sideways = Math.max(line.x0 - x, x - line.x1, 0);
    if (sideways > 25 || line.y - y > above || y - line.y > below) continue;
    // People aim a little above the line they want.
    const score = Math.abs(line.y - 10 - y) + sideways;
    if (score < bestScore) { best = line; bestScore = score; }
  }
  return best;
};

const inkCache = new Map<string, Promise<InkBox>>();

/** Signature images have empty space around the writing; this finds where the writing really is. */
export const inkOf = (src: string): Promise<InkBox> => {
  const cached = inkCache.get(src);
  if (cached) return cached;
  const result = new Promise<InkBox>((resolve) => {
    const whole = { left: 0, right: 1, top: 0, bottom: 1, width: 200, height: 80 };
    const img = new Image();
    img.onerror = () => resolve(whole);
    img.onload = () => {
      // The same 200x80 box the viewer and the PDF export fit images into.
      const fit = Math.min(1, 200 / img.naturalWidth, 80 / img.naturalHeight);
      const size = { width: img.naturalWidth * fit, height: img.naturalHeight * fit };
      try {
        const w = Math.max(1, Math.round(size.width * 2));
        const h = Math.max(1, Math.round(size.height * 2));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        let left = w, right = -1, top = h, bottom = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const p = (y * w + x) * 4;
            if (data[p + 3] < 40 || Math.min(data[p], data[p + 1], data[p + 2]) > 235) continue;
            left = Math.min(left, x); right = Math.max(right, x);
            top = Math.min(top, y); bottom = Math.max(bottom, y);
          }
        }
        if (right < 0) return resolve({ ...whole, ...size });
        resolve({ left: left / w, right: (right + 1) / w, top: top / h, bottom: (bottom + 1) / h, ...size });
      } catch {
        resolve({ ...whole, ...size });
      }
    };
    img.src = src;
  });
  inkCache.set(src, result);
  return result;
};

/** Width of a typed field's text area. Also used by the viewer and the PDF export. */
export const textFieldWidth = (text: string) => Math.max(48, text.length * 9);

/** Where to put a field (its centre, in units) so that it sits on the line. */
export const sitOnLine = (line: SigningLine, near: number, field: { ink: InkBox } | { text: string }, currentScale = 1) => {
  const length = line.x1 - line.x0;
  const centreFor = (w: number) => {
    // On a long line, stay near the click instead of jumping to the middle.
    if (length <= 260 || w >= length) return (line.x0 + line.x1) / 2;
    return Math.max(line.x0 + w / 2, Math.min(line.x1 - w / 2, near));
  };
  if ("text" in field) {
    // 5 units is the distance from the middle of 16-unit text down to its baseline.
    return { x: centreFor(textFieldWidth(field.text) * currentScale), y: line.y - 3 - 5 * currentScale, scale: currentScale };
  }
  const { ink } = field;
  const inkWidth = (ink.right - ink.left) * ink.width;
  const inkHeight = (ink.bottom - ink.top) * ink.height;
  const scale = Math.max(0.5, Math.min(currentScale, (length * 0.95) / inkWidth, 50 / inkHeight));
  return {
    x: centreFor(inkWidth * scale) - ((ink.left + ink.right) / 2 - 0.5) * ink.width * scale,
    y: line.y - 1 - (ink.bottom - 0.5) * ink.height * scale,
    scale,
  };
};

/** A piece of text on the page, in units. y is its baseline. */
interface Label { text: string; x0: number; x1: number; y: number }

const labelsOfPage = async (page: PDFPageProxy): Promise<Label[]> => {
  const viewport = page.getViewport({ scale: PAGE_UNITS / page.getViewport({ scale: 1 }).width });
  const labels: Label[] = [];
  for (const item of (await page.getTextContent()).items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const perChar = (item.width * viewport.scale) / item.str.length;
    // "Name: ______ Date: ______" is often one piece of text, so split it at the blanks.
    for (const part of item.str.matchAll(/(?:(?![_.…-]{3}|\s{3}|(?:[_-]\s){3}).)+/g)) {
      const lead = part[0].match(/^[\s_.…-]*/)![0].length; // the last dots or dashes of a blank
      const text = part[0].slice(lead).trim();
      if (/[a-z0-9]/i.test(text)) labels.push({ text, x0: x + (part.index + lead) * perChar, x1: x + (part.index + part[0].length) * perChar, y });
    }
  }
  return labels;
};

type Purpose = "signature" | "initials" | "other" | null;

const purposeOf = (text: string): Purpose => {
  if (/\binitials?\b/i.test(text)) return "initials";
  if (/^\W*(date|name|print|title)\b/i.test(text) || /\bdate\b/i.test(text)) return "other";
  if (/\bsignature|\bsign here/i.test(text)) return "signature";
  if (/\b(name|title|position|address|e-?mail|phone|tel|company|place|amount|witness)\b/i.test(text)) return "other";
  if (/\bsign(ed|ing|er|atory)?\b/i.test(text) || /^\W*(by|x)\W*$/i.test(text)) return "signature";
  return null;
};

/** What a line is for, from the words before it, else under it, else just above it. */
const purposeOfLine = (line: SigningLine, labels: Label[]): Purpose => {
  const mid = (l: Label) => (l.x0 + l.x1) / 2;
  const sameRow = labels.filter((l) => Math.abs(l.y - line.y) < 12);
  // "Signature ........ 5" in a table of contents is not a place to sign.
  if (sameRow.some((l) => /^\d+$/.test(l.text) && l.x0 > line.x1 - 15 && l.x0 < line.x1 + 40)) return "other";
  const before = sameRow.filter((l) => mid(l) < line.x0 && line.x0 - l.x1 < 120).sort((a, b) => b.x1 - a.x1)[0];
  const overlapping = labels.filter((l) => l.x0 < line.x1 && l.x1 > line.x0 && l.x1 - l.x0 < 400);
  const under = overlapping.filter((l) => l.y > line.y + 5 && l.y < line.y + 30).sort((a, b) => a.y - b.y)[0];
  const over = overlapping.filter((l) => l.y < line.y - 12 && l.y > line.y - 60).sort((a, b) => b.y - a.y)[0];
  for (const label of [before, under, over]) {
    const purpose = label && purposeOf(label.text);
    if (purpose) return purpose;
  }
  return null;
};

export interface TakenSpot { page: number; x: number; y: number }

/**
 * Finds the first free line meant for a signature (or initials): on the page being viewed, else
 * working back from the last page, where agreements are usually signed. Returns null rather than
 * guess when nothing says "sign", unless the page has just one blank line.
 */
export const findSigningSpot = async (
  pdf: PDFDocumentProxy,
  kind: "signature" | "initials",
  currentPage: number,
  /** Fields already on the document, in percent. */
  taken: TakenSpot[]
): Promise<{ page: number; line: SigningLine; pageHeight: number } | null> => {
  const others = Array.from({ length: pdf.numPages }, (_, i) => pdf.numPages - i).filter((n) => n !== currentPage);
  const wanted = kind === "initials" ? /initial/i : /sign|\bby\b|\bx\b/i;
  let onlyLine: { page: number; line: SigningLine; pageHeight: number } | null = null;

  for (const number of [currentPage, ...others]) {
    const page = await pdf.getPage(number);
    const labels = await labelsOfPage(page);
    // Reading the words is quick; only pages that mention signing are worth drawing.
    if (number !== currentPage && !labels.some((l) => wanted.test(l.text))) continue;
    const size = page.getViewport({ scale: 1 });
    const pageHeight = (size.height / size.width) * PAGE_UNITS;
    const lines = (await linesOfPage(page)).sort((a, b) => (Math.abs(a.y - b.y) < 8 ? a.x0 - b.x0 : a.y - b.y));
    const free = lines.filter((line) => !taken.some((t) => {
      const x = (t.x / 100) * PAGE_UNITS;
      const y = (t.y / 100) * pageHeight;
      return t.page === number && x > line.x0 && x < line.x1 && y > line.y - 45 && y < line.y + 8;
    }));
    const line = free.find((l) => purposeOfLine(l, labels) === kind);
    if (line) return { page: number, line, pageHeight };
    if (number === currentPage && kind === "signature" && lines.length === 1 && free.length === 1 && !purposeOfLine(free[0], labels)) {
      onlyLine = { page: number, line: free[0], pageHeight };
    }
  }
  return onlyLine;
};
