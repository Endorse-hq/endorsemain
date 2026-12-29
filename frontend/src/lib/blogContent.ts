import DOMPurify from "dompurify";

export interface BlogPostRecord {
  id: string;
  title: string;
  excerpt: string;
  content: string;
  category: string;
  author: string;
  image: string;
  slug: string;
  createdAt?: any;
  updatedAt?: any;
}

const VIDEO_HOSTS = ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "player.vimeo.com"];

/** The editor joins words with non-breaking spaces, which stops lines wrapping between words. */
export const plainSpaces = (html: string) => (html || "").replace(/&nbsp;|\u00a0/g, " ");

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

/** Article HTML that is safe to show and matches the site, whatever app the text was copied from. */
export const articleHtml = (content: string) => {
  const clean = DOMPurify.sanitize(plainSpaces(content), { ADD_TAGS: ["iframe"], ADD_ATTR: ["allowfullscreen", "target"] });
  const doc = parse(clean);

  // The post title is the page's only main heading.
  doc.querySelectorAll("h1").forEach((h1) => {
    const h2 = doc.createElement("h2");
    for (const { name, value } of Array.from(h1.attributes)) h2.setAttribute(name, value);
    h2.append(...Array.from(h1.childNodes));
    h1.replaceWith(h2);
  });

  // Copied "black" text would be unreadable on a dark page, and copied link colours don't match ours.
  doc.querySelectorAll<HTMLElement>("[style]").forEach((el) => {
    const color = el.style.color.replace(/\s/g, "");
    if (color === "black" || color === "rgb(0,0,0)" || el.closest("a") || el.querySelector("a")) el.style.removeProperty("color");
    if (el.style.backgroundColor === "transparent") el.style.removeProperty("background-color");
    if (!el.getAttribute("style")?.trim()) el.removeAttribute("style");
  });

  doc.querySelectorAll("iframe").forEach((frame) => {
    let url: URL | null = null;
    try { url = new URL(frame.src); } catch { /* removed below */ }
    if (url?.protocol === "https:" && VIDEO_HOSTS.includes(url.hostname)) {
      frame.setAttribute("loading", "lazy");
      frame.setAttribute("title", "Video");
    } else frame.remove();
  });
  doc.querySelectorAll("img").forEach((img) => {
    img.setAttribute("loading", "lazy");
    if (!img.hasAttribute("alt")) img.setAttribute("alt", "");
  });
  doc.querySelectorAll("a[target]").forEach((a) => a.setAttribute("rel", "noopener noreferrer"));
  return doc.body.innerHTML;
};

export const plainText = (html: string) => {
  // A space after each block, so the last word of one doesn't join the first word of the next.
  const doc = parse(plainSpaces(html).replace(/<\/(p|h[1-6]|li|td|th|blockquote|pre)>|<br\s*\/?>/gi, "$& "));
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
};

/** True when there is something to read or look at, not just empty lines. */
export const hasContent = (html: string) => !!plainText(html) || /<(img|iframe)\b/i.test(html || "");

export const readingTime = (html: string) => `${Math.max(1, Math.round(plainText(html).split(" ").length / 220))} min read`;

/** The summary the author wrote, or the first full paragraph when there isn't one. */
export const summaryOf = (post: { excerpt?: string; content?: string }) => {
  if (post.excerpt?.trim()) return post.excerpt.trim();
  const paragraphs = Array.from(parse(plainSpaces(post.content ?? "")).querySelectorAll("p"), (p) => (p.textContent ?? "").replace(/\s+/g, " ").trim());
  const text = paragraphs.find((p) => p.length >= 60 && !p.includes(" | ")) ?? "";
  return text.length <= 160 ? text : `${text.slice(0, 157).replace(/\s+\S*$/, "")}…`;
};

export const slugify = (title: string) =>
  title.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90).replace(/-+$/, "");

export const postDate = (createdAt: any) =>
  createdAt?.seconds
    ? new Date(createdAt.seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
    : "";
