(function () {
  var scriptTag = document.currentScript;

  if (!scriptTag) {
    return;
  }

  var siteId = scriptTag.getAttribute("data-site");
  var basePath = scriptTag.getAttribute("data-base-path");
  var themeOverride = scriptTag.getAttribute("data-theme");
  var titleOverride = scriptTag.getAttribute("data-title");

  if (!siteId || !basePath) {
    console.error("Soro widget requires both data-site and data-base-path.");
    return;
  }

  var normalizedBasePath = basePath.replace(/\/$/, "");

  var apiOrigin = "";
  try {
    apiOrigin = new URL(scriptTag.src, window.location.href).origin;
  } catch (err) {
    apiOrigin = "";
  }
  var container = document.getElementById("soro-widget-container");
  var widgetConfig = {
    siteName: "Articles",
    contentLanguage: "en",
    imageStyle: null,
    basePath: normalizedBasePath,
    theme: "default",
    title: "Articles"
  };

  // Same rule as resolveBlogLocale in lib/public-blog-i18n.ts (this script has
  // no imports); both are tested against tests/fixtures/blog-locale-cases.ts.
  // resolveLocale:start
  function resolveLocale(value) {
    var normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
    var languages = [
      { code: "es", names: ["spanish", "español", "espanol", "castellano"] },
      { code: "pt", names: ["portuguese", "português", "portugues"] },
      { code: "fr", names: ["french", "français", "francais"] }
    ];

    for (var l = 0; l < languages.length; l++) {
      var code = languages[l].code;
      if (normalized === code || normalized.indexOf(code + "-") === 0 || normalized.indexOf(code + "_") === 0) {
        return code;
      }
      for (var i = 0; i < languages[l].names.length; i++) {
        if (normalized.indexOf(languages[l].names[i]) === 0) {
          return code;
        }
      }
    }

    return "en";
  }
  // resolveLocale:end

  var STRINGS = {
    en: {
      articles: "Articles",
      loadingArticles: "Loading articles...",
      noArticles: "No published articles are available yet for {name}.",
      articlesError: "Unable to load articles right now.",
      loadingArticle: "Loading article...",
      articleNotFound: "Article not found.",
      articleError: "Unable to load this article right now."
    },
    es: {
      articles: "Artículos",
      loadingArticles: "Cargando artículos...",
      noArticles: "Todavía no hay artículos publicados de {name}.",
      articlesError: "No se han podido cargar los artículos.",
      loadingArticle: "Cargando artículo...",
      articleNotFound: "Artículo no encontrado.",
      articleError: "No se ha podido cargar este artículo."
    },
    pt: {
      articles: "Artigos",
      loadingArticles: "A carregar artigos...",
      noArticles: "Ainda não há artigos publicados de {name}.",
      articlesError: "Não foi possível carregar os artigos.",
      loadingArticle: "A carregar o artigo...",
      articleNotFound: "Artigo não encontrado.",
      articleError: "Não foi possível carregar este artigo."
    },
    fr: {
      articles: "Articles",
      loadingArticles: "Chargement des articles...",
      noArticles: "Aucun article publié pour le moment pour {name}.",
      articlesError: "Impossible de charger les articles pour le moment.",
      loadingArticle: "Chargement de l’article...",
      articleNotFound: "Article introuvable.",
      articleError: "Impossible de charger cet article pour le moment."
    }
  };

  var DATE_LOCALES = { en: "en-US", es: "es-ES", pt: "pt-PT", fr: "fr-FR" };

  function text(key) {
    return STRINGS[resolveLocale(widgetConfig.contentLanguage)][key];
  }

  if (!container) {
    container = document.createElement("div");
    container.id = "soro-widget-container";
    document.body.appendChild(container);
  }

  if (!document.getElementById("soro-widget-style")) {
    var style = document.createElement("style");
    style.id = "soro-widget-style";
    style.textContent =
      "#soro-widget-container{" +
      "--soro-surface:#ffffff;" +
      "--soro-panel:#ffffff;" +
      "--soro-text-color:#0f172a;" +
      "--soro-muted-color:#64748b;" +
      "--soro-border-color:#dbe4ea;" +
      "--soro-link-color:#0f766e;" +
      "--soro-link-hover-color:#115e59;" +
      "--soro-code-background:#f8fafc;" +
      "--soro-blockquote-border:#cbd5e1;" +
      "font-family:var(--soro-font-family,inherit);" +
      "line-height:1.6;" +
      "color:var(--soro-text-color,inherit);" +
      "background:var(--soro-background,transparent);" +
      "}" +
      "#soro-widget-container[data-theme='dark']{" +
      "--soro-surface:#020617;" +
      "--soro-panel:#0f172a;" +
      "--soro-text-color:#e2e8f0;" +
      "--soro-muted-color:#94a3b8;" +
      "--soro-border-color:#334155;" +
      "--soro-link-color:#5eead4;" +
      "--soro-link-hover-color:#99f6e4;" +
      "--soro-code-background:#111827;" +
      "--soro-blockquote-border:#475569;" +
      "}" +
      "#soro-widget-container *{box-sizing:border-box;}" +
      "#soro-widget-container .soro-widget-shell{" +
      "border:1px solid var(--soro-border-color,#dbe4ea);" +
      "border-radius:16px;" +
      "padding:20px;" +
      "background:var(--soro-panel,#fff);" +
      "}" +
      "#soro-widget-container .soro-widget-title{" +
      "margin:0 0 16px;" +
      "font-size:1.5rem;" +
      "line-height:1.2;" +
      "}" +
      "#soro-widget-container .soro-widget-meta{" +
      "margin:0 0 16px;" +
      "font-size:.875rem;" +
      "color:var(--soro-muted-color,#64748b);" +
      "}" +
      "#soro-widget-container .soro-article-list{" +
      "list-style:none;" +
      "padding:0;" +
      "margin:0;" +
      "display:grid;" +
      "gap:12px;" +
      "}" +
      "#soro-widget-container .soro-article-item{" +
      "display:grid;" +
      "grid-template-columns:minmax(0,1fr);" +
      "gap:14px;" +
      "padding:0 0 12px;" +
      "border-bottom:1px solid var(--soro-border-color,#dbe4ea);" +
      "}" +
      "@media (min-width:640px){" +
      "#soro-widget-container .soro-article-item.has-cover{" +
      "grid-template-columns:160px minmax(0,1fr);" +
      "align-items:start;" +
      "}" +
      "}" +
      "#soro-widget-container .soro-article-main{" +
      "min-width:0;" +
      "}" +
      "#soro-widget-container .soro-article-title{" +
      "display:block;" +
      "margin:0;" +
      "font-size:1.15rem;" +
      "font-weight:600;" +
      "line-height:1.35;" +
      "}" +
      "#soro-widget-container .soro-cover{" +
      "display:block;" +
      "width:100%;" +
      "height:auto;" +
      "margin:0 0 12px;" +
      "border-radius:12px;" +
      "object-fit:cover;" +
      "}" +
      "#soro-widget-container .soro-list-cover{" +
      "aspect-ratio:16/10;" +
      "margin:0;" +
      "}" +
      "#soro-widget-container .soro-detail-cover{" +
      "margin-top:12px;" +
      "margin-bottom:16px;" +
      "}" +
      "#soro-widget-container .soro-article-item:last-child{" +
      "border-bottom:none;" +
      "padding-bottom:0;" +
      "}" +
      "#soro-widget-container .soro-link," +
      "#soro-widget-container .soro-back-button{" +
      "color:var(--soro-link-color,#0f766e);" +
      "text-decoration:underline;" +
      "cursor:pointer;" +
      "background:none;" +
      "border:none;" +
      "padding:0;" +
      "font:inherit;" +
      "}" +
      "#soro-widget-container .soro-link:hover," +
      "#soro-widget-container .soro-back-button:hover{" +
      "color:var(--soro-link-hover-color,#115e59);" +
      "}" +
      "#soro-widget-container .soro-excerpt{" +
      "margin:8px 0 0;" +
      "color:var(--soro-muted-color,#64748b);" +
      "font-size:.95rem;" +
      "}" +
      "#soro-widget-container .soro-content{" +
      "overflow-wrap:anywhere;" +
      "}" +
      "#soro-widget-container .soro-content, " +
      "#soro-widget-container .soro-content p, " +
      "#soro-widget-container .soro-content li, " +
      "#soro-widget-container .soro-content blockquote{" +
      "color:var(--soro-text-color,#0f172a);" +
      "}" +
      "#soro-widget-container .soro-content h1," +
      "#soro-widget-container .soro-content h2," +
      "#soro-widget-container .soro-content h3{" +
      "line-height:1.2;" +
      "margin:24px 0 12px;" +
      "color:var(--soro-text-color,#0f172a);" +
      "}" +
      "#soro-widget-container .soro-content h4," +
      "#soro-widget-container .soro-content h5," +
      "#soro-widget-container .soro-content h6{" +
      "line-height:1.25;" +
      "margin:20px 0 10px;" +
      "color:var(--soro-text-color,#0f172a);" +
      "}" +
      "#soro-widget-container .soro-content p{" +
      "margin:0 0 16px;" +
      "}" +
      "#soro-widget-container .soro-content ul," +
      "#soro-widget-container .soro-content ol{" +
      "margin:0 0 16px;" +
      "padding-left:1.5rem;" +
      "}" +
      "#soro-widget-container .soro-content li + li{" +
      "margin-top:6px;" +
      "}" +
      "#soro-widget-container .soro-content a{" +
      "color:var(--soro-link-color,#0f766e);" +
      "text-decoration:underline;" +
      "text-underline-offset:3px;" +
      "}" +
      "#soro-widget-container .soro-content a:hover{" +
      "color:var(--soro-link-hover-color,#115e59);" +
      "}" +
      "#soro-widget-container .soro-content strong{" +
      "color:var(--soro-text-color,#0f172a);" +
      "}" +
      "#soro-widget-container .soro-content blockquote{" +
      "margin:0 0 16px;" +
      "padding-left:16px;" +
      "border-left:3px solid var(--soro-blockquote-border,#cbd5e1);" +
      "}" +
      "#soro-widget-container .soro-content code{" +
      "padding:0.15rem 0.35rem;" +
      "border-radius:6px;" +
      "background:var(--soro-code-background,#f8fafc);" +
      "}" +
      "#soro-widget-container .soro-content pre{" +
      "margin:0 0 16px;" +
      "padding:16px;" +
      "overflow:auto;" +
      "border-radius:12px;" +
      "background:var(--soro-code-background,#f8fafc);" +
      "}" +
      "#soro-widget-container .soro-content pre code{" +
      "padding:0;" +
      "background:transparent;" +
      "}" +
      "#soro-widget-container .soro-content img{" +
      "max-width:100%;" +
      "height:auto;" +
      "border-radius:12px;" +
      "}" +
      "#soro-widget-container .soro-state{" +
      "padding:20px 0;" +
      "color:var(--soro-muted-color,#64748b);" +
      "}" +
      "#soro-widget-container .soro-loading{" +
      "font-style:italic;" +
      "}";
    document.head.appendChild(style);
  }

  function formatDate(isoDate) {
    if (!isoDate) {
      return "";
    }

    var parsed = new Date(isoDate);

    if (Number.isNaN(parsed.getTime())) {
      return "";
    }

    try {
      return new Intl.DateTimeFormat(DATE_LOCALES[resolveLocale(widgetConfig.contentLanguage)], {
        year: "numeric",
        month: "long",
        day: "numeric"
      }).format(parsed);
    } catch (error) {
      return parsed.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric"
      });
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getCoverImageProxyPath(url) {
    if (typeof url === "string" && url.slice(0, 1) === "/" && url.slice(0, 2) !== "//") {
      return apiOrigin + url;
    }

    return apiOrigin + "/api/public/image?url=" + encodeURIComponent(url);
  }

  function getLegacySlugFromHash() {
    var hash = window.location.hash || "";
    var prefixes = ["#soro-article/", "#diyseo-article/"];

    for (var i = 0; i < prefixes.length; i += 1) {
      var prefix = prefixes[i];

      if (hash.slice(0, prefix.length) === prefix) {
        var legacySlug = hash.slice(prefix.length);
        return legacySlug ? decodeURIComponent(legacySlug) : null;
      }
    }

    return null;
  }

  function buildWidgetUrl(slug) {
    var url = new URL(window.location.href);
    var legacySlug = getLegacySlugFromHash();

    if (slug) {
      url.searchParams.set("post", slug);
    } else {
      url.searchParams.delete("post");
    }

    if (legacySlug) {
      url.hash = "";
    }

    return url.pathname + url.search + url.hash;
  }

  function normalizeLegacyHashRoute() {
    var slug = getLegacySlugFromHash();

    if (!slug) {
      return null;
    }

    history.replaceState("", document.title, buildWidgetUrl(slug));
    return slug;
  }

  function getCurrentSlug() {
    var url = new URL(window.location.href);
    var querySlug = url.searchParams.get("post");

    if (querySlug) {
      return decodeURIComponent(querySlug);
    }

    return normalizeLegacyHashRoute();
  }

  function setPostSlug(slug) {
    var nextUrl = buildWidgetUrl(slug);
    var currentUrl = window.location.pathname + window.location.search + window.location.hash;

    if (nextUrl === currentUrl) {
      render();
      return;
    }

    history.pushState("", document.title, nextUrl);
    render();
  }

  function renderShell(content) {
    container.innerHTML =
      '<div class="soro-widget-shell">' + content + "</div>";
  }

  function renderState(message, className) {
    renderShell(
      '<div class="soro-state ' +
        (className || "") +
        '">' +
        escapeHtml(message) +
        "</div>"
    );
  }

  function fetchJson(path) {
    return fetch(apiOrigin + path, {
      headers: {
        Accept: "application/json"
      }
    }).then(function (response) {
      if (!response.ok) {
        var error = new Error("Request failed");
        error.status = response.status;
        throw error;
      }

      return response.json();
    });
  }

  function trimString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function resolveConfig(apiConfig) {
    var resolved = {
      siteName: widgetConfig.siteName,
      contentLanguage: widgetConfig.contentLanguage,
      imageStyle: widgetConfig.imageStyle,
      basePath: widgetConfig.basePath,
      theme: widgetConfig.theme,
      title: widgetConfig.title
    };

    if (apiConfig && typeof apiConfig === "object") {
      resolved.siteName = trimString(apiConfig.siteName) || resolved.siteName;
      resolved.contentLanguage =
        trimString(apiConfig.contentLanguage || apiConfig.language) || resolved.contentLanguage;
      resolved.imageStyle = trimString(apiConfig.imageStyle) || resolved.imageStyle;
      resolved.basePath = trimString(apiConfig.basePath) || resolved.basePath;
      resolved.title = trimString(apiConfig.siteName) || resolved.title;
    }

    resolved.siteId = trimString(siteId) || resolved.siteId;
    resolved.basePath = trimString(basePath).replace(/\/$/, "") || resolved.basePath;
    resolved.theme = trimString(themeOverride) || resolved.theme;
    if (resolved.title === widgetConfig.title && resolved.title === STRINGS.en.articles) {
      // The config gave no site name: use the generic title in the site's language.
      resolved.title = STRINGS[resolveLocale(resolved.contentLanguage)].articles;
    }

    resolved.title = trimString(titleOverride) || resolved.title;

    return resolved;
  }

  function applyContainerAttributes() {
    if (!container) {
      return;
    }

    container.setAttribute("lang", resolveLocale(widgetConfig.contentLanguage));
    container.setAttribute("data-site-name", widgetConfig.siteName || "");
    container.setAttribute("data-theme", widgetConfig.theme || "default");

    if (widgetConfig.imageStyle) {
      container.setAttribute("data-image-style", widgetConfig.imageStyle);
    } else {
      container.removeAttribute("data-image-style");
    }
  }

  function loadConfig() {
    return fetchJson("/api/public/sites/" + encodeURIComponent(siteId) + "/config")
      .then(function (payload) {
        widgetConfig = resolveConfig(payload);
        applyContainerAttributes();
      })
      .catch(function () {
        widgetConfig = resolveConfig(null);
        applyContainerAttributes();
      });
  }

  function renderList() {
    renderState(text("loadingArticles"), "soro-loading");

    fetchJson("/api/public/sites/" + encodeURIComponent(siteId) + "/articles")
      .then(function (payload) {
        var articles = payload && Array.isArray(payload.articles) ? payload.articles : [];

        if (!articles.length) {
          renderState(text("noArticles").replace("{name}", widgetConfig.siteName));
          return;
        }

        var items = articles
          .map(function (article) {
            return (
              '<li class="soro-article-item' +
              (article.coverImageUrl ? " has-cover" : "") +
              '">' +
              (article.coverImageUrl
                ? '<img class="soro-cover soro-list-cover" src="' +
                  escapeHtml(getCoverImageProxyPath(article.coverImageUrl)) +
                  '" alt="" referrerpolicy="no-referrer">'
                : "") +
              '<div class="soro-article-main">' +
              '<a href="' +
              escapeHtml(buildWidgetUrl(article.slug)) +
              '" class="soro-link soro-article-title" data-slug="' +
              escapeHtml(article.slug) +
              '">' +
              escapeHtml(article.title) +
              "</a>" +
              (article.publishedAt
                ? '<p class="soro-widget-meta">' + escapeHtml(formatDate(article.publishedAt)) + "</p>"
                : "") +
              (article.excerpt
                ? '<p class="soro-excerpt">' + escapeHtml(article.excerpt) + "</p>"
                : "") +
              "</div>" +
              "</li>"
            );
          })
          .join("");

        renderShell(
          '<h2 class="soro-widget-title">' +
            escapeHtml(widgetConfig.title || widgetConfig.siteName || text("articles")) +
            "</h2>" +
            '<ul class="soro-article-list">' +
            items +
            "</ul>"
        );

        var links = container.querySelectorAll("[data-slug]");
        for (var i = 0; i < links.length; i += 1) {
          links[i].addEventListener("click", function (event) {
            event.preventDefault();
            var slug = event.currentTarget.getAttribute("data-slug");
            setPostSlug(slug);
          });
        }
      })
      .catch(function () {
        renderState(text("articlesError"));
      });
  }

  function renderDetail(slug) {
    renderState(text("loadingArticle"), "soro-loading");

    fetchJson(
      "/api/public/sites/" +
        encodeURIComponent(siteId) +
        "/articles/" +
        encodeURIComponent(slug)
    )
      .then(function (payload) {
        var article = payload && payload.article ? payload.article : null;

        if (!article) {
          renderState(text("articleNotFound"));
          return;
        }

        renderShell(
          '<button type="button" class="soro-back-button">Back to Articles</button>' +
            '<article class="soro-article-detail">' +
            '<h1 class="soro-widget-title">' +
            escapeHtml(article.title) +
            "</h1>" +
            (article.coverImageUrl
              ? '<img class="soro-cover soro-detail-cover" src="' +
                escapeHtml(getCoverImageProxyPath(article.coverImageUrl)) +
                '" alt="" referrerpolicy="no-referrer">'
              : "") +
            (article.publishedAt
              ? '<p class="soro-widget-meta">' + escapeHtml(formatDate(article.publishedAt)) + "</p>"
              : "") +
            '<div class="soro-content">' +
            (article.contentHtml || "") +
            "</div>" +
            "</article>"
        );

        var backButton = container.querySelector(".soro-back-button");
        if (backButton) {
          backButton.addEventListener("click", function () {
            setPostSlug(null);
          });
        }
      })
      .catch(function (error) {
        if (error && error.status === 404) {
          renderState(text("articleNotFound"));
          return;
        }

        renderState(text("articleError"));
      });
  }

  function render() {
    var slug = getCurrentSlug();

    if (slug) {
      renderDetail(slug);
      return;
    }

    renderList();
  }

  window.addEventListener("popstate", render);
  window.addEventListener("hashchange", render);
  widgetConfig = resolveConfig(null);
  applyContainerAttributes();
  loadConfig().finally(render);
})();
