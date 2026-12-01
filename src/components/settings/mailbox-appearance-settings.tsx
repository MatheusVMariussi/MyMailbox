"use client";

import { useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { useSelectedMailbox, type MailboxOption } from "@/components/mailbox-provider";
import { notifyMailboxesChanged } from "@/components/mailbox-provider-utils";
import { MailboxSourceChip } from "@/components/mailbox-source-chip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authFetch } from "@/lib/auth/client";
import { MAILBOX_TAG_MAX_LENGTH, type MailboxAppearance } from "@/lib/mailboxes/appearance-utils";
import { projectColorKeys } from "@/lib/projects/color-keys";
import { PROJECT_COLOR_VALUES } from "@/lib/projects/colors";
import { cn } from "@/lib/utils";

/** Each accessible mailbox's colour and tag, shown on its mail wherever several inboxes are listed together. */
export function MailboxAppearanceSettings() {
	const { t } = useLanguage();
	const { mailboxes, isLoading } = useSelectedMailbox();
	if (isLoading) return null;
	if (mailboxes.length === 0) return <p className="text-sm text-neutral-500">{t("settings.mailboxAppearance.empty")}</p>;
	return (
		<ul className="space-y-3">
			{mailboxes.map((mailbox) => <MailboxAppearanceRow key={mailbox.id} mailbox={mailbox} />)}
		</ul>
	);
}

function MailboxAppearanceRow({ mailbox }: { mailbox: MailboxOption }) {
	const { t } = useLanguage();
	const saved: MailboxAppearance = { color: mailbox.appearance?.color ?? null, tag: mailbox.appearance?.tag ?? null };
	const [color, setColor] = useState(saved.color);
	const [tag, setTag] = useState(saved.tag ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const address = `${mailbox.localPart}@${mailbox.hostname}`;
	const draft: MailboxAppearance = { color, tag: tag.trim() || null };
	const changed = draft.color !== saved.color || draft.tag !== saved.tag;

	async function save() {
		setSaving(true);
		setError(null);
		try {
			const response = await authFetch(`/api/mailboxes/${encodeURIComponent(mailbox.id)}/appearance`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(draft),
			});
			if (!response.ok) throw new Error(`Saving failed (${response.status})`);
			// Every list and the switcher read the appearance from the mailbox list.
			notifyMailboxesChanged();
		} catch {
			setError(t("settings.mailboxAppearance.saveFailed"));
		} finally {
			setSaving(false);
		}
	}

	return (
		<li className="space-y-3 rounded-xl bg-neutral-50 p-4">
			<div className="flex flex-wrap items-center gap-2">
				<span className="min-w-0 truncate text-sm font-medium text-neutral-900">{address}</span>
				<MailboxSourceChip mailbox={{ ...mailbox, appearance: draft }} />
			</div>
			<div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t("settings.mailboxAppearance.color", { address })}>
				<button
					type="button"
					role="radio"
					aria-checked={color === null}
					aria-label={t("settings.mailboxAppearance.noColor")}
					title={t("settings.mailboxAppearance.noColor")}
					onClick={() => setColor(null)}
					className={cn(
						"h-7 w-7 rounded-full border-2 bg-white transition-transform hover:scale-110 [background-image:linear-gradient(135deg,transparent_45%,#d4d4d8_45%,#d4d4d8_55%,transparent_55%)]",
						color === null ? "border-neutral-900 ring-2 ring-neutral-300 ring-offset-2" : "border-neutral-200",
					)}
				/>
				{PROJECT_COLOR_VALUES.map((value) => {
					const name = projectColorKeys[value] ? t(projectColorKeys[value]) : value;
					return (
						<button
							key={value}
							type="button"
							role="radio"
							aria-checked={color === value}
							aria-label={name}
							title={name}
							onClick={() => setColor(value)}
							className={cn(
								"h-7 w-7 rounded-full border-2 transition-transform hover:scale-110",
								color === value ? "border-neutral-900 ring-2 ring-neutral-300 ring-offset-2" : "border-transparent",
							)}
							style={{ backgroundColor: value }}
						/>
					);
				})}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<label className="sr-only" htmlFor={`mailbox-tag-${mailbox.id}`}>{t("settings.mailboxAppearance.tag")}</label>
				<Input
					id={`mailbox-tag-${mailbox.id}`}
					value={tag}
					maxLength={MAILBOX_TAG_MAX_LENGTH}
					placeholder={t("settings.mailboxAppearance.tagPlaceholder", { fallback: mailbox.provider === "gmail" ? "gmail" : mailbox.localPart })}
					onChange={(event) => setTag(event.target.value)}
					className="h-9 w-56 max-w-full bg-white"
				/>
				<Button type="button" size="sm" onClick={() => void save()} disabled={!changed || saving}>
					{saving ? t("common.saving") : t("common.save")}
				</Button>
				{error && <span role="alert" className="text-sm text-red-600">{error}</span>}
			</div>
		</li>
	);
}
