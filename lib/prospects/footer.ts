import { resolveBlogLocale } from "@/lib/public-blog-i18n";

export type FooterLang = "en" | "es" | "pt" | "fr";

export function footerLang(contentLanguage: string | null | undefined): FooterLang {
  return resolveBlogLocale(contentLanguage);
}

const FOOTERS: Record<FooterLang, (url: string) => string> = {
  en: (url) => `You received this because your address is published on your website. Don't want more emails? ${url}`,
  es: (url) => `Recibes este correo porque tu dirección aparece publicada en tu web. ¿No quieres recibir más? ${url}`,
  pt: (url) => `Recebes este email porque o teu endereço está publicado no teu site. Não queres receber mais? ${url}`,
  fr: (url) => `Vous recevez ce message car votre adresse est publiée sur votre site. Vous ne souhaitez plus en recevoir ? ${url}`
};

export function composeEmail(input: { body: string; signature: string; unsubscribeUrl: string; lang: FooterLang }): string {
  return `${input.body}\n\n${input.signature}\n\n-- \n${FOOTERS[input.lang](input.unsubscribeUrl)}`;
}

export function unsubscribeHeaders(postUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${postUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  };
}
