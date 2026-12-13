import type { Metadata } from "next";

import { prisma } from "@/lib/prisma";
import { unsubscribePageLocale } from "@/lib/prospects/unsubscribe";
import { getBlogStrings } from "@/lib/public-blog-i18n";

import { UnsubscribeButton } from "./unsubscribe-button";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer"
};

type UnsubscribePageProps = { params: Promise<{ token: string }> };

/**
 * Public unsubscribe confirmation. GET only reads (the language of the prospect's site); the button POSTs to the
 * one-click endpoint. An unknown token renders the same page, so the page never tells whether a token exists.
 */
export default async function UnsubscribePage({ params }: UnsubscribePageProps) {
  const { token } = await params;
  const prospect =
    token.length <= 100
      ? await prisma.prospect.findUnique({
          where: { unsubscribeToken: token },
          select: {
            siteProject: {
              select: { prospectProfile: { select: { language: true } }, brandProfile: { select: { contentLanguage: true } } }
            }
          }
        })
      : null;
  const locale = unsubscribePageLocale(prospect?.siteProject);
  const strings = getBlogStrings(locale);

  return (
    <main lang={locale} className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-6 py-16 text-slate-900">
      <h1 className="text-2xl font-semibold">{strings.unsubscribeTitle}</h1>
      <UnsubscribeButton
        token={token}
        labels={{
          intro: strings.unsubscribeIntro,
          button: strings.unsubscribeButton,
          working: strings.unsubscribeWorking,
          done: strings.unsubscribeDone,
          error: strings.unsubscribeError
        }}
      />
    </main>
  );
}
