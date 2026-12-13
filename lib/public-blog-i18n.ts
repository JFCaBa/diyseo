/**
 * Language of the public blog chrome (titles, navigation, empty states, dates).
 * It follows the site's content language (BrandProfile.contentLanguage), which
 * is free text: codes like "es" / "es-ES" and names like "Spanish" or
 * "Español (España)" all resolve to Spanish, and likewise "pt" / "pt-BR" /
 * "Português" to Portuguese and "fr" / "fr-CA" / "Français" to French.
 * Anything else falls back to English.
 *
 * public/embed.js keeps an ES5 copy of resolveBlogLocale; both are tested
 * against tests/fixtures/blog-locale-cases.ts.
 */
export type BlogLocale = "en" | "es" | "pt" | "fr";

const SPANISH_NAMES = ["spanish", "español", "espanol", "castellano"];
const PORTUGUESE_NAMES = ["portuguese", "português", "portugues"];
const FRENCH_NAMES = ["french", "français", "francais"];

function isLanguage(value: string, code: string, names: string[]) {
  return value === code || value.startsWith(`${code}-`) || value.startsWith(`${code}_`) || names.some((name) => value.startsWith(name));
}

export function resolveBlogLocale(contentLanguage: string | null | undefined): BlogLocale {
  const value = (contentLanguage ?? "").trim().toLowerCase();

  if (isLanguage(value, "es", SPANISH_NAMES)) return "es";
  if (isLanguage(value, "pt", PORTUGUESE_NAMES)) return "pt";
  if (isLanguage(value, "fr", FRENCH_NAMES)) return "fr";
  return "en";
}

export type BlogStrings = {
  blogTitle: (name: string) => string;
  indexDescription: (name: string) => string;
  eyebrow: string;
  indexIntro: (name: string) => string;
  emptyTitle: string;
  emptyBody: string;
  backToBlog: string;
  backToIndex: string;
  previous: string;
  next: string;
  articleNavLabel: string;
  published: (date: string) => string;
  viewingTranslation: (language: string) => string;
  headerBlogLink: string;
  sitemapLabel: string;
  feedDescription: (name: string) => string;
  // The /u/[token] unsubscribe page: says nothing about the sender beyond "this sender".
  unsubscribeTitle: string;
  unsubscribeIntro: string;
  unsubscribeButton: string;
  unsubscribeWorking: string;
  unsubscribeDone: string;
  unsubscribeError: string;
};

const STRINGS: Record<BlogLocale, BlogStrings> = {
  en: {
    blogTitle: (name) => `${name} Blog`,
    indexDescription: (name) => `Read the latest articles and updates from ${name}.`,
    eyebrow: "Public Blog",
    indexIntro: (name) => `Published articles from ${name}, served directly from the DIYSEO app.`,
    emptyTitle: "No articles published yet.",
    emptyBody: "Check back later for new posts from this site.",
    backToBlog: "← Back to Blog",
    backToIndex: "Back to Blog Index",
    previous: "Previous",
    next: "Next",
    articleNavLabel: "Article navigation",
    published: (date) => `Published ${date}`,
    viewingTranslation: (language) => `Viewing translation: ${language}`,
    headerBlogLink: "Blog",
    sitemapLabel: "Sitemap",
    feedDescription: (name) => `Latest articles from ${name}`,
    unsubscribeTitle: "Unsubscribe",
    unsubscribeIntro: "Do you want to stop receiving these emails?",
    unsubscribeButton: "Unsubscribe",
    unsubscribeWorking: "Unsubscribing…",
    unsubscribeDone: "Done. You won't receive more emails from this sender.",
    unsubscribeError: "Something went wrong. Please try again."
  },
  es: {
    blogTitle: (name) => `Blog de ${name}`,
    indexDescription: (name) => `Lee los últimos artículos y novedades de ${name}.`,
    eyebrow: "Blog",
    // Readers shouldn't see the vendor name, so no "served from DIYSEO" here.
    indexIntro: (name) => `Artículos publicados por ${name}.`,
    emptyTitle: "Todavía no hay artículos publicados.",
    emptyBody: "Vuelve pronto para leer las nuevas publicaciones.",
    backToBlog: "← Volver al blog",
    backToIndex: "Volver al índice del blog",
    previous: "Anterior",
    next: "Siguiente",
    articleNavLabel: "Navegación entre artículos",
    published: (date) => `Publicado el ${date}`,
    viewingTranslation: (language) => `Traducción: ${language}`,
    headerBlogLink: "Blog",
    sitemapLabel: "Mapa del sitio",
    feedDescription: (name) => `Últimos artículos de ${name}`,
    unsubscribeTitle: "Darse de baja",
    unsubscribeIntro: "¿Quieres dejar de recibir estos correos?",
    unsubscribeButton: "Darme de baja",
    unsubscribeWorking: "Procesando…",
    unsubscribeDone: "Hecho. No recibirás más correos de este remitente.",
    unsubscribeError: "Algo ha fallado. Inténtalo de nuevo."
  },
  pt: {
    blogTitle: (name) => `Blog de ${name}`,
    indexDescription: (name) => `Lê os artigos e novidades mais recentes de ${name}.`,
    eyebrow: "Blog",
    // Readers shouldn't see the vendor name, so no "served from DIYSEO" here.
    indexIntro: (name) => `Artigos publicados por ${name}.`,
    emptyTitle: "Ainda não há artigos publicados.",
    emptyBody: "Volta em breve para ler as novas publicações.",
    backToBlog: "← Voltar ao blog",
    backToIndex: "Voltar ao índice do blog",
    previous: "Anterior",
    next: "Seguinte",
    articleNavLabel: "Navegação entre artigos",
    published: (date) => `Publicado a ${date}`,
    viewingTranslation: (language) => `Tradução: ${language}`,
    headerBlogLink: "Blog",
    sitemapLabel: "Mapa do site",
    feedDescription: (name) => `Artigos mais recentes de ${name}`,
    unsubscribeTitle: "Cancelar subscrição",
    unsubscribeIntro: "Queres deixar de receber estes emails?",
    unsubscribeButton: "Cancelar subscrição",
    unsubscribeWorking: "A processar…",
    unsubscribeDone: "Feito. Não vais receber mais emails deste remetente.",
    unsubscribeError: "Algo correu mal. Tenta novamente."
  },
  fr: {
    blogTitle: (name) => `Blog de ${name}`,
    indexDescription: (name) => `Lisez les derniers articles et actualités de ${name}.`,
    eyebrow: "Blog",
    // Readers shouldn't see the vendor name, so no "served from DIYSEO" here.
    indexIntro: (name) => `Articles publiés par ${name}.`,
    emptyTitle: "Aucun article publié pour le moment.",
    emptyBody: "Revenez bientôt pour lire les nouvelles publications.",
    backToBlog: "← Retour au blog",
    backToIndex: "Retour à l’index du blog",
    previous: "Précédent",
    next: "Suivant",
    articleNavLabel: "Navigation entre les articles",
    published: (date) => `Publié le ${date}`,
    viewingTranslation: (language) => `Traduction\u00a0: ${language}`,
    headerBlogLink: "Blog",
    sitemapLabel: "Plan du site",
    feedDescription: (name) => `Derniers articles de ${name}`,
    unsubscribeTitle: "Se désabonner",
    unsubscribeIntro: "Vous ne souhaitez plus recevoir ces e-mails\u00a0?",
    unsubscribeButton: "Me désabonner",
    unsubscribeWorking: "Traitement en cours…",
    unsubscribeDone: "C’est fait. Vous ne recevrez plus d’e-mails de cet expéditeur.",
    unsubscribeError: "Une erreur s’est produite. Veuillez réessayer."
  }
};

const DATE_LOCALE = { en: "en-US", es: "es-ES", pt: "pt-PT", fr: "fr-FR" } as const satisfies Record<BlogLocale, string>;
const OG_LOCALE = { en: "en_US", es: "es_ES", pt: "pt_PT", fr: "fr_FR" } as const satisfies Record<BlogLocale, string>;

export function getBlogStrings(locale: BlogLocale): BlogStrings {
  return STRINGS[locale];
}

export function formatBlogDate(date: Date | string, locale: BlogLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    year: "numeric",
    month: "long",
    day: "numeric"
  }).format(typeof date === "string" ? new Date(date) : date);
}

export function blogHtmlLang(locale: BlogLocale): BlogLocale {
  return locale;
}

export function blogOgLocale(locale: BlogLocale): (typeof OG_LOCALE)[BlogLocale] {
  return OG_LOCALE[locale];
}
