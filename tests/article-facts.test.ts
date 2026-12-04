import assert from "node:assert/strict";
import { test } from "node:test";
import { buildArticleCoverImageNegativePrompt, buildArticleCoverImagePrompt, buildSystemPrompt } from "../lib/ai/prompts";

const site = { name: "What Platform", domain: "whatplatform.uk" };

test("the article prompt forbids invented claims about the site, with or without known pages", () => {
  for (const sitePages of [[], ["https://whatplatform.uk/"], ["https://whatplatform.uk/", "https://whatplatform.uk/stations"]]) {
    const prompt = buildSystemPrompt({ site, brandProfile: { businessType: "Live train departures" }, sitePages });
    assert.ok(prompt.includes("FACTS ABOUT THE SITE"), "has the facts rule");
    assert.ok(prompt.includes("only what the Brand DNA above states"));
    assert.ok(prompt.includes("Never invent features, prices, plans, discounts, guarantees, uptime or SLA figures, coverage, reviews, comparisons, testimonials or statistics"));
    assert.ok(prompt.includes("describe it only in general terms"));
    assert.ok(prompt.includes("EXTERNAL FACTS: for laws, regulators, public bodies or compensation schemes"));
    assert.ok(prompt.includes("unless they appear above"));
    assert.ok(!prompt.includes("unless you are certain"));
  }
});

test("the facts rule comes after the Brand DNA it refers to", () => {
  const prompt = buildSystemPrompt({ site, brandProfile: {} });
  const brandAt = prompt.indexOf("--- BRAND DNA ---");
  assert.ok(brandAt >= 0);
  assert.ok(prompt.indexOf("FACTS ABOUT THE SITE") > brandAt);
});

const long = (label: string) => `${label} `.repeat(120).trim();

test("the cover prompt keeps the no-text rule even when every brand field is long", () => {
  const prompt = buildArticleCoverImagePrompt({
    site: { id: "s1", name: "What Platform", domain: "https://whatplatform.uk" },
    article: { id: "a1", title: long("Train delays"), excerpt: long("How to check live departures") },
    brandProfile: {
      contentLanguage: "English",
      businessType: long("business"),
      brandVoiceTone: long("voice"),
      targetAudience: long("audience"),
      serviceArea: long("area"),
      keyThemes: long("themes"),
      topicsToAvoid: long("avoid"),
      imageStyle: long("style"),
      customImageInstructions: long("Use device mockups showing interface screenshots")
    }
  });
  assert.ok(prompt.length <= 800, `length ${prompt.length}`);
  assert.ok(prompt.startsWith("Create a professional editorial blog cover image with no text"), prompt.slice(0, 120));
  assert.ok(prompt.includes("Do not include any text, letters, logos, UI, screens, captions, watermarks, or typographic elements in the image."));
  assert.ok(prompt.indexOf("Do not include any text") < prompt.indexOf("Preferred image style"), "the no-text rule comes before the brand fields");
  assert.ok(prompt.includes("Preferred image style: style"), "the image style survives");
  assert.ok(!prompt.includes("audience"), "the target audience is not sent");
  assert.ok(!prompt.includes("avoid avoid"), "topics to avoid are not sent");
});

test("the cover prompt with short fields keeps every image field whole", () => {
  const prompt = buildArticleCoverImagePrompt({
    site: { id: "s1", name: "What Platform", domain: "https://whatplatform.uk" },
    article: { id: "a1", title: "Train delays UK", excerpt: "How to check and claim." },
    brandProfile: { businessType: "Live train departures for Great Britain", keyThemes: "train times", imageStyle: "Documentary photography", customImageInstructions: "Real platforms and trains" }
  });
  for (const part of ["Train delays UK", "How to check and claim.", "Live train departures for Great Britain", "Documentary photography", "Real platforms and trains"]) {
    assert.ok(prompt.includes(part), part);
  }
});

test("the brand's topics to avoid reach the image model through the negative prompt, capped", () => {
  const negative = buildArticleCoverImageNegativePrompt({ topicsToAvoid: "needles\nblood" });
  assert.ok(negative.startsWith("No text, letters, words, captions, logos, watermark, signature, UI, screenshot, collage."));
  assert.ok(negative.includes("needles, blood"));
  assert.ok(buildArticleCoverImageNegativePrompt({ topicsToAvoid: "x ".repeat(400) }).length <= 500);
  assert.ok(!buildArticleCoverImageNegativePrompt({}).includes("Not provided"));
  assert.ok(!buildArticleCoverImageNegativePrompt().includes("Not provided"));
});

test("custom image instructions asking for screens, mockups or text are dropped before they reach the image model", () => {
  const prompt = buildArticleCoverImagePrompt({
    site: { id: "s1", name: "What Platform", domain: "https://whatplatform.uk" },
    article: { id: "a1", title: "Train delays UK", excerpt: "How to check and claim." },
    brandProfile: { customImageInstructions: "Use clean, modern device mockups (laptops, phones) showing interface screenshots or abstract UI elements; include UK context where relevant. Prefer real trains on platforms. Show JSON code snippets." }
  });
  assert.ok(prompt.includes("Notes: include UK context where relevant. Prefer real trains on platforms."), prompt);
  assert.ok(!/mockup|screenshot|code snippet/i.test(prompt.slice(prompt.indexOf("Notes:"))));
  const allDropped = buildArticleCoverImagePrompt({
    site: { id: "s1", name: "x", domain: "x" },
    article: { id: "a1", title: "T", excerpt: "E" },
    brandProfile: { customImageInstructions: "Show dashboards with readable text." }
  });
  assert.ok(!allDropped.includes("Notes:"));
});

test("an empty Brand DNA sends no placeholder fields and the default style whole", () => {
  const prompt = buildArticleCoverImagePrompt({ site: { id: "s1", name: "x", domain: "x" }, article: { id: "a1", title: "T" }, brandProfile: {} });
  assert.ok(!prompt.includes("Not provided") && !prompt.includes("None") && !prompt.includes("..."), prompt);
  assert.ok(!/Business:|Area:|Themes:|Notes:|Summary:/.test(prompt), prompt);
  assert.ok(prompt.includes("Preferred image style: Editorial photography or illustration matching the article topic."));
});
