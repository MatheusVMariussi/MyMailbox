import type { TranslationKey } from "@/lib/i18n/types";

/**
 * Which size warning the files call for. Through Cloudflare every attachment may become a link (5 MiB per
 * message); through Gmail only files past its larger budget do, so small ones need no warning at all.
 */
export function attachmentWarningKey(sizes: number[], cloudThresholdBytes: number, gmailThresholdBytes?: number): TranslationKey | null {
	if (gmailThresholdBytes !== undefined) {
		if (sizes.some((size) => size > gmailThresholdBytes)) return "compose.gmailWarning.will";
		return sizes.reduce((total, size) => total + size, 0) > gmailThresholdBytes ? "compose.gmailWarning.may" : null;
	}
	return sizes.some((size) => size > cloudThresholdBytes) ? "compose.cloudWarning.will" : "compose.cloudWarning.may";
}
