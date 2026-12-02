"use client";

import { useState, useSyncExternalStore } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { MAILTO_HANDLER_URL } from "@/lib/compose/mailto-utils";

const noSubscription = () => () => {};
// Chrome, Edge and Firefox let a site take mailto: links; Safari, and every browser on iOS, do not.
const canRegister = () => typeof navigator.registerProtocolHandler === "function";

/**
 * Asks the browser to open email links in MyMailbox (`/compose?mailto=…`). No browser tells a site whether
 * it already is the handler, so after the request this only says where the browser asks.
 */
export function MailtoHandlerSettings() {
	const { t } = useLanguage();
	const supported = useSyncExternalStore(noSubscription, canRegister, () => false);
	const [status, setStatus] = useState<"idle" | "requested" | "failed">("idle");

	function register() {
		try {
			navigator.registerProtocolHandler("mailto", `${window.location.origin}${MAILTO_HANDLER_URL}`);
			setStatus("requested");
		} catch {
			setStatus("failed");
		}
	}

	return (
		<div className="flex items-start gap-3 rounded-xl bg-neutral-50 p-4">
			<span className="flex-1">
				<span className="block text-sm font-medium text-neutral-900">{t("settings.mailto.title")}</span>
				<span className="mt-1 block text-sm text-neutral-500">{supported ? t("settings.mailto.description") : t("settings.mailto.unsupported")}</span>
				{status === "requested" && <span role="status" className="mt-2 block text-sm text-neutral-700">{t("settings.mailto.requested")}</span>}
				{status === "failed" && <span role="alert" className="mt-2 block text-sm text-red-600">{t("settings.mailto.failed")}</span>}
			</span>
			{supported && (
				<Button type="button" variant="outline" size="sm" onClick={register} className="shrink-0">
					{t("settings.mailto.action")}
				</Button>
			)}
		</div>
	);
}
