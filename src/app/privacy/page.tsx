import type { Metadata } from "next";
import { getHomeBranding } from "@/app/home-server-utils";
import { getServerTranslator } from "@/lib/i18n/server";
import { PrivacyClient } from "./privacy-client";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
	const t = await getServerTranslator();
	const { appName } = await getHomeBranding();
	return { title: `${t("privacy.title")} - ${appName}` };
}

// Public on purpose: Google's OAuth consent screen links here, so it must open without signing in.
export default function PrivacyPage() {
	return <PrivacyClient />;
}
