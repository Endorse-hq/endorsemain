import { useState, useEffect, useRef } from "react";
import { useAuth } from "@/components/AuthContext";
import { db } from "@/components/client";
import { 
  collection,
  getDocs,
  doc,
  deleteDoc,
  updateDoc,
  query,
  orderBy,
  serverTimestamp,
  setDoc,
  where,
  writeBatch
} from "firebase/firestore";
import { COVER_IMAGE, MAX_POST_BYTES, compressImage, isImageSrc } from "@/lib/blogImage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

import { Link, Navigate } from "react-router-dom";
import { Logo } from "@/components/Logo";
import RichTextEditor from "@/components/blog/RichTextEditor";
import { ARTICLE_CLASS, ARTICLE_TITLE_CLASS, BlogArticle } from "@/components/blog/BlogArticle";
import { type BlogPostRecord, hasContent, plainSpaces, postDate, slugify, summaryOf } from "@/lib/blogContent";
import { ArrowLeft, Edit, ExternalLink, Eye, Image as ImageIcon, Loader2, Plus, Save, Send, Trash2, Upload, X } from "lucide-react";

type EditablePost = Partial<BlogPostRecord> & { isDraft?: boolean };

const NEW_POST: EditablePost = {
  title: "", excerpt: "", content: "", category: "Product Updates", author: "Endorse Team", image: "", isDraft: true,
};

const fieldsOf = (post: EditablePost) => ({
  title: (post.title ?? "").trim(),
  excerpt: (post.excerpt ?? "").trim(),
  content: plainSpaces(post.content ?? ""),
  category: (post.category ?? "").trim() || "Product Updates",
  author: (post.author ?? "").trim() || "Endorse Team",
  image: post.image ?? "",
});

const sizeOf = (post: EditablePost) => new Blob([JSON.stringify(fieldsOf(post))]).size;

/** Two posts can't share an address, so a repeated title gets a number at the end. */
const freeSlug = async (title: string, id: string) => {
  const base = slugify(title) || id.toLowerCase();
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const taken = await getDocs(query(collection(db, "blogs"), where("slug", "==", slug)));
    if (taken.docs.every((d) => d.id === id)) return slug;
  }
  return `${base}-${id.toLowerCase()}`;
};

const AdminBlog = () => {
  const { isAdmin } = useAuth();
  const [posts, setPosts] = useState<EditablePost[]>([]);
  const [loading, setLoading] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [currentPost, setCurrentPost] = useState<EditablePost>(NEW_POST);
  const [dirty, setDirty] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const latest = useRef(currentPost);
  latest.current = currentPost;
  const savingDraft = useRef<Promise<boolean> | null>(null);
  const publishing = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  useEffect(() => {
    if (isAdmin) {
      fetchPosts();
    }
  }, [isAdmin]);

  const fetchPosts = async () => {
    try {
      const [live, drafts] = await Promise.all([
        getDocs(query(collection(db, "blogs"), orderBy("createdAt", "desc"))),
        getDocs(query(collection(db, "blog_drafts"), orderBy("updatedAt", "desc"))).catch((error) => {
          console.error("Error fetching drafts:", error);
          toast.error("Your drafts couldn't load. Please refresh the page.");
          return null;
        }),
      ]);
      setPosts([
        ...(drafts?.docs ?? []).map((d) => ({ ...d.data(), id: d.id, isDraft: true })),
        ...live.docs.map((d) => ({ ...d.data(), id: d.id, isDraft: false })),
      ]);
    } catch (error) {
      console.error("Error fetching posts:", error);
      toast.error("Failed to load posts");
    } finally {
      setLoading(false);
    }
  };

  /** Changes a field of the open post and remembers that there is something to save. */
  const change = (fields: EditablePost) => {
    setCurrentPost((prev) => ({ ...prev, ...fields }));
    setDirty(true);
  };

  const open = (post: EditablePost) => {
    setCurrentPost({ ...post, content: plainSpaces(post.content ?? "") });
    setDirty(false);
    setDraftStatus("idle");
    setPreviewing(false);
    setIsEditing(true);
  };

  /** Saves the open post where readers can't see it. Returns false if it couldn't be saved. */
  const saveDraft = async (): Promise<boolean> => {
    // One save at a time, so an older version can't land after a newer one.
    while (savingDraft.current) await savingDraft.current;
    const post = latest.current;
    if (sizeOf(post) > MAX_POST_BYTES) {
      setDraftStatus("failed");
      toast.error("This post is too large to save. Remove one or two images and try again.", { id: "draft-size" });
      return false;
    }
    const run = async () => {
      setDraftStatus("saving");
      try {
        const ref = post.id ? doc(db, "blog_drafts", post.id) : doc(collection(db, "blog_drafts"));
        if (!post.id) {
          latest.current = { ...latest.current, id: ref.id };
          setCurrentPost((prev) => ({ ...prev, id: ref.id }));
        }
        await setDoc(ref, { ...fieldsOf(post), updatedAt: serverTimestamp() });
        // Typing may have continued while this was saving.
        if (JSON.stringify(fieldsOf(latest.current)) === JSON.stringify(fieldsOf(post))) setDirty(false);
        setDraftStatus("saved");
        return true;
      } catch (error) {
        console.error("Error saving draft:", error);
        setDraftStatus("failed");
        return false;
      }
    };
    const current = run();
    savingDraft.current = current;
    const ok = await current;
    savingDraft.current = null;
    return ok;
  };

  // New posts save themselves a few seconds after typing stops. Published ones change only on Update.
  useEffect(() => {
    if (!isEditing || !dirty || !currentPost.isDraft || submitting) return;
    if (!currentPost.title?.trim() && !hasContent(currentPost.content ?? "")) return;
    const timer = setTimeout(() => { if (!publishing.current) saveDraft(); }, 4000);
    return () => clearTimeout(timer);
  }, [isEditing, dirty, currentPost, submitting]);

  useEffect(() => {
    if (!isEditing || !dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isEditing, dirty]);

  // The page behind the editor shouldn't scroll.
  useEffect(() => {
    document.body.style.overflow = isEditing ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [isEditing]);

  const closeEditor = async () => {
    const post = latest.current;
    const worthKeeping = !!post.title?.trim() || hasContent(post.content ?? "");
    if (dirty && worthKeeping) {
      if (post.isDraft) {
        if (!(await saveDraft()) && !window.confirm("This draft couldn't be saved. Close it and lose your latest changes?")) return;
      } else if (!window.confirm("Close without updating? Your changes to this post will be lost.")) return;
    }
    setIsEditing(false);
    fetchPosts();
  };

  const handleSaveDraft = async () => {
    if (await saveDraft()) toast.success("Draft saved. Only admins can see it.");
    else toast.error("This draft couldn't be saved. Please try again.", { id: "draft-size" });
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // lets the same file be chosen again
    if (!file) return;

    setUploadingImage(true);
    try {
      const image = await compressImage(file, COVER_IMAGE);
      change({ image });
      toast.success("Image added. It's saved when you save the post.");
    } catch (error) {
      console.error("Error adding image:", error);
      toast.error(error instanceof Error ? error.message : "Failed to add image");
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSave = async () => {
    const post = latest.current;
    if (!post.title?.trim() || !hasContent(post.content ?? "")) {
      toast.error("Please add a title and some text first.");
      return;
    }
    if (sizeOf(post) > MAX_POST_BYTES) {
      toast.error("This post is too large to save. Remove one or two images and try again.");
      return;
    }

    setSubmitting(true);
    publishing.current = true;
    try {
      if (savingDraft.current) await savingDraft.current;
      const id = latest.current.id ?? doc(collection(db, "blogs")).id;
      const postData = { ...fieldsOf(post), id, updatedAt: serverTimestamp() };
      // The address is set once. Changing it later would break links people have already shared.
      const slug = post.slug || (await freeSlug(postData.title, id));
      if (post.isDraft) {
        const batch = writeBatch(db);
        batch.set(doc(db, "blogs", id), { ...postData, slug, createdAt: serverTimestamp() });
        batch.delete(doc(db, "blog_drafts", id));
        await batch.commit();
      } else {
        await updateDoc(doc(db, "blogs", id), { ...postData, slug });
      }
      toast.success(post.isDraft ? "Post published" : "Post updated", {
        action: { label: "View", onClick: () => window.open(`/blog/${slug}`, "_blank", "noopener") },
      });
      setDirty(false);
      setIsEditing(false);
      fetchPosts();
    } catch (error) {
      console.error("Error saving post:", error);
      toast.error("The post couldn't be saved. Your text is still here, so please try again.");
    } finally {
      publishing.current = false;
      setSubmitting(false);
    }
  };

  const handleDelete = async (post: EditablePost) => {
    const question = post.isDraft
      ? `Delete the draft "${post.title || "Untitled"}"? This can't be undone.`
      : `Delete "${post.title}"? It will disappear from the blog and links to it will stop working. This can't be undone.`;
    if (!window.confirm(question)) return;
    try {
      await deleteDoc(doc(db, post.isDraft ? "blog_drafts" : "blogs", post.id!));
      toast.success(post.isDraft ? "Draft deleted" : "Post deleted");
      fetchPosts();
    } catch (error) {
      console.error("Error deleting post:", error);
      toast.error("Failed to delete post");
    }
  };

  const spaceUsed = isEditing ? Math.round((sizeOf(currentPost) / MAX_POST_BYTES) * 100) : 0;

  if (!isAdmin) {
    return <Navigate to="/dashboard" />;
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur">
        <div className="container flex h-16 items-center justify-between px-4 md:px-6">
          <div className="flex items-center gap-4">
            <Link to="/dashboard">
              <Logo className="h-9 md:h-10" />
            </Link>
            <h1 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Blog Admin</h1>
          </div>
          <Button variant="outline" asChild>
            <Link to="/blog" target="_blank"><ExternalLink className="w-4 h-4 mr-2" /> View Public Blog</Link>
          </Button>
        </div>
      </header>

      <main className="container py-10 px-4 md:px-6 max-w-5xl mx-auto">
        <div className="flex justify-between items-center mb-8">
          <div>
            <h2 className="text-3xl font-bold">Manage Content</h2>
            <p className="text-muted-foreground">Create and edit blog posts for Endorse.</p>
          </div>
          {!isEditing && (
            <Button onClick={() => open(NEW_POST)}>
              <Plus className="w-4 h-4 mr-2" /> New Post
            </Button>
          )}
        </div>

        {isEditing && (
          <div className="fixed inset-0 z-50 bg-background overflow-y-auto animate-in fade-in zoom-in-95 duration-200">
            <div className="sticky top-0 z-40 bg-background/95 backdrop-blur border-b px-2 md:px-4 h-[61px] flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 md:gap-4">
                <Button variant="ghost" size="sm" onClick={closeEditor} disabled={submitting}>
                  <ArrowLeft className="w-4 h-4 mr-2" /> Close
                </Button>
                <span className="hidden truncate text-sm font-medium text-muted-foreground sm:inline" aria-live="polite">
                  {!currentPost.isDraft ? (dirty ? "Published post · changes not saved" : "Published post")
                    : draftStatus === "saving" ? "Saving draft..."
                    : draftStatus === "failed" ? "Draft not saved"
                    : dirty ? "Draft · changes not saved yet"
                    : draftStatus === "saved" ? "Draft saved" : "Draft"}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" size="sm" className="h-10 rounded-full" onClick={() => setPreviewing((v) => !v)} aria-label={previewing ? "Back to editing" : "Preview"}>
                {previewing ? <Edit className="w-4 h-4 md:mr-2" /> : <Eye className="w-4 h-4 md:mr-2" />}
                <span className="hidden md:inline">{previewing ? "Back to editing" : "Preview"}</span>
              </Button>
              {currentPost.isDraft && (
                <Button variant="outline" size="sm" className="h-10 rounded-full" onClick={handleSaveDraft} disabled={submitting} aria-label="Save draft">
                  <Save className="w-4 h-4 md:mr-2" /><span className="hidden md:inline">Save draft</span>
                </Button>
              )}
              <Button onClick={handleSave} disabled={submitting} className="bg-[#FFC83D] text-black hover:bg-[#FFC83D]/90 rounded-full px-6">
                {submitting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                {currentPost.isDraft ? "Publish" : "Update"}
              </Button>
              </div>
            </div>

            {previewing && (
              <div className="container mx-auto max-w-3xl px-4 py-10 md:px-0">
                <BlogArticle post={{ ...currentPost, title: currentPost.title || "Untitled" }} />
              </div>
            )}

            {/* Hidden, not removed, during a preview, so the cursor and undo history survive. */}
            <div className={`max-w-3xl mx-auto py-12 px-4 md:px-0 ${previewing ? "hidden" : ""}`}>
              <textarea
                value={currentPost.title}
                onChange={e => change({ title: e.target.value.replace(/\n/g, " ") })}
                ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
                rows={1}
                placeholder="Title"
                aria-label="Title"
                className={`${ARTICLE_TITLE_CLASS} mb-8 block w-full resize-none overflow-hidden border-none bg-transparent text-foreground outline-none placeholder:text-muted-foreground/30 focus:ring-0`}
              />

              <div className={`${ARTICLE_CLASS} mb-16`}>
                <RichTextEditor
                  key={currentPost.isDraft ? "draft" : currentPost.id}
                  value={currentPost.content || ""}
                  onChange={(content, byUser) => (byUser ? change({ content }) : setCurrentPost((prev) => ({ ...prev, content })))}
                  placeholder="Tell your story..."
                />
              </div>

              <div className="border-t pt-8 pb-20">
                <h3 className="text-xl font-bold mb-6 font-display">Post Settings</h3>
                <div className="grid md:grid-cols-2 gap-8">
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <Label htmlFor="category" className="text-muted-foreground text-xs uppercase tracking-wider">Category</Label>
                      <Input 
                        id="category" 
                        value={currentPost.category} 
                        onChange={e => change({ category: e.target.value })}
                        placeholder="e.g. Product Updates"
                        list="blog-categories"
                        className="bg-secondary/50 border-transparent focus:bg-background"
                      />
                      <datalist id="blog-categories">
                        {[...new Set(posts.map((p) => p.category).filter(Boolean))].map((c) => <option key={c} value={c} />)}
                      </datalist>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="author" className="text-muted-foreground text-xs uppercase tracking-wider">Author</Label>
                      <Input 
                        id="author" 
                        value={currentPost.author} 
                        onChange={e => change({ author: e.target.value })}
                        className="bg-secondary/50 border-transparent focus:bg-background"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="excerpt" className="text-muted-foreground text-xs uppercase tracking-wider">Summary</Label>
                      <Textarea 
                        id="excerpt" 
                        value={currentPost.excerpt} 
                        onChange={e => change({ excerpt: e.target.value })}
                        placeholder={summaryOf({ content: currentPost.content }) || "One or two sentences about the post"}
                        rows={3}
                        className="bg-secondary/50 border-transparent focus:bg-background resize-none"
                      />
                      <p className="text-xs text-muted-foreground">
                        Shown on the blog page and in Google. {(currentPost.excerpt ?? "").trim().length > 160 ? "It's over 160 characters, so Google may cut it short." : "Leave it empty to use your first paragraph."}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-muted-foreground text-xs uppercase tracking-wider mb-2 block">Featured Image</Label>
                    <div className="flex flex-col gap-4">
                      {currentPost.image ? (
                        <div className="relative w-full aspect-video rounded-lg overflow-hidden border bg-muted">
                          {isImageSrc(currentPost.image) ? (
                            <img src={currentPost.image} alt="Preview" className="w-full h-full object-cover" />
                          ) : (
                            <div className={`w-full h-full ${currentPost.image}`} />
                          )}
                          <Button 
                            type="button"
                            variant="destructive" 
                            size="icon" 
                            className="absolute top-2 right-2 h-8 w-8 rounded-full shadow-sm"
                            onClick={() => change({ image: "" })}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <div className="w-full aspect-video rounded-lg border-2 border-dashed flex flex-col items-center justify-center bg-secondary/30 text-muted-foreground hover:bg-secondary/50 transition-colors">
                          <ImageIcon className="w-10 h-10 mb-2 opacity-50" />
                          <span className="text-sm font-medium">Add a cover image</span>
                        </div>
                      )}
                      <div>
                        <label className="cursor-pointer inline-block w-full">
                          <div className="flex justify-center items-center gap-2 px-4 py-2.5 bg-secondary text-secondary-foreground rounded-lg hover:bg-secondary/80 transition-colors w-full text-sm font-medium">
                            {uploadingImage ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                            {currentPost.image ? "Change Image" : "Upload Image"}
                          </div>
                          <input 
                            type="file" 
                            className="hidden" 
                            accept="image/*" 
                            onChange={handleImageUpload}
                            disabled={uploadingImage}
                          />
                        </label>
                        <p className="text-[11px] text-center text-muted-foreground mt-2">Best size: 1200 x 675 pixels. It's cropped to fit.</p>
                        <p className={`mt-1 text-center text-[11px] ${spaceUsed > 80 ? "font-semibold text-red-600" : "text-muted-foreground"}`}>
                          This post uses {spaceUsed}% of the space allowed. Pictures take up the most.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="space-y-4">
          <h3 className="font-semibold text-lg">Drafts and Posts</h3>
          {loading ? (
            <div className="flex justify-center p-12">
              <Loader2 className="w-8 h-8 animate-spin text-primary" />
            </div>
          ) : posts.length === 0 ? (
            <p className="text-center py-12 text-muted-foreground bg-secondary/20 rounded-xl border border-dashed">No posts found. Create your first one!</p>
          ) : (
            <div className="grid gap-4">
              {posts.map(post => (
                <Card key={post.id} className="hover:border-primary/30 transition-colors">
                  <CardContent className="p-4 flex items-center justify-between">
                    <div className="flex min-w-0 flex-col">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        {post.isDraft && <span className="rounded bg-[#FFC83D]/40 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-black">Draft</span>}
                        <span className="text-[10px] font-bold uppercase tracking-wider bg-primary/10 text-primary px-2 py-0.5 rounded">
                          {post.category}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {post.isDraft ? `Last saved ${postDate(post.updatedAt)}` : postDate(post.createdAt)}
                        </span>
                      </div>
                      <h4 className="font-bold">{post.title || "Untitled"}</h4>
                      <p className="text-xs text-muted-foreground line-clamp-1">{summaryOf(post)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!post.isDraft && (
                        <Button variant="ghost" size="icon" asChild>
                          <Link to={`/blog/${post.slug || post.id}`} target="_blank" aria-label={`View ${post.title}`}><ExternalLink className="w-4 h-4" /></Link>
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" onClick={() => open(post)} aria-label={`Edit ${post.title || "Untitled"}`}>
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10" onClick={() => handleDelete(post)} aria-label={`Delete ${post.title || "Untitled"}`}>
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

export default AdminBlog;
