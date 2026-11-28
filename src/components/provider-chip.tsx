"use client";

import { useLanguage } from "@/components/language-provider";
import { cn } from "@/lib/utils";

/** Marks a connected account's mailbox or its mail ("gmail"), in the same mono voice as the rest of the chrome. */
export function ProviderChip({ provider, className }: { provider: "gmail" | null | undefined; className?: string }) {
	const { t } = useLanguage();
	if (provider !== "gmail") return null;
	return (
		<span
			role="img"
			aria-label={t("account.providerGmail")}
			title={t("account.providerGmail")}
			className={cn("inline-flex shrink-0 items-center rounded-md bg-surface-3 px-1.5 font-mono text-[10px] lowercase leading-4 text-ink-muted ring-1 ring-inset ring-line", className)}
		>
			gmail
		</span>
	);
}
