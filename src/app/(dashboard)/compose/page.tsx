"use client";

import { useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useLanguage } from "@/components/language-provider";
import { ComposeForm } from "@/components/compose/compose-form";
import { useCompose } from "@/components/compose/compose-context";
import { MAILTO_PARAM, parseMailto } from "@/lib/compose/mailto-utils";

export default function ComposePage() {
	const { t } = useLanguage();
	const router = useRouter();
	const { openComposer } = useCompose();
	// A mailto: link handed over by the browser (see mailto-utils) opens the composer over the inbox.
	const mailto = useSearchParams().get(MAILTO_PARAM);
	const handled = useRef(false);

	useEffect(() => {
		if (mailto === null || handled.current) return;
		handled.current = true;
		const fields = parseMailto(mailto);
		if (fields) openComposer(fields);
		router.replace("/inbox");
	}, [mailto, openComposer, router]);

	if (mailto !== null) return null;
	return (
		<div className="h-full overflow-auto p-8">
			<div className="mb-6">
				<h1 className="text-2xl font-normal text-neutral-900">{t("compose.pageTitle")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("compose.pageDescription")}</p>
			</div>
			<ComposeForm mode="page" />
		</div>
	);
}
