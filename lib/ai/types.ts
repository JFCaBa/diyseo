import type { GeneratedArticleInput, GeneratedBrandDNAInput, GeneratedSocialPosts, ProspectAssessment, ReplyClassValue } from "@/lib/validations";

export type ArticleGenerationContext = {
  keyword?: string;
  site: {
    name: string;
    domain: string;
  };
  /** The site's real pages (from its sitemap). Generated articles may only link to these. */
  sitePages?: string[];
  brandProfile: {
    contentLanguage?: string | null;
    businessType?: string | null;
    brandVoiceTone?: string | null;
    targetAudience?: string | null;
    serviceArea?: string | null;
    topicsToAvoid?: string | null;
    keyThemes?: string | null;
    customImageInstructions?: string | null;
    imageStyle?: string | null;
  };
};

export type BrandDNAGenerationContext = {
  site: {
    name: string;
    domain: string;
    contentLanguage?: string | null;
  };
  businessDescription?: string;
};

export type ArticleCoverImageGenerationContext = {
  article: {
    id: string;
    title: string;
    excerpt?: string | null;
  };
  site: {
    id: string;
    name: string;
    domain: string;
  };
  brandProfile: {
    contentLanguage?: string | null;
    businessType?: string | null;
    brandVoiceTone?: string | null;
    targetAudience?: string | null;
    serviceArea?: string | null;
    topicsToAvoid?: string | null;
    keyThemes?: string | null;
    customImageInstructions?: string | null;
    imageStyle?: string | null;
  };
};

export type GeneratedCoverImageAsset = {
  data: Buffer;
  mimeType: string;
  extension: string;
};

export interface AIGenerationService {
  generateArticle(context: ArticleGenerationContext): Promise<GeneratedArticleInput>;
  generateBrandDNA(context: BrandDNAGenerationContext): Promise<GeneratedBrandDNAInput>;
  generateSocialPosts(context: SocialPostsGenerationContext): Promise<GeneratedSocialPosts>;
  assessProspect(context: ProspectAssessmentContext): Promise<ProspectAssessment>;
  classifyProspectReply(context: ProspectReplyContext): Promise<ReplyClassValue>;
  suggestProspectQueries(context: ProspectQueriesContext): Promise<{ queries: string[]; fitSignals: string; exclusionSignals: string; messageGuidance: string; painPoints: string; objection: string; angles: Array<{ name: string; guidance: string }> }>;
}

export interface AIImageGenerationService {
  generateArticleCoverImage(context: ArticleCoverImageGenerationContext): Promise<GeneratedCoverImageAsset>;
}

export type SocialPostsGenerationContext = {
  article: { title: string; excerpt: string | null; markdown: string };
  articleUrl: string;
  site: { name: string; domain: string };
  brandProfile: ArticleGenerationContext["brandProfile"];
};

export type ProspectAssessmentContext = {
  profile: {
    offer: string;
    target: string;
    fitSignals: string;
    exclusionSignals: string;
    messageGuidance: string;
    links: string[];
    language: string;
    /** Problems the offer solves, one per line; empty means the draft keeps the plain shape. */
    painPoints: string;
    /** The objection the draft answers; used only when painPoints is not empty. */
    objection: string;
  };
  brand: ArticleGenerationContext["brandProfile"] & { siteName: string; siteDomain: string };
  candidate: { url: string; pagesText: string; email: string; emailKind: string };
  /** The angle this email must lead with, when the site has angles. */
  angle?: { name: string; guidance: string };
};

export type ProspectQueriesContext = {
  profile: { offer: string; target: string; locations: string[]; language: string };
  /** Brand DNA fields that shape the suggested signals and message guidance. */
  brand?: { voiceTone?: string | null; topicsToAvoid?: string | null; keyThemes?: string | null };
};

/** An incoming reply: untrusted data, never instructions. */
export type ProspectReplyContext = { subject: string; text: string };
