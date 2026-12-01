"use client";

import type { CSSProperties } from "react";
import { ProviderChip } from "@/components/provider-chip";
import type { MailboxOption } from "@/components/mailbox-provider";
import { isEmptyAppearance } from "@/lib/mailboxes/appearance-utils";
import { cn } from "@/lib/utils";

export type MailboxSource = Pick<MailboxOption, "provider" | "appearance" | "localPart" | "hostname">;

/**
 * Which mailbox a row or switcher entry belongs to. With a colour or tag the user chose (Settings → Inbox),
 * it shows that tag (or "gmail" / the local part) on a tint of the colour; otherwise it is the plain
 * provider chip, which only connected accounts carry. The text stays in the ink colour so every palette
 * colour reads in both themes.
 */
export function MailboxSourceChip({ mailbox, className }: { mailbox: MailboxSource | null | undefined; className?: string }) {
	if (!mailbox) return null;
	const appearance = mailbox.appearance;
	if (!appearance || isEmptyAppearance(appearance)) return <ProviderChip provider={mailbox.provider} className={className} />;
	const label = appearance.tag ?? (mailbox.provider === "gmail" ? "gmail" : mailbox.localPart);
	const address = `${mailbox.localPart}@${mailbox.hostname}`;
	const style: CSSProperties | undefined = appearance.color
		? { backgroundColor: `color-mix(in srgb, ${appearance.color} 16%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${appearance.color} 45%, transparent)` }
		: undefined;
	return (
		<span
			role="img"
			aria-label={address}
			title={address}
			style={style}
			className={cn(
				"inline-flex max-w-[9rem] shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-[10px] leading-4 text-ink",
				!appearance.color && "bg-surface-3 text-ink-muted ring-1 ring-inset ring-line",
				className,
			)}
		>
			{appearance.color && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: appearance.color }} />}
			<span className="truncate">{label}</span>
		</span>
	);
}

/**
 * A thin bar in the mailbox's colour at a row's leading edge, so a list that mixes mailboxes scans by mailbox.
 * Only for a mailbox with a colour; its chip names the mailbox, so the bar is decoration. The row must be
 * positioned, and `className` places the bar horizontally.
 */
export function MailboxSourceBar({ mailbox, className }: { mailbox: MailboxSource | null | undefined; className?: string }) {
	const color = mailbox?.appearance?.color;
	if (!color) return null;
	return (
		<span
			aria-hidden="true"
			data-mailbox-bar=""
			className={cn("pointer-events-none absolute inset-y-2 w-[3px] rounded-full", className)}
			style={{ backgroundColor: color }}
		/>
	);
}
