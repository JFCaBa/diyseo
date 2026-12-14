import { z } from "zod";
import { EXTEND_PRESETS } from "@/lib/admin-plan-rules";
import { isPlanId, type PlanId } from "@/lib/plans";
import { SEARCH_COUNTRY_OPTIONS, SEARCH_LANGUAGE_OPTIONS } from "@/lib/search-locale";
import { TRANSLATION_LANGUAGE_OPTIONS } from "@/lib/translations";
import { SOCIAL_LIMITS, countHashtags } from "@/lib/social/limits";
import { PLACEHOLDER_DOMAIN_MESSAGE, isPlaceholderDomain } from "@/lib/site-domain";
import { isVerifiableHost } from "@/lib/install-methods/site-host";
import { registrableDomain } from "@/lib/prospects/domain";
import { DRAFT_MAX_CHARS, DRAFT_MAX_WORDS, DRAFT_TARGET_WORDS, MAX_DAILY_LIMIT } from "@/lib/prospects/rules";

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

const PAIN_POINTS_LINES = "Add up to 4 problems, one per line.";
const PAIN_POINTS_LENGTH = "The problems can have at most 600 characters.";
const OBJECTION_LENGTH = "The objection can have at most 300 characters.";
const PAIN_POINTS_MAX_LINES = 4;
const PAIN_POINTS_MAX_CHARS = 600;
const OBJECTION_MAX_CHARS = 300;

/** Blank lines dropped, the rest rejoined with "\n", plus whether the profile limits (4 lines, 600 characters) hold. */
function normalizePainPoints(raw: string) {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const text = lines.join("\n");
  return { text, tooManyLines: lines.length > PAIN_POINTS_MAX_LINES, tooLong: text.length > PAIN_POINTS_MAX_CHARS };
}

/** Up to 4 non-empty lines and 600 characters, stored as one string with one problem per line. */
const painPointsField = z
  .string()
  .default("")
  .transform((raw, ctx) => {
    const { text, tooManyLines, tooLong } = normalizePainPoints(raw);
    if (tooManyLines) ctx.addIssue({ code: "custom", message: PAIN_POINTS_LINES });
    if (tooLong) ctx.addIssue({ code: "custom", message: PAIN_POINTS_LENGTH });
    return text;
  });

/** Cuts an AI text field to `max` characters instead of rejecting the whole assessment over a cosmetic field. */
const clipped = (max: number) => z.string().transform((s) => s.slice(0, max));
const clippedList = z.array(z.string()).transform((list) => list.slice(0, 10));

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export const ProspectAssessmentSchema = z.object({
  fit: z.number().int().min(0).max(100),
  reason: z.string().min(1).transform((s) => s.slice(0, 300)),
  matched: clippedList,
  excluded: clippedList,
  size: z.enum(["small", "mid", "large", "unknown"]),
  sizeEvidence: clipped(300),
  businessName: clipped(120),
  freeEmailIsBusiness: z.boolean(),
  freeEmailEvidence: clipped(300),
  subject: z.string().min(3).max(120).refine((s) => !isDeceptiveSubject(s), "subject must not start with Re:, Fwd: or Fw:"),
  // The message carries the real count, so the one retry knows how much to cut.
  body: z
    .string()
    .min(20)
    .max(DRAFT_MAX_CHARS)
    .superRefine((b, ctx) => {
      const words = wordCount(b);
      if (words > DRAFT_MAX_WORDS) {
        ctx.addIssue({
          code: "custom",
          message: `body has ${words} words but must be at most ${DRAFT_MAX_WORDS} words. Rewrite it in about ${DRAFT_TARGET_WORDS} words`
        });
      }
    })
});
export type ProspectAssessment = z.infer<typeof ProspectAssessmentSchema>;

export const ProspectReplyClassSchema = z.object({ replyClass: z.enum(["INTERESTED", "INFO_REQUEST", "NOT_INTERESTED", "STOP", "OTHER"]) });
export type ReplyClassValue = z.infer<typeof ProspectReplyClassSchema>["replyClass"];

export const ProspectQueriesSchema = z.object({
  queries: z.array(z.string().min(3).max(120)).min(1).max(20),
  // Profile suggestions beyond the queries: optional, so a model that leaves one out still gives the queries.
  fitSignals: z.string().trim().max(1000).catch("").default(""),
  exclusionSignals: z.string().trim().max(1000).catch("").default(""),
  messageGuidance: z.string().trim().max(1000).catch("").default(""),
  // The profile's limits, so a suggestion can always be saved; a field that breaks one becomes "".
  painPoints: z
    .string()
    .transform((raw, ctx) => {
      const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, PAIN_POINTS_MAX_LINES);
      const text = lines.join("\n");
      if (text.length > PAIN_POINTS_MAX_CHARS) ctx.addIssue({ code: "custom", message: PAIN_POINTS_LENGTH });
      return text;
    })
    .catch("")
    .default(""),
  objection: z.string().trim().max(OBJECTION_MAX_CHARS).catch("").default(""),
  angles: z
    .array(z.object({ name: z.string().trim().min(1).max(60), guidance: z.string().trim().min(1).max(600) }))
    .max(3)
    .catch([])
    .default([])
});
export type ProspectProfileSuggestionAI = z.infer<typeof ProspectQueriesSchema>;

// Prospecting forms. Lists are textareas, one entry per line; checkboxes are "on" when ticked and absent otherwise.

const PROSPECT_LANGUAGES = ["en", "es", "pt", "fr"] as const;
const PROSPECT_TEXT_MAX = 2000;

function splitLines(value: string): string[] {
  return [...new Set(value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
}

function lineList(maxItems: number, item: z.ZodString | z.ZodEffects<z.ZodString>, message: string) {
  return z.string().default("").transform(splitLines).pipe(z.array(item).max(maxItems, message));
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

const checkbox = z
  .string()
  .optional()
  .transform((value) => value === "on");

const prospectText = z.string().trim().max(PROSPECT_TEXT_MAX, "Each text can have at most 2000 characters.").default("");

const prospectLanguage = z
  .string()
  .refine((value): value is (typeof PROSPECT_LANGUAGES)[number] => (PROSPECT_LANGUAGES as readonly string[]).includes(value), "Choose English, Spanish, Portuguese or French.");

const LOCATIONS_LIMIT = "Add up to 20 locations, one per line, each up to 120 characters.";

const ANGLES_INVALID = "Each angle needs a name (up to 60 characters) and a guidance (up to 600 characters).";
const ANGLES_TOO_MANY = "You can have at most 3 angles.";
const angleShape = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(60),
  guidance: z.string().trim().min(1).max(600)
});

/** The form sends the angles as a JSON string; an empty array when there are none. */
const anglesField = z
  .string()
  .default("[]")
  .transform((raw, ctx) => {
    let json: unknown;
    try {
      json = JSON.parse(raw || "[]");
    } catch {
      ctx.addIssue({ code: "custom", message: ANGLES_INVALID });
      return z.NEVER;
    }
    if (Array.isArray(json) && json.length > 3) {
      ctx.addIssue({ code: "custom", message: ANGLES_TOO_MANY });
      return z.NEVER;
    }
    const parsed = z.array(angleShape).safeParse(json);
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: ANGLES_INVALID });
      return z.NEVER;
    }
    return parsed.data;
  });

export const ProspectProfileSchema = z.object({
  siteId: z.string().min(1),
  offer: z.string().trim().min(1, "Describe what you offer.").max(PROSPECT_TEXT_MAX, "Each text can have at most 2000 characters."),
  target: z.string().trim().min(1, "Describe who you want to reach.").max(PROSPECT_TEXT_MAX, "Each text can have at most 2000 characters."),
  fitSignals: prospectText,
  exclusionSignals: prospectText,
  messageGuidance: prospectText,
  painPoints: painPointsField,
  objection: z.string().trim().max(OBJECTION_MAX_CHARS, OBJECTION_LENGTH).default(""),
  angles: anglesField,
  locations: lineList(20, z.string().max(120, LOCATIONS_LIMIT), LOCATIONS_LIMIT),
  links: lineList(
    5,
    z.string().max(500, "Add up to 5 links, one per line.").refine(isHttpsUrl, "Each link must be a full address starting with https://."),
    "Add up to 5 links, one per line."
  ),
  queries: lineList(
    20,
    z.string().max(120, "Add up to 20 search queries, one per line, each up to 120 characters."),
    "Add up to 20 search queries, one per line, each up to 120 characters."
  ),
  excludedDomains: lineList(
    100,
    z.string().max(253, "Each excluded domain must be a domain such as example.com.").refine((value) => registrableDomain(value) !== null, "Each excluded domain must be a domain such as example.com."),
    "Add up to 100 excluded domains, one per line."
  ),
  dailyLimit: z.coerce
    .number()
    .int("The daily limit must be a whole number from 1 to 30.")
    .min(1, "The daily limit must be a whole number from 1 to 30.")
    .max(MAX_DAILY_LIMIT, "The daily limit must be a whole number from 1 to 30."),
  language: prospectLanguage,
  country: z.string().trim().toLowerCase().regex(/^[a-z]{2}$/, "Choose a country (two-letter code)."),
  signature: z.string().trim().min(10, "The signature must be between 10 and 600 characters.").max(600, "The signature must be between 10 and 600 characters."),
  enabled: checkbox,
  acknowledge: checkbox
});

/** Optional current form values; anything missing is prefilled from the saved profile or the Brand DNA. */
export const SuggestProspectProfileSchema = z.object({
  siteId: z.string().min(1),
  offer: prospectText,
  target: prospectText,
  locations: lineList(20, z.string().max(120, LOCATIONS_LIMIT), LOCATIONS_LIMIT),
  language: z.string().default("")
});

const MAIL_FROM_INVALID = "Enter a valid sender email address.";
const MAIL_REPLY_TO_INVALID = "Enter a valid reply-to email address, or leave it empty.";
const IMAP_HOST_INVALID = "The mailbox server address is not valid.";

export const MailConnectionSchema = z.object({
  siteId: z.string().min(1),
  host: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, "Enter the mail server address.")
    .max(253, "The mail server address is not valid.")
    .refine(isVerifiableHost, "The mail server address is not valid."),
  port: z.coerce.number().refine((port) => port === 465 || port === 587, "The port must be 465 or 587."),
  username: z.string().trim().min(1, "Enter the mail username, up to 254 characters.").max(254, "Enter the mail username, up to 254 characters."),
  // Empty on update keeps the stored password. Never trimmed: spaces can be part of it.
  password: z.string().max(500, "The mail password is too long.").default(""),
  fromName: z.string().trim().min(1, "Enter the sender name, up to 100 characters.").max(100, "Enter the sender name, up to 100 characters."),
  fromAddress: z.string().trim().max(254, MAIL_FROM_INVALID).email(MAIL_FROM_INVALID),
  replyTo: z
    .string()
    .trim()
    .max(254, MAIL_REPLY_TO_INVALID)
    .default("")
    .refine((value) => value === "" || z.string().email().safeParse(value).success, MAIL_REPLY_TO_INVALID)
    .transform((value) => value || null),
  // Reading replies (IMAP, port 993 only, so no port field). Empty host or username inherits the SMTP one.
  imapEnabled: checkbox,
  imapHost: z
    .string()
    .trim()
    .toLowerCase()
    .max(253, IMAP_HOST_INVALID)
    .default("")
    .refine((value) => value === "" || isVerifiableHost(value), IMAP_HOST_INVALID)
    .transform((value) => value || null),
  imapUsername: z
    .string()
    .trim()
    .max(254, "Enter a mailbox username of up to 254 characters.")
    .default("")
    .transform((value) => value || null),
  // Empty keeps the stored IMAP password (or the SMTP one if none is stored). Never trimmed.
  imapPassword: z.string().max(500, "The mailbox password is too long.").default(""),
  // Ticked: drop the own IMAP password and use the SMTP one again (imapPassword is then ignored).
  imapUseSmtpPassword: checkbox
});

export const ProspectIdSchema = z.object({ siteId: z.string().min(1), prospectId: z.string().min(1) });

export const ProspectRewriteSchema = ProspectIdSchema.extend({ angleId: z.string().min(1).optional() });

export const ProspectDraftSchema = z.object({
  siteId: z.string().min(1),
  prospectId: z.string().min(1),
  subject: z
    .string()
    .trim()
    .min(1, "Write a subject of up to 120 characters.")
    .max(120, "Write a subject of up to 120 characters.")
    .refine((subject) => !isDeceptiveSubject(subject), "The subject cannot start with Re:, Fwd: or Fw:.")
    // A line break in a subject would let the text add mail headers.
    .refine((subject) => !/[\r\n]/.test(subject), "The subject must fit on one line."),
  body: z
    .string()
    .trim()
    .min(1, "Write a message of up to 1600 characters.")
    .max(DRAFT_MAX_CHARS, "Write a message of up to 1600 characters.")
    .refine((body) => body.split(/\s+/).filter(Boolean).length <= DRAFT_MAX_WORDS, "The message can have at most 170 words.")
});

export const MarkProspectRepliedSchema = z.object({
  siteId: z.string().min(1),
  prospectId: z.string().min(1),
  replied: z
    .string()
    .refine((value) => value === "true" || value === "false", "Invalid input")
    .transform((value) => value === "true")
});

export const ResolveUnknownProspectSchema = z.object({
  siteId: z.string().min(1),
  prospectId: z.string().min(1),
  outcome: z
    .string()
    .refine((value): value is "sent" | "retry" => value === "sent" || value === "retry", "Invalid input")
});

export const SUPPRESSION_IMPORT_MAX = 1000;

export const SuppressionEntrySchema = z.object({ siteId: z.string().min(1), value: z.string().max(500, "Enter an email address or a domain.") });

export const ImportSuppressionsSchema = z.object({
  siteId: z.string().min(1),
  values: z
    .string()
    .default("")
    .transform(splitLines)
    .pipe(z.array(z.string()).max(SUPPRESSION_IMPORT_MAX, "Paste at most 1000 lines."))
});

/** One suppression line: an email (lowercased) or a domain/URL (its registrable domain); null when neither. */
export function parseSuppressionEntry(raw: string): { value: string; kind: "EMAIL" | "DOMAIN" } | null {
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 254) return null;
  if (value.includes("@")) return z.string().email().safeParse(value).success ? { value, kind: "EMAIL" } : null;
  if (/\s/.test(value)) return null;
  const domain = registrableDomain(value);
  return domain ? { value: domain, kind: "DOMAIN" } : null;
}
