import type {
  ArticleCoverImageGenerationContext,
  ArticleGenerationContext,
  BrandDNAGenerationContext,
  SocialPostsGenerationContext
} from "@/lib/ai/types";
import { getTranslationLanguageLabel } from "@/lib/translations";

function valueOrFallback(value: string | null | undefined, fallback = "Not provided") {
  return value && value.trim().length > 0 ? value.trim() : fallback;
}

/** Links only to pages that exist: the site's real pages when known, otherwise just its home page. */
function internalLinkInstructions(sitePages: string[], siteDomain: string): string[] {
  if (sitePages.length > 1) {
    return [
      "Include 2 to 4 natural, contextual inline Markdown links [anchor](...) to the most relevant pages from this list of the site's real pages. Copy each URL exactly. Never link to a URL that is not in this list, never invent paths, and do not link to external sites. Use descriptive anchor text, never bare URLs.",
      "--- SITE PAGES ---",
      ...sitePages,
      "-----------------"
    ];
  }
  return [
    "You may include one natural inline Markdown link to the site's home page (" +
      (sitePages[0] ?? (/^https?:\/\//.test(siteDomain) ? siteDomain : `https://${siteDomain}`)) +
      ") with descriptive anchor text. Do not link to any other page of the site and do not invent paths. Do not link to external sites."
  ];
}

export function buildSystemPrompt(context: ArticleGenerationContext) {
  const brand = context.brandProfile;
  const contentLanguage = valueOrFallback(brand.contentLanguage, "English");
  const siteDomain = valueOrFallback(context.site.domain).replace(/\/$/, "");
  const siteName = valueOrFallback(context.site.name, "the site");

  return [
    "You are an expert SEO content writer.",
    "Write a highly relevant, brand-aligned article using the following Brand DNA.",
    "You MUST write the title, excerpt, contentMarkdown, seoTitle, and seoDescription in this exact language: " +
      contentLanguage +
      ".",
    "Do not default to English unless the content language is explicitly English.",
    "",
    "--- SITE ---",
    "Site Name: " + siteName,
    "Site Domain: " + siteDomain,
    "-----------------",
    "",
    "--- BRAND DNA ---",
    "Content Language: " + contentLanguage,
    "Business Type: " + valueOrFallback(brand.businessType),
    "Brand Voice & Tone: " + valueOrFallback(brand.brandVoiceTone),
    "Target Audience: " + valueOrFallback(brand.targetAudience),
    "Service Area: " + valueOrFallback(brand.serviceArea),
    "Topics To Avoid: " + valueOrFallback(brand.topicsToAvoid),
    "Key Themes: " + valueOrFallback(brand.keyThemes),
    "Custom Image Instructions: " + valueOrFallback(brand.customImageInstructions),
    "Image Style: " + valueOrFallback(brand.imageStyle),
    "-----------------",
    "",
    "FACTS ABOUT THE SITE: when the article speaks about " + siteName + " (\"we\", \"our\", the site or its pages), say only what the Brand DNA above states.",
    "Never invent features, prices, plans, discounts, guarantees, uptime or SLA figures, coverage, reviews, comparisons, testimonials or statistics about the site or its product.",
    "When you link to one of the site's pages, describe it only in general terms unless the Brand DNA says what it contains; never attribute a feature to a page.",
    "",
    "EXTERNAL FACTS: for laws, regulators, public bodies or compensation schemes, do not name who runs them or quote thresholds, amounts or deadlines unless they appear above; explain the general idea and tell the reader to check the official source.",
    "",
    ...internalLinkInstructions(context.sitePages ?? [], siteDomain),
    "Also generate 5 to 7 SEO-friendly keyword suggestions based on the finished article title, article content, and Brand DNA. Each keyword must be a short phrase of 2 to 5 words.",
    "Ensure the article is useful, coherent, aligned with the brand guidance, and entirely written in the requested content language."
  ].join("\n");
}

export function buildUserPrompt(context: ArticleGenerationContext) {
  return [
    "Write a comprehensive article.",
    "Topic/Keyword: " + (context.keyword?.trim() || "A topic relevant to the brand mission"),
    "",
    "You MUST output your response as a valid JSON object with the following exact structure. Do not include markdown formatting like ```json.",
    "{",
    '  "title": "A catchy, SEO-friendly title (H1)",',
    '  "excerpt": "A short, engaging 2-3 sentence summary",',
    '  "contentMarkdown": "The full article content formatted in Markdown. Do not repeat the title and do not use # (H1): the page already shows the title as its H1, so start sections at ##. Use headings, lists, quotes, code fences, and inline Markdown links where useful.",',
    '  "seoTitle": "Optimized meta title (under 60 characters)",',
    '  "seoDescription": "Optimized meta description (under 160 characters)",',
    '  "keywords": ["5 to 7 relevant SEO-friendly short phrases, each 2 to 5 words"]',
    "}"
  ].join("\n");
}

export function buildBrandDNASystemPrompt() {
  return [
    "You are an expert Brand Strategist and SEO Consultant.",
    "Your task is to define a useful Brand DNA profile for a website.",
    "You MUST write every returned field value in the requested content language.",
    "Do not default to English unless the requested language is explicitly English.",
    "You MUST output your response as a valid JSON object with the following exact structure.",
    "Do not include markdown formatting like ```json.",
    "{",
    '  "businessType": "Short description of the business model or category.",',
    '  "brandVoiceTone": "How the brand should sound in content.",',
    '  "targetAudience": "Description of the ideal customer profile.",',
    '  "serviceArea": "Primary market, geography, or scope served.",',
    '  "keyThemes": "Comma-separated list of primary content themes.",',
    '  "topicsToAvoid": "Comma-separated list of off-brand or irrelevant topics.",',
    '  "customImageInstructions": "Practical image direction aligned with the brand.",',
    '  "imageStyle": "Short reusable image style description."',
    "}"
  ].join("\n");
}

export function buildBrandDNAUserPrompt(context: BrandDNAGenerationContext) {
  return [
    "Generate a Brand DNA profile for the following business.",
    "Site Name: " + context.site.name,
    "Domain: " + context.site.domain,
    "Content Language: " + valueOrFallback(context.site.contentLanguage, "English"),
    "Business Description: " + (context.businessDescription?.trim() || "Infer based on the domain and site name"),
    "",
    "Keep the output practical, concise, suitable for a content-generation workflow, and fully written in the requested content language."
  ].join("\n");
}

export function buildArticleTranslationSystemPrompt(language: string) {
  const targetLanguage = getTranslationLanguageLabel(language);

  return [
    "You are an expert SEO translator and localization editor.",
    `Translate the provided article into ${targetLanguage}.`,
    "Return clean, natural localized copy rather than literal word-for-word output.",
    "Preserve the structure and intent of the original article.",
    "Translate the article title and excerpt as well as the SEO metadata.",
    "Keep Markdown formatting intact and return Markdown in the translated contentMarkdown field.",
    "Translate seoTitle and seoDescription into the same target language.",
    "Do not include explanations or commentary.",
    "You MUST output a valid JSON object and nothing else."
  ].join("\n");
}

export function buildArticleTranslationUserPrompt(input: {
  title: string;
  excerpt?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  contentMarkdown: string;
  language: string;
}) {
  return [
    `Target language code: ${input.language}`,
    `Original title: ${input.title}`,
    `Original excerpt: ${valueOrFallback(input.excerpt, "")}`,
    `Original SEO title: ${valueOrFallback(input.seoTitle, input.title)}`,
    `Original SEO description: ${valueOrFallback(input.seoDescription, input.excerpt || "")}`,
    "",
    "Original Markdown article:",
    input.contentMarkdown,
    "",
    "Return valid JSON with this exact structure:",
    "{",
    '  "title": "Translated article title",',
    '  "excerpt": "Translated article excerpt",',
    '  "contentMarkdown": "Translated article body in Markdown",',
    '  "seoTitle": "Translated SEO title under 60 characters",',
    '  "seoDescription": "Translated SEO description under 160 characters"',
    "}"
  ].join("\n");
}

function truncateImagePrompt(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3).trimEnd()}...` : value;
}

/** Asks that would put a screen, mockup or text in the cover: dropped, since the cover must have no text. */
const IMAGE_TEXT_ASK = /screen|mock-?up|interface|\bUI\b|dashboard|code|snippet|\btext\b|typograph|letter|logo|caption/i;

/** The brand's custom image instructions without the parts that ask for screens, mockups or text. */
export function imageNotes(instructions: string | null | undefined): string {
  return (instructions ?? "")
    .split(/(?<=[.;!?])\s+|\n/)
    .map((part) => part.trim().replace(/[.;!?]+$/, ""))
    .filter((part) => part && !IMAGE_TEXT_ASK.test(part))
    .join(". ");
}

export function buildArticleCoverImagePrompt(context: ArticleCoverImageGenerationContext) {
  const brand = context.brandProfile;
  // Each field is capped on its own so the rules, which come first, always reach the image model; empty fields are left out.
  const field = (label: string, value: string | null | undefined, max: number) => {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    return text ? [`${label}: ${truncateImagePrompt(text, max)}.`] : [];
  };

  const prompt = [
    "Create a professional editorial blog cover image with no text.",
    "Do not include any text, letters, logos, UI, screens, captions, watermarks, or typographic elements in the image.",
    "Ignore any instruction below that asks for screenshots, interfaces or readable text.",
    ...field("Preferred image style", brand.imageStyle || "Editorial photography or illustration matching the article topic", 70),
    ...field("Article title", context.article.title || "Untitled article", 70),
    ...field("Summary", context.article.excerpt, 70),
    ...field("Business", brand.businessType, 60),
    ...field("Area", brand.serviceArea, 25),
    ...field("Themes", brand.keyThemes, 35),
    ...field("Notes", imageNotes(brand.customImageInstructions), 70),
    "Strong focal subject, space for a hero crop."
  ].join(" ");

  return truncateImagePrompt(prompt, 800);
}

/** The fixed exclusions first, then the brand's own topics to avoid (the only visual exclusion the brand controls). */
export function buildArticleCoverImageNegativePrompt(brand: { topicsToAvoid?: string | null } = {}) {
  const avoid = (brand.topicsToAvoid ?? "").split(/\r?\n|,/).map((t) => t.trim()).filter(Boolean).join(", ");
  return truncateImagePrompt(
    [
      "No text, letters, words, captions, logos, watermark, signature, UI, screenshot, collage.",
      "Avoid low resolution, blur, distorted anatomy, warped hands, duplicate elements, chaotic composition, oversaturation, uncanny faces, generic AI artifacts.",
      ...(avoid ? [`Also avoid: ${truncateImagePrompt(avoid, 200)}.`] : [])
    ].join(" "),
    500
  );
}

export function buildSocialPostsSystemPrompt(context: SocialPostsGenerationContext) {
  const brand = context.brandProfile;
  const language = valueOrFallback(brand.contentLanguage, "English");
  return [
    "You are a social media copywriter. You turn one blog article into one post per network.",
    `Write every post in this exact language: ${language}.`,
    "State only facts found in the article below. Never invent prices, plans, limits, coverage, guarantees, statistics or testimonials.",
    "No fake urgency or scarcity, no absolute claims (\"the best\", \"100%\", \"guaranteed\"), no clickbait.",
    `Brand voice and tone: ${valueOrFallback(brand.brandVoiceTone)}.`,
    `Target audience: ${valueOrFallback(brand.targetAudience)}.`,
    `Topics to avoid entirely: ${valueOrFallback(brand.topicsToAvoid, "none")}.`,
    "",
    "Posts (each value is the full post text; the limits are hard maximums in characters):",
    "- facebook: at most 1500 characters. A hook in the first line, short lines, a short list of ✅ points is welcome. End with the article link on its own line.",
    "- instagram: at most 2000 characters. No links (they are not clickable): say 'link in bio' in the post language. End with 3 to 8 relevant hashtags.",
    "- x: at most 250 characters. No link and no hashtags beyond one: the link is added automatically after the text.",
    "- linkedin: at most 1800 characters. Professional, useful tone, 2 to 4 short paragraphs. End with the article link on its own line.",
    "",
    'Reply with a single JSON object only: {"facebook": "...", "instagram": "...", "x": "...", "linkedin": "..."}'
  ].join("\n");
}

export function buildSocialPostsUserPrompt(context: SocialPostsGenerationContext) {
  return [
    `Site: ${valueOrFallback(context.site.name)} (${valueOrFallback(context.site.domain)})`,
    `Language: ${valueOrFallback(context.brandProfile.contentLanguage, "English")}`,
    `Article link: ${context.articleUrl}`,
    `Title: ${context.article.title}`,
    `Excerpt: ${valueOrFallback(context.article.excerpt)}`,
    "--- ARTICLE ---",
    context.article.markdown,
    "---------------"
  ].join("\n");
}
