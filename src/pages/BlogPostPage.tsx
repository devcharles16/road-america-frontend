import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import { Helmet } from "react-helmet-async";
import { fetchPostBySlug, type BlogPost } from "../services/blogService";
import SEO from "../components/SEO";

const SITE_URL = "https://roadamericatransport.com"; // www 301-redirects here

// Images inside article text: load lazily and never overflow on phones.
const markdownComponents: Components = {
  img: ({ src, alt, title }) => (
    <img src={src} alt={alt ?? ""} title={title} loading="lazy" decoding="async" className="h-auto max-w-full" />
  ),
};

const BlogPostPage = () => {
  const { slug } = useParams<{ slug: string }>();
  const [post, setPost] = useState<BlogPost | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await fetchPostBySlug(slug);
        if (!data) {
          setError("This article could not be found.");
        } else {
          setPost(data);
        }
      } catch (err: any) {
        console.error(err);
        setError("Failed to load this article.");
      } finally {
        setLoading(false);
      }
    })();
  }, [slug]);

  if (loading) {
    return (
      <main className="bg-brand-dark text-text-primary min-h-screen px-4 py-12">
        <div className="mx-auto max-w-3xl">
          <p className="text-sm text-text-muted">Loading article…</p>
        </div>
      </main>
    );
  }

  if (error || !post) {
    return (
      <main className="bg-brand-dark text-text-primary min-h-screen px-4 py-12">
        <div className="mx-auto max-w-3xl space-y-4">
          <p className="text-sm text-accent-dark-red">{error || "Article not found."}</p>
          <Link to="/blog" className="text-xs text-primary hover:text-primary-hover">
            ← Back to articles
          </Link>
        </div>
      </main>
    );
  }

  const canonicalPath = `/blog/${post.slug}`;
  const fullCanonicalUrl = `${SITE_URL}${canonicalPath}`;

  const articleSchema = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.excerpt || undefined,
    image: post.imageUrl || undefined,
    datePublished: post.publishedAt || post.createdAt,
    dateModified: post.updatedAt || post.publishedAt || post.createdAt,
    author: {
      "@type": "Organization",
      name: "Road America Auto Transport",
    },
    publisher: {
      "@type": "Organization",
      name: "Road America Auto Transport",
      logo: {
        "@type": "ImageObject",
        url: `${SITE_URL}/logo.png`,
      },
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": fullCanonicalUrl,
    },
  };

  const breadcrumbSchema = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_URL}/` },
      { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE_URL}/blog` },
      { "@type": "ListItem", position: 3, name: post.title, item: fullCanonicalUrl },
    ],
  };

  return (
    <main className="bg-brand-dark text-text-primary min-h-screen px-4 py-12">
      <SEO
        title={post.title}
        description={post.excerpt || undefined}
        canonical={canonicalPath}
        ogImage={post.imageUrl || undefined}
        ogType="article"
      />
      <Helmet>
        <script type="application/ld+json">{JSON.stringify(articleSchema)}</script>
        <script type="application/ld+json">{JSON.stringify(breadcrumbSchema)}</script>
      </Helmet>
      <div className="mx-auto max-w-3xl">
        <Link
          to="/blog"
          className="text-xs text-primary hover:text-primary-hover"
        >
          ← Back to articles
        </Link>

        <h1 className="mt-3 text-3xl font-display font-semibold">
          {post.title}
        </h1>
        {post.publishedAt && (
          <p className="mt-2 text-xs text-text-muted">
            {new Date(post.publishedAt).toLocaleDateString()}
          </p>
        )}

        {post.imageUrl && (
          <figure className="mt-6 mb-4 aspect-[1200/630] w-full overflow-hidden rounded-2xl border border-[#172B3D]/10 bg-[#172B3D]/5">
            <img
              src={post.imageUrl}
              alt={post.imageAlt || ""}
              decoding="async"
              fetchPriority="high"
              className="h-full w-full object-cover"
            />
          </figure>
        )}

        <article className="mt-6 prose prose-sm max-w-none prose-headings:font-display prose-headings:text-text-primary prose-p:text-text-supporting prose-li:text-text-supporting prose-strong:text-text-primary prose-blockquote:text-text-muted prose-a:text-primary hover:prose-a:text-primary-hover prose-img:rounded-xl">
          <ReactMarkdown components={markdownComponents}>{post.content}</ReactMarkdown>
        </article>

      </div>
    </main>
  );
};

export default BlogPostPage;
