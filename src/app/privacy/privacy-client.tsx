"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/auth/brand-mark";
import { useBranding } from "@/components/branding-provider";
import { ShieldCheck } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { LanguageSelector } from "@/components/language-selector";
import type { TranslationKey } from "@/lib/i18n/types";
import { GOOGLE_PERMISSIONS_URL, GOOGLE_USER_DATA_POLICY_URL, formatPolicyDate, splitTemplate } from "./utils";

type SlotLinks = Record<string, { href: string; label: string }>;

/** A translated sentence whose `{slot}` placeholders become external links. */
function RichText({ text, links }: { text: string; links: SlotLinks }) {
	return splitTemplate(text).map((part, index) => {
		if (part.kind === "text") return <span key={index}>{part.text}</span>;
		const link = links[part.name];
		if (!link) return <span key={index}>{`{${part.name}}`}</span>;
		return (
			<a key={index} href={link.href} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-accent focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
				{link.label}
			</a>
		);
	});
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
	return (
		<section aria-labelledby={`privacy-${id}`} className="grid gap-3 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-8">
			<h2 id={`privacy-${id}`} className="text-sm font-semibold tracking-tight text-ink sm:pt-0.5">
				{title}
			</h2>
			<div className="space-y-4 text-[15px] leading-7 text-ink-muted">{children}</div>
		</section>
	);
}

function Bullets({ items }: { items: ReactNode[] }) {
	return (
		<ul className="space-y-2.5">
			{items.map((item, index) => (
				<li key={index} className="relative pl-5 before:absolute before:top-[0.7rem] before:left-0 before:h-1.5 before:w-1.5 before:rounded-full before:bg-accent">
					{item}
				</li>
			))}
		</ul>
	);
}

const STORED_ITEMS: TranslationKey[] = ["privacy.stored.account", "privacy.stored.mail", "privacy.stored.receipts", "privacy.stored.cookies"];
const GOOGLE_USES: TranslationKey[] = ["privacy.google.import", "privacy.google.writeBack", "privacy.google.send"];

export function PrivacyClient() {
	const { locale, t } = useLanguage();
	const { appName } = useBranding();
	const links: SlotLinks = {
		policy: { href: GOOGLE_USER_DATA_POLICY_URL, label: t("privacy.google.policyName") },
		permissions: { href: GOOGLE_PERMISSIONS_URL, label: t("privacy.google.permissionsName") },
	};

	return (
		<div className="atmosphere min-h-dvh pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink sm:px-6 sm:py-10">
			<main className="mx-auto w-full max-w-3xl overflow-hidden bg-surface-1 sm:rounded-3xl sm:border sm:border-line sm:shadow-[0_24px_80px_-32px_rgb(0_0_0/0.55)]">
				<header className="border-b border-line px-4 pt-7 pb-8 sm:px-10 sm:pt-10 sm:pb-10">
					<BrandMark fallbackIcon={ShieldCheck} />
					<h1 className="mt-10 text-3xl font-semibold leading-tight tracking-tight text-ink sm:text-5xl">{t("privacy.title")}</h1>
					<p className="mt-3 font-mono text-xs text-ink-soft">{t("privacy.updated", { date: formatPolicyDate(locale) })}</p>
					<p className="mt-6 max-w-2xl text-base leading-7 text-ink-muted sm:text-lg sm:leading-8">{t("privacy.intro", { appName })}</p>
				</header>

				<div className="space-y-10 px-4 py-9 sm:px-10 sm:py-12">
					<Section id="stored" title={t("privacy.stored.title")}>
						<Bullets items={STORED_ITEMS.map((key) => t(key))} />
					</Section>

					<Section id="where" title={t("privacy.where.title")}>
						<p>{t("privacy.where.body")}</p>
					</Section>

					<Section id="google" title={t("privacy.google.title")}>
						<p>{t("privacy.google.intro")}</p>
						<Bullets items={GOOGLE_USES.map((key) => t(key))} />
						<p>{t("privacy.google.never")}</p>
						<p className="rounded-2xl border border-line bg-surface-2 px-4 py-3 text-ink">
							<RichText text={t("privacy.google.limitedUse", { appName })} links={links} />
						</p>
						<p>
							<RichText text={t("privacy.google.revoke")} links={links} />
						</p>
					</Section>

					<Section id="services" title={t("privacy.services.title")}>
						<p>{t("privacy.services.body")}</p>
					</Section>

					<Section id="retention" title={t("privacy.retention.title")}>
						<p>{t("privacy.retention.body")}</p>
					</Section>

					<Section id="contact" title={t("privacy.contact.title")}>
						<p>{t("privacy.contact.body")}</p>
					</Section>
				</div>

				<footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-4 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-10">
					<Link href="/login" className="text-sm font-medium text-blue-700 hover:text-blue-800">
						{t("auth.backToSignIn")}
					</Link>
					<LanguageSelector variant="text" />
				</footer>
			</main>
		</div>
	);
}
