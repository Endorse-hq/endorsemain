import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * Prepares pasted content for the blog editor. Tables arrive in several shapes: as HTML (web pages,
 * Word, Google Docs, the Claude app), as Markdown (| a | b |), or drawn with lines (Claude Code in a
 * terminal). They all end up as simple HTML tables, which is what the editor can edit.
 */

const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/m;
const MARKDOWN_BLOCK = /^(#{1,6}\s+\S|```|>\s+\S|\s*[-*+]\s+\S|\s*\d+[.)]\s+\S)/m;
const MARKDOWN_INLINE = /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/;
const BOX_BORDER = /^\s*[┌┬┐├┼┤└┴┘╭╮╰╯╞╪╡╔╦╗╠╬╣╚╩╝─━═\s]+$/;
const BOX_ROW = /^\s*[│┃║].*[│┃║]\s*$/;
const STRUCTURE = "table,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,strong,b,em,i,a[href],img";

const looksLikeMarkdown = (text: string) =>
  TABLE_DIVIDER.test(text) || MARKDOWN_BLOCK.test(text) || MARKDOWN_INLINE.test(text);

/** Turns tables drawn with box characters into Markdown tables; other lines stay as they are. */
export const boxTablesToMarkdown = (text: string) => {
  const out: string[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length;) {
    if (!BOX_ROW.test(lines[i]) && !(BOX_BORDER.test(lines[i]) && lines[i].trim() && BOX_ROW.test(lines[i + 1] ?? ""))) {
      out.push(lines[i++]);
      continue;
    }
    // Lines between two borders. A long cell wraps onto extra lines inside the same group.
    const groups: string[][][] = [[]];
    while (i < lines.length && lines[i].trim() && (BOX_ROW.test(lines[i]) || BOX_BORDER.test(lines[i]))) {
      if (BOX_ROW.test(lines[i])) {
        groups[groups.length - 1].push(lines[i].trim().slice(1, -1).split(/[│┃║]/).map((c) => c.trim()));
      } else {
        groups.push([]);
      }
      i++;
    }
    const filled = groups.filter((g) => g.length);
    const merge = (group: string[][]) =>
      group[0].map((_, col) => group.map((line) => line[col] ?? "").filter(Boolean).join(" "));
    // With a border under the header only, every following line is its own row.
    const rows = filled.length > 2 ? filled.map(merge) : filled.length === 2 ? [merge(filled[0]), ...filled[1]] : filled[0];
    const md = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
    out.push("", md(rows[0]), md(rows[0].map(() => "---")), ...rows.slice(1).map(md), "");
  }
  return out.join("\n");
};

/** Editor cells hold one line of text, so paragraphs and lists inside a cell are joined up. */
const flattenCell = (cell: Element) => {
  cell.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
  cell.querySelectorAll("li").forEach((li) => { if (li.nextElementSibling) li.append("; "); });
  cell.querySelectorAll("p,div,li,ul,ol,h1,h2,h3,h4,h5,h6,blockquote,pre,section").forEach((block) => {
    if (block.nextSibling) block.append(" ");
    block.replaceWith(...Array.from(block.childNodes));
  });
};

const simplifyTable = (table: HTMLTableElement, doc: Document) => {
  const grid: (Element | undefined)[][] = [];
  Array.from(table.rows).forEach((row, y) => {
    grid[y] ??= [];
    let x = 0;
    for (const cell of Array.from(row.cells)) {
      while (grid[y][x]) x++;
      const td = doc.createElement("td");
      flattenCell(cell);
      const isHeader = cell.tagName === "TH";
      const inner = isHeader ? doc.createElement("strong") : td;
      inner.append(...Array.from(cell.childNodes));
      if (isHeader && inner.textContent?.trim()) td.append(inner);
      // Merged cells aren't supported by the editor: keep the text once and leave the rest empty.
      for (let dy = 0; dy < Math.min(cell.rowSpan || 1, table.rows.length - y); dy++) {
        for (let dx = 0; dx < Math.min(cell.colSpan || 1, 50); dx++) {
          (grid[y + dy] ??= [])[x + dx] = dx || dy ? doc.createElement("td") : td;
        }
      }
      x += cell.colSpan || 1;
    }
  });
  const width = Math.max(0, ...grid.map((r) => r.length));
  if (!width) return table.remove();

  const clean = doc.createElement("table");
  const body = clean.appendChild(doc.createElement("tbody"));
  for (const cells of grid) {
    const tr = body.appendChild(doc.createElement("tr"));
    for (let x = 0; x < width; x++) {
      const td = cells[x] ?? doc.createElement("td");
      // An empty cell needs a line break, or the editor drops it and the columns shift.
      if (!td.textContent?.trim() && !td.querySelector("img")) td.replaceChildren(doc.createElement("br"));
      tr.append(td);
    }
  }
  if (table.caption?.textContent?.trim()) {
    const p = doc.createElement("p");
    p.textContent = table.caption.textContent.trim();
    table.before(p);
  }
  table.replaceWith(clean);
};

/** Drops colours and sizes copied from other apps, so articles match the site, and simplifies tables. */
export const cleanPastedHtml = (html: string) => {
  const doc = new DOMParser().parseFromString(DOMPurify.sanitize(html), "text/html");
  doc.querySelectorAll<HTMLElement>("[style]").forEach((el) => {
    for (const prop of ["color", "background", "background-color", "font-size", "font-family", "line-height"]) el.style.removeProperty(prop);
  });
  // Copied non-breaking spaces stop lines wrapping between words.
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) texts.currentNode.nodeValue = texts.currentNode.nodeValue!.replace(/\u00a0/g, " ");
  // Innermost first, so a table inside a cell becomes plain text of that cell.
  const tables = Array.from(doc.querySelectorAll("table"));
  tables.reverse().forEach((table) => {
    if (table.parentElement?.closest("table")) table.replaceWith(Array.from(table.querySelectorAll("td,th"), (c) => c.textContent?.trim()).filter(Boolean).join("; "));
    else simplifyTable(table, doc);
  });
  return doc.body.innerHTML;
};

/** HTML to insert for a paste, or null to let the editor handle it as usual. */
export const pastedHtml = (html: string, text: string): string | null => {
  const hasStructure = !!html && !!new DOMParser().parseFromString(html, "text/html").querySelector(STRUCTURE);
  if (hasStructure) return cleanPastedHtml(html);
  const source = boxTablesToMarkdown(text);
  if (looksLikeMarkdown(source)) return cleanPastedHtml(marked.parse(source, { async: false, gfm: true, breaks: false }));
  return html ? cleanPastedHtml(html) : null;
};
