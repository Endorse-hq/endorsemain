import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { db } from "@/components/client";
import { doc, getDocFromServer, collection, query, where, getDocs } from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { ArrowLeft, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { BlogArticle } from "@/components/blog/BlogArticle";
import { useDocumentMeta } from "@/components/FeaturePage";
import { type BlogPostRecord, summaryOf } from "@/lib/blogContent";

const BlogPost = () => {
  const { id } = useParams();
  const [post, setPost] = useState<BlogPostRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useDocumentMeta(
    post ? `${post.title} | Endorse Blog` : "Endorse Blog",
    post ? summaryOf(post) || post.title : "Product updates and practical advice on e-signatures and documents.",
    `/blog/${post?.slug || id}`
  );

  useEffect(() => {
    const fetchPost = async () => {
      if (!id) return;
      setPost(null);
      setFailed(false);
      setLoading(true);
      try {
        // Try to fetch by ID first
        try {
          const docSnap = await getDocFromServer(doc(db, "blogs", id));
          if (docSnap.exists()) {
            setPost({ ...docSnap.data(), id: docSnap.id } as BlogPostRecord);
            setLoading(false);
            return;
          }
        } catch (e) {
          // Ignore error and fall back to slug query
        }

        // Fetch by slug
        const q = query(collection(db, "blogs"), where("slug", "==", id));
        const querySnapshot = await getDocs(q);
        if (!querySnapshot.empty) {
          setPost({ ...querySnapshot.docs[0].data(), id: querySnapshot.docs[0].id } as BlogPostRecord);
        }
      } catch (error) {
        console.error("Error fetching post:", error);
        setFailed(true);
      } finally {
        setLoading(false);
      }
    };

    fetchPost();
    window.scrollTo(0, 0);
  }, [id]);


  const share = async () => {
    const url = window.location.href;
    if (navigator.share) return void navigator.share({ title: post?.title, url }).catch(() => {});
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied to clipboard");
    } catch {
      toast.error("Couldn't copy the link. Please copy it from the address bar.");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <SiteHeader />
        <div className="flex flex-1 items-center justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      </div>
    );
  }

  if (!post) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <SiteHeader />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-24 text-center">
          <h1 className="text-2xl md:text-3xl font-bold">{failed ? "This article couldn't load" : "Post not found"}</h1>
          <p className="text-muted-foreground">{failed ? "Please check your connection and refresh the page." : "This article may have been moved or removed."}</p>
          <Button asChild className="h-12 rounded-full bg-[#0A66C2] px-6 font-bold text-white hover:bg-[#08519c]">
            <Link to="/blog">Back to Blog</Link>
          </Button>
        </main>
        <SiteFooter />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />

      <main className="pt-6 md:pt-10 pb-16 md:pb-20 px-4 md:px-6">
        <article className="container mx-auto max-w-3xl px-0">
          <Link to="/blog" className="-ml-2 mb-4 md:mb-6 inline-flex h-10 items-center gap-2 rounded-full px-2 text-sm font-semibold text-[#0A66C2] hover:bg-[#0A66C2]/5 hover:text-[#08519c]">
            <ArrowLeft className="w-4 h-4" /> All articles
          </Link>
          <BlogArticle
            post={post}
            actions={
              <Button variant="ghost" size="icon" className="h-11 w-11 rounded-full" onClick={share} aria-label="Share post">
                <Share2 className="w-4 h-4" />
              </Button>
            }
          />

          <footer className="pt-10 md:pt-12 border-t border-border">
            <div className="bg-secondary/30 rounded-2xl p-6 md:p-8 text-center">
              <h3 className="text-xl font-bold mb-4">Enjoyed this article?</h3>
              <p className="text-muted-foreground mb-6">Share it with your network or check out more insights from the Endorse team.</p>
              <div className="flex flex-col sm:flex-row justify-center gap-3 sm:gap-4">
                <Button variant="outline" asChild className="h-12 rounded-full border-[#0A66C2]/30 px-6 font-bold text-[#0A66C2] hover:bg-[#0A66C2]/5 hover:text-[#08519c]">
                  <Link to="/blog">Browse More Posts</Link>
                </Button>
                <Button className="h-12 rounded-full bg-[#FFC83D] px-6 font-bold text-black hover:bg-[#e6b435]" asChild>
                  <Link to="/auth">Start Signing Free</Link>
                </Button>
              </div>
            </div>
          </footer>
        </article>
      </main>
      <SiteFooter />
    </div>
  );
};

export default BlogPost;
