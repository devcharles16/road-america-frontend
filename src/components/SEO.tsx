import { Helmet } from 'react-helmet-async';
import { formatPageTitle } from '../lib/pageTitle';
import { absoluteSiteUrl } from '../config/site';

interface SEOProps {
    title: string;
    description?: string;
    canonical?: string;
    keywords?: string[];
    ogImage?: string;
    ogType?: 'website' | 'article';
    tabTitle?: string;
}

const SEO = ({
    title,
    description = "Road America Auto Transport: clear car shipping quotes, easy online booking, and personal support from quote to delivery.",
    canonical,
    keywords = [],
    ogImage = '/logo.png', // Default to logo if no specific image is provided
    ogType = 'website',
    tabTitle,
}: SEOProps) => {
    // Always the production host (src/config/site.ts), never the host the page happens to be
    // served from, so deploy previews point search engines at production. Without an explicit
    // canonical, the current path is used without its query string.
    const fullCanonical = absoluteSiteUrl(canonical ?? window.location.pathname);
    const fullOgImage = absoluteSiteUrl(ogImage);

    return (
        <Helmet>
            {/* Standard Metadata */}
            <title>{formatPageTitle(title, tabTitle)}</title>
            <meta name="description" content={description} />
            {keywords.length > 0 && <meta name="keywords" content={keywords.join(', ')} />}
            <link rel="canonical" href={fullCanonical} />

            {/* Open Graph / Facebook */}
            <meta property="og:type" content={ogType} />
            <meta property="og:url" content={fullCanonical} />
            <meta property="og:title" content={title} />
            <meta property="og:description" content={description} />
            <meta property="og:image" content={fullOgImage} />

            {/* Twitter */}
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:url" content={fullCanonical} />
            <meta name="twitter:title" content={title} />
            <meta name="twitter:description" content={description} />
            <meta name="twitter:image" content={fullOgImage} />
        </Helmet>
    );
};

export default SEO;
