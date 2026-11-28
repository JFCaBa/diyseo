import type { Metadata } from "next";

import { LandingPage } from "@/components/landing/landing-page";
import { landingMetadata } from "@/lib/landing/metadata";

export function generateMetadata(): Metadata {
  return landingMetadata("fr");
}

type FrenchHomePageProps = {
  searchParams?: Promise<{ error?: string }>;
};

export default function FrenchHomePage({ searchParams }: FrenchHomePageProps) {
  return <LandingPage locale="fr" searchParams={searchParams} />;
}
