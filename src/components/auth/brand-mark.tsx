"use client";

import { useState } from "react";
import { useBranding } from "@/components/branding-provider";
import type { LucideIcon } from "@/components/icons";

type BrandMarkProps = {
	/** Shown when neither the branding icon nor the bundled one loads. */
	fallbackIcon: LucideIcon;
};

/** The installation's icon and `~/app-name` wordmark, as on the sign-in pages. */
export function BrandMark({ fallbackIcon: FallbackIcon }: BrandMarkProps) {
	const branding = useBranding();
	const [iconUrl, setIconUrl] = useState(branding.iconUrl);
	const [iconFailed, setIconFailed] = useState(false);
	const [brandingIconUrl, setBrandingIconUrl] = useState(branding.iconUrl);

	// Start over with the new icon whenever the branding icon changes.
	if (brandingIconUrl !== branding.iconUrl) {
		setBrandingIconUrl(branding.iconUrl);
		setIconUrl(branding.iconUrl);
		setIconFailed(false);
	}

	return (
		<div className="flex items-center gap-2">
			<span className="flex items-center justify-center overflow-hidden">
				{iconFailed ? (
					<FallbackIcon className="h-8 w-8 text-blue-600" />
				) : (
					<img
						src={iconUrl}
						onError={() => {
							if (iconUrl !== "/icon-96.png") setIconUrl("/icon-96.png");
							else setIconFailed(true);
						}}
						alt=""
						className="h-8 w-8 object-contain"
					/>
				)}
			</span>
			<span className="wordmark truncate text-sm text-ink-soft" aria-label={branding.appName}>
				<span className="text-accent">~/</span>
				{branding.appName.toLowerCase().replace(/\s+/g, "-")}
				<span aria-hidden="true" className="ml-1 inline-block h-3.5 w-2 translate-y-0.5 bg-ink motion-safe:animate-caret-blink" />
			</span>
		</div>
	);
}
