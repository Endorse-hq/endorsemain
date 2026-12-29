import { type ReactNode, useMemo } from "react";
import "@/lib/editorFonts";
import { isImageSrc } from "@/lib/blogImage";
import { type BlogPostRecord, articleHtml, postDate, readingTime } from "@/lib/blogContent";

/** Text styles for an article. The editor uses the same ones, so writing looks like the published post. */
export const ARTICLE_CLASS = `prose md:prose-lg lg:prose-xl dark:prose-invert max-w-none leading-relaxed
  prose-img:rounded-2xl prose-img:shadow-lg prose-img:mx-auto
  prose-headings:font-display prose-headings:font-bold
  prose-a:text-primary prose-a:no-underline hover:prose-a:underline`;

export const ARTICLE_TITLE_CLASS = "font-display text-3xl sm:text-4xl md:text-5xl font-bold leading-tight tracking-tight break-words";

/** A post as readers see it. Used by the public page and by the preview in Blog Admin. */
export const BlogArticle = ({ post, actions }: { post: Partial<BlogPostRecord>; actions?: ReactNode }) => {
  const html = useMemo(() => articleHtml(post.content ?? ""), [post.content]);
  return (
    <>
      <header className="mb-10 md:mb-12">
        {post.category && (
          <div className="mb-6 flex text-sm font-bold uppercase tracking-wider text-primary">
            <span className="rounded-full bg-primary/10 px-3 py-1">{post.category}</span>
          </div>
        )}
        <h1 className={`${ARTICLE_TITLE_CLASS} mb-6 md:mb-8`}>{post.title}</h1>

        {post.image && (
          <div className="mb-8 aspect-video w-full overflow-hidden rounded-2xl shadow-xl md:mb-12 md:rounded-3xl">
            {isImageSrc(post.image) ? (
              <img src={post.image} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className={`h-full w-full ${post.image}`} />
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 border-y border-border/50 py-4 md:py-6">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{post.author}</span>
            {postDate(post.createdAt) && <span>{postDate(post.createdAt)}</span>}
            <span>{readingTime(post.content ?? "")}</span>
          </div>
          {actions}
        </div>
      </header>

      <div className={`${ARTICLE_CLASS} mb-16`} style={{ overflowWrap: "break-word" }} dangerouslySetInnerHTML={{ __html: html }} />
    </>
  );
};
