/** Date of the last change to the policy text in the catalogs; bump it with every wording change. */
export const PRIVACY_POLICY_UPDATED = "2026-11-30";

export const GOOGLE_USER_DATA_POLICY_URL = "https://developers.google.com/terms/api-services-user-data-policy";
export const GOOGLE_PERMISSIONS_URL = "https://myaccount.google.com/permissions";

export type TemplatePart = { kind: "text"; text: string } | { kind: "slot"; name: string };

/**
 * Splits a translated sentence around the `{name}` placeholders left after interpolation, so a
 * component can put a link where the catalog placed `{name}`.
 */
export function splitTemplate(text: string): TemplatePart[] {
	const parts: TemplatePart[] = [];
	let last = 0;
	for (const match of text.matchAll(/\{(\w+)\}/g)) {
		const start = match.index ?? 0;
		if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
		parts.push({ kind: "slot", name: match[1] });
		last = start + match[0].length;
	}
	if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
	return parts;
}

/** The policy date in the reader's language, read as a calendar day (no time-zone shift). */
export function formatPolicyDate(locale: string, isoDay: string = PRIVACY_POLICY_UPDATED): string {
	return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${isoDay}T00:00:00Z`));
}
