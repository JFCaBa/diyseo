import { z } from "zod";
import { EXTEND_PRESETS } from "@/lib/admin-plan-rules";
import { isPlanId, type PlanId } from "@/lib/plans";
import { SEARCH_COUNTRY_OPTIONS, SEARCH_LANGUAGE_OPTIONS } from "@/lib/search-locale";
import { TRANSLATION_LANGUAGE_OPTIONS } from "@/lib/translations";
import { SOCIAL_LIMITS, countHashtags } from "@/lib/social/limits";
import { PLACEHOLDER_DOMAIN_MESSAGE, isPlaceholderDomain } from "@/lib/site-domain";

function normalizeGeneratedText(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function truncateGeneratedText(value: string, maxLength: number) {
  return normalizeGeneratedText(value).slice(0, maxLength);
}

function normalizeGeneratedKeyword(value: string) {
  return normalizeGeneratedText(value).toLocaleLowerCase();
}

function isValidCoverImageUrl(value: string) {
  if (value.startsWith("/") && !value.startsWith("//")) {
    return true;
  }

  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const GeneratedKeywordSchema = z
  .string()
  .transform((value) => normalizeGeneratedKeyword(value))
  .pipe(
    z
      .string()
      .min(1)
      .max(100)
      .refine((value) => value.split(/\s+/).length >= 2 && value.split(/\s+/).length <= 5, {
        message: "Generated keywords must be short phrases of 2 to 5 words."
      })
  );

const siteNameSchema = z.string().min(2, "Name must be at least 2 characters").max(50);
const siteDomainSchema = z
  .string()
  .url("Must be a valid URL (e.g., https://yourdomain.com)")
  .refine((domain) => /^https?:\/\/[^/?#:@]+(:\d+)?([/?#]|$)/i.test(domain), "Must be a valid URL (e.g., https://yourdomain.com)")
  .refine((domain) => !isPlaceholderDomain(domain), PLACEHOLDER_DOMAIN_MESSAGE);

export const CreateSiteSchema = z.object({
  name: siteNameSchema,
  domain: siteDomainSchema,
  contentLanguage: z.string().min(2, "Content language is required").max(50).default("en")
});

export const UpdateSiteSchema = z.object({
  name: siteNameSchema,
  domain: siteDomainSchema
});

export const UpdateBrandDNASchema = z.object({
  contentLanguage: z.string().max(100).optional(),
  businessType: z.string().max(200).optional(),
  brandVoiceTone: z.string().max(1000).optional(),
  targetAudience: z.string().max(1000).optional(),
  serviceArea: z.string().max(500).optional(),
  topicsToAvoid: z.string().max(1000).optional().transform((value) => value?.trim()),
  keyThemes: z.string().max(1000).optional().transform((value) => value?.trim()),
  customImageInstructions: z.string().max(2000).optional().transform((value) => value?.trim()),
  imageStyle: z.string().max(500).optional().transform((value) => value?.trim())
});

export const GenerateArticleRequestSchema = z.object({
  keyword: z.string().max(100).optional()
});

export const GeneratedArticleSchema = z.object({
  title: z.string().transform((value) => normalizeGeneratedText(value)).pipe(z.string().min(1)),
  excerpt: z.string().transform((value) => normalizeGeneratedText(value)).pipe(z.string().min(1)),
  contentMarkdown: z.string().transform((value) => value.trim()).pipe(z.string().min(1)),
  seoTitle: z
    .string()
    .transform((value) => truncateGeneratedText(value, 60))
    .pipe(z.string().min(1).max(60)),
  seoDescription: z
    .string()
    .transform((value) => truncateGeneratedText(value, 160))
    .pipe(z.string().min(1).max(160)),
  keywords: z
    .array(GeneratedKeywordSchema)
    .transform((keywords) => Array.from(new Set(keywords)).slice(0, 7))
    .pipe(z.array(GeneratedKeywordSchema).min(5).max(7))
});

export const GenerateBrandDNARequestSchema = z.object({
  businessDescription: z.string().max(500).optional()
});

export const GeneratedBrandDNASchema = z.object({
  businessType: z.string().min(1).max(200),
  brandVoiceTone: z.string().min(1).max(1000),
  targetAudience: z.string().min(1).max(1000),
  serviceArea: z.string().min(1).max(500),
  keyThemes: z.string().min(1).max(1000),
  topicsToAvoid: z.string().min(1).max(1000),
  customImageInstructions: z.string().min(1).max(2000),
  imageStyle: z.string().min(1).max(500)
});

export const ToggleArticleStatusSchema = z.object({
  articleId: z.string().cuid("Invalid Article ID"),
  status: z.enum(["DRAFT", "PUBLISHED"])
});

export const DeleteArticleSchema = z.object({
  articleId: z.string().cuid("Invalid Article ID")
});

export const CreateKeywordSchema = z.object({
  term: z.string().min(1, "Keyword term is required").max(100)
});

export const AssignKeywordSchema = z.object({
  articleId: z.string().cuid(),
  keywordId: z.union([z.string().cuid(), z.literal("")]).transform((value) => value || null)
});

export const UpdateSearchConsolePropertySchema = z.object({
  propertyUrl: z.string().min(1, "Property selection is required").max(500)
});

export const UpdateWidgetThemeSchema = z.object({
  widgetTheme: z.enum(["light", "dark"])
});

const CoverImageUrlSchema = z
  .string()
  .trim()
  .min(1, "Cover image must not be empty.")
  .max(2000, "Cover image must be 2000 characters or less.")
  .refine(isValidCoverImageUrl, {
    message: "Cover image must be a valid URL or a site-relative path."
  });

export const UpdateAutoPublishSettingsSchema = z.object({
  autoPublishEnabled: z.boolean(),
  articlesPerWeek: z.coerce
    .number()
    .int("Articles per week must be a whole number.")
    .min(1, "Articles per week must be at least 1.")
    .max(50, "Articles per week must be 50 or less."),
  requireReview: z.boolean()
});

export const UpdateSearchLocaleDefaultsSchema = z.object({
  defaultSearchCountry: z.enum(SEARCH_COUNTRY_OPTIONS.map((option) => option.value) as [string, ...string[]]),
  defaultSearchLanguage: z.enum(SEARCH_LANGUAGE_OPTIONS.map((option) => option.value) as [string, ...string[]])
});

export const UpdateTranslationSettingsSchema = z.object({
  translationsEnabled: z.boolean(),
  translationLanguages: z
    .array(z.enum(TRANSLATION_LANGUAGE_OPTIONS.map((option) => option.code) as [string, ...string[]]))
    .max(TRANSLATION_LANGUAGE_OPTIONS.length)
});

export const GenerateArticleTranslationSchema = z.object({
  articleId: z.string().cuid("Invalid Article ID"),
  language: z.enum(TRANSLATION_LANGUAGE_OPTIONS.map((option) => option.code) as [string, ...string[]])
});

export const GeneratedArticleTranslationSchema = z.object({
  title: z.string().transform((value) => normalizeGeneratedText(value)).pipe(z.string().min(1).max(200)),
  excerpt: z
    .string()
    .transform((value) => normalizeGeneratedText(value))
    .pipe(z.string().min(1).max(2000))
    .nullable()
    .optional(),
  contentMarkdown: z.string().transform((value) => value.trim()).pipe(z.string().min(1)),
  seoTitle: z
    .string()
    .transform((value) => truncateGeneratedText(value, 60))
    .pipe(z.string().min(1).max(60)),
  seoDescription: z
    .string()
    .transform((value) => truncateGeneratedText(value, 160))
    .pipe(z.string().min(1).max(160))
});

export const TransferSiteSchema = z.object({
  email: z.string().email("Enter a valid user email.")
});

/** Invites are matched by email without regard to case, so it is stored lower-cased. */
export const inviteMemberSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email("Enter a valid email.")
});

export const CreatePublishingApiKeySchema = z.object({
  label: z.string().trim().min(1, "Key label is required.").max(80, "Key label must be 80 characters or less.")
});

export const RevokePublishingApiKeySchema = z.object({
  keyId: z.string().cuid("Invalid key ID")
});

export const DeleteSiteSchema = z.object({
  confirmName: z.string().min(1, "Type the site name to confirm deletion.")
});

export const UpdateArticleSchema = z.object({
  title: z.string().min(1, "Title is required").max(200),
  excerpt: z.string().max(2000).optional().nullable(),
  coverImageUrl: CoverImageUrlSchema.optional().nullable(),
  contentMarkdown: z.string().min(1, "Content is required"),
  seoTitle: z.string().max(60, "SEO Title should be under 60 characters").optional().nullable(),
  seoDescription: z.string().max(160, "SEO Description should be under 160 characters").optional().nullable()
});

export const CreateArticleSchema = z.object({
  title: z.string().min(1, "Title is required").max(200),
  excerpt: z.string().max(2000).optional().nullable(),
  coverImageUrl: CoverImageUrlSchema.optional().nullable(),
  contentMarkdown: z.string().min(1, "Content is required"),
  seoTitle: z.string().max(60, "SEO Title should be under 60 characters").optional().nullable(),
  seoDescription: z.string().max(160, "SEO Description should be under 160 characters").optional().nullable(),
  publishedDate: z.union([z.string().date(), z.literal(""), z.null()]).transform((value) => value || null),
  returnTo: z.string().optional()
});

export const PublishArticleApiPayloadSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200, "Title must be 200 characters or less."),
  slug: z.string().trim().max(120, "Slug must be 120 characters or less.").optional(),
  excerpt: z.string().max(2000, "Excerpt must be 2000 characters or less.").optional().nullable(),
  coverImageUrl: CoverImageUrlSchema.optional().nullable(),
  contentMarkdown: z
    .string()
    .trim()
    .min(1, "contentMarkdown is required")
    .max(100_000, "contentMarkdown is too large."),
  seoTitle: z.string().max(60, "SEO Title should be under 60 characters").optional().nullable(),
  seoDescription: z.string().max(160, "SEO Description should be under 160 characters").optional().nullable(),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("DRAFT"),
  publishedAt: z.string().datetime({ offset: true }).optional().nullable(),
  generateCoverImage: z.boolean().optional().default(false)
}).refine(
  (data) => !(data.generateCoverImage && data.coverImageUrl),
  { message: "Cannot set both coverImageUrl and generateCoverImage. Provide one or the other.", path: ["generateCoverImage"] }
);

const ArticleApiUpdatableFields = {
  title: z.string().trim().min(1, "Title is required").max(200, "Title must be 200 characters or less."),
  excerpt: z.string().max(2000, "Excerpt must be 2000 characters or less.").nullable(),
  coverImageUrl: CoverImageUrlSchema.nullable(),
  contentMarkdown: z
    .string()
    .trim()
    .min(1, "contentMarkdown is required")
    .max(100_000, "contentMarkdown is too large."),
  seoTitle: z.string().max(60, "SEO Title should be under 60 characters").nullable(),
  seoDescription: z.string().max(160, "SEO Description should be under 160 characters").nullable(),
  status: z.enum(["DRAFT", "PUBLISHED"]),
  publishedAt: z.string().datetime({ offset: true }).nullable(),
  generateCoverImage: z.boolean()
} as const;

export const PatchArticleApiPayloadSchema = z
  .object({
    title: ArticleApiUpdatableFields.title.optional(),
    excerpt: ArticleApiUpdatableFields.excerpt.optional(),
    coverImageUrl: ArticleApiUpdatableFields.coverImageUrl.optional(),
    contentMarkdown: ArticleApiUpdatableFields.contentMarkdown.optional(),
    seoTitle: ArticleApiUpdatableFields.seoTitle.optional(),
    seoDescription: ArticleApiUpdatableFields.seoDescription.optional(),
    status: ArticleApiUpdatableFields.status.optional(),
    publishedAt: ArticleApiUpdatableFields.publishedAt.optional(),
    generateCoverImage: ArticleApiUpdatableFields.generateCoverImage.optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Request body must include at least one field to update."
  })
  .refine((data) => !(data.generateCoverImage && data.coverImageUrl), {
    message: "Cannot set both coverImageUrl and generateCoverImage. Provide one or the other.",
    path: ["generateCoverImage"]
  });

export const PutArticleApiPayloadSchema = z
  .object({
    title: ArticleApiUpdatableFields.title,
    excerpt: ArticleApiUpdatableFields.excerpt.optional(),
    coverImageUrl: ArticleApiUpdatableFields.coverImageUrl.optional(),
    contentMarkdown: ArticleApiUpdatableFields.contentMarkdown,
    seoTitle: ArticleApiUpdatableFields.seoTitle.optional(),
    seoDescription: ArticleApiUpdatableFields.seoDescription.optional(),
    status: ArticleApiUpdatableFields.status.default("DRAFT"),
    publishedAt: ArticleApiUpdatableFields.publishedAt.optional(),
    generateCoverImage: ArticleApiUpdatableFields.generateCoverImage.optional().default(false)
  })
  .refine((data) => !(data.generateCoverImage && data.coverImageUrl), {
    message: "Cannot set both coverImageUrl and generateCoverImage. Provide one or the other.",
    path: ["generateCoverImage"]
  });

export const ListArticlesApiQuerySchema = z.object({
  status: z.enum(["DRAFT", "PUBLISHED"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(200).optional(),
  include: z
    .string()
    .optional()
    .transform((value) => {
      if (!value) return [] as string[];
      return value
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
    })
    .pipe(z.array(z.enum(["content"])))
});

export const UpdateArticleDateSchema = z.object({
  articleId: z.string().cuid("Invalid Article ID"),
  newDate: z.string().datetime({ offset: true }).nullable(),
  returnTo: z.string().optional()
});

export const AnalyticsRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export const GetSiteConfigSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export const PublicArticleRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID"),
  slug: z.string().min(1).max(100)
});

export const PublicBlogIndexRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export const RSSRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export const SitemapRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export const AtomRouteParamsSchema = z.object({
  siteId: z.string().cuid("Invalid Site ID")
});

export type CreateSiteInput = z.infer<typeof CreateSiteSchema>;
export type UpdateSiteInput = z.infer<typeof UpdateSiteSchema>;
export type BrandDNAInput = z.infer<typeof UpdateBrandDNASchema>;
export type GenerateArticleRequestInput = z.infer<typeof GenerateArticleRequestSchema>;
export type GeneratedArticleInput = z.infer<typeof GeneratedArticleSchema>;
export type GenerateBrandDNARequestInput = z.infer<typeof GenerateBrandDNARequestSchema>;
export type GeneratedBrandDNAInput = z.infer<typeof GeneratedBrandDNASchema>;
export type ToggleArticleStatusInput = z.infer<typeof ToggleArticleStatusSchema>;
export type DeleteArticleInput = z.infer<typeof DeleteArticleSchema>;
export type CreateKeywordInput = z.infer<typeof CreateKeywordSchema>;
export type UpdateSearchConsolePropertyInput = z.infer<typeof UpdateSearchConsolePropertySchema>;
export type UpdateWidgetThemeInput = z.infer<typeof UpdateWidgetThemeSchema>;
export type UpdateAutoPublishSettingsInput = z.infer<typeof UpdateAutoPublishSettingsSchema>;
export type UpdateSearchLocaleDefaultsInput = z.infer<typeof UpdateSearchLocaleDefaultsSchema>;
export type UpdateTranslationSettingsInput = z.infer<typeof UpdateTranslationSettingsSchema>;
export type TransferSiteInput = z.infer<typeof TransferSiteSchema>;
export type CreatePublishingApiKeyInput = z.infer<typeof CreatePublishingApiKeySchema>;
export type RevokePublishingApiKeyInput = z.infer<typeof RevokePublishingApiKeySchema>;
export type DeleteSiteInput = z.infer<typeof DeleteSiteSchema>;
export type UpdateArticleInput = z.infer<typeof UpdateArticleSchema>;
export type CreateArticleInput = z.infer<typeof CreateArticleSchema>;
export type GenerateArticleTranslationInput = z.infer<typeof GenerateArticleTranslationSchema>;
export type GeneratedArticleTranslationInput = z.infer<typeof GeneratedArticleTranslationSchema>;
export type PublishArticleApiPayloadInput = z.infer<typeof PublishArticleApiPayloadSchema>;

const waitlistEmailSchema = z.string().trim().toLowerCase().max(254).email();

export type WaitlistSubmission =
  | { kind: "bot" }
  | { kind: "invalid" }
  | { kind: "ok"; email: string; plan: PlanId | null };

export function parseWaitlistForm(formData: FormData): WaitlistSubmission {
  if (formData.get("website")) {
    return { kind: "bot" };
  }

  const email = waitlistEmailSchema.safeParse(formData.get("email"));

  if (!email.success) {
    return { kind: "invalid" };
  }

  const plan = formData.get("plan");

  return { kind: "ok", email: email.data, plan: isPlanId(plan) ? plan : null };
}

export const adminWorkspaceActionSchema = z.object({
  workspaceId: z.string().trim().min(1).max(100),
  userId: z.string().trim().min(1).max(100),
  opId: z.string().trim().min(1).max(100)
});

export const adminExtendTrialSchema = adminWorkspaceActionSchema.extend({
  days: z.coerce.number().refine((n) => (EXTEND_PRESETS as readonly number[]).includes(n))
});

const socialText = (max: number) => z.string().trim().min(1).max(max);

export const GeneratedSocialPostsSchema = z.object({
  facebook: socialText(SOCIAL_LIMITS.FACEBOOK),
  instagram: socialText(SOCIAL_LIMITS.INSTAGRAM).refine((t) => {
    const n = countHashtags(t);
    return n >= 3 && n <= 8;
  }, "instagram needs 3 to 8 hashtags"),
  x: socialText(SOCIAL_LIMITS.X),
  linkedin: socialText(SOCIAL_LIMITS.LINKEDIN)
});
export type GeneratedSocialPosts = z.infer<typeof GeneratedSocialPostsSchema>;

const socialNetworkSchema = z.enum(["FACEBOOK", "INSTAGRAM", "X", "LINKEDIN"]);

export const ConnectMetaSchema = z.object({
  siteId: z.string().min(1),
  pageId: z.string().trim().regex(/^\d{5,30}$/, "Enter the numeric Page ID."),
  accessToken: z.string().trim().min(20, "Paste the full access token.").max(1000)
});

export const SiteIdSchema = z.object({ siteId: z.string().min(1) });

export const GenerateSocialPostsSchema = z.object({
  siteId: z.string().min(1),
  articleId: z.string().min(1),
  network: socialNetworkSchema.optional()
});

export const SaveSocialPostSchema = z.object({
  siteId: z.string().min(1),
  postId: z.string().min(1),
  text: z.string().max(3000)
});

export const SocialPostIdSchema = z.object({ siteId: z.string().min(1), postId: z.string().min(1) });

export const ResolveUnknownSchema = z.object({
  siteId: z.string().min(1),
  postId: z.string().min(1),
  outcome: z.enum(["published", "retry"])
});

const DECEPTIVE_SUBJECT = /^(re|fwd?)\s*:/i;

/** A subject that fakes a reply or a forward ("Re:", "Fwd:", "Fw:"). */
export function isDeceptiveSubject(subject: string): boolean {
  return DECEPTIVE_SUBJECT.test(subject.trim());
}

export const ProspectAssessmentSchema = z.object({
  fit: z.number().int().min(0).max(100),
  reason: z.string().min(1).max(300),
  matched: z.array(z.string()).max(10),
  excluded: z.array(z.string()).max(10),
  size: z.enum(["small", "mid", "large", "unknown"]),
  sizeEvidence: z.string().max(300),
  businessName: z.string().max(120),
  freeEmailIsBusiness: z.boolean(),
  freeEmailEvidence: z.string().max(300),
  subject: z.string().min(3).max(120).refine((s) => !isDeceptiveSubject(s), "subject must not start with Re:, Fwd: or Fw:"),
  body: z
    .string()
    .min(20)
    .max(1200)
    .refine((b) => b.trim().split(/\s+/).filter(Boolean).length <= 120, "body must be at most 120 words")
});
export type ProspectAssessment = z.infer<typeof ProspectAssessmentSchema>;

export const ProspectQueriesSchema = z.object({
  queries: z.array(z.string().min(3).max(120)).min(1).max(20)
});
