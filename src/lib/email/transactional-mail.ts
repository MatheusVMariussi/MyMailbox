/**
 * Recognises the mail of the Transactions category: orders, payments and deliveries. Account notices,
 * sign-in codes and security alerts are left out on purpose (they belong in the main inbox), and so are
 * offers that merely mention an order. Pure and bounded, so intake, the Gmail import and the backfill can
 * all call it on stored or freshly parsed mail.
 *
 * Two sources, the first that answers wins:
 * - schema.org markup that stores and carriers embed for mail clients (Order, ParcelDelivery, Invoice), as
 *   JSON-LD or microdata. Precise, and decides even when the subject reads like an offer.
 * - The subject, in Portuguese and English. An offer marker (a percentage, a coupon, a discount, "aproveite")
 *   vetoes it, because promotions often talk about orders ("Cupom no seu primeiro pedido").
 */

export type TransactionalKind = "order" | "payment" | "delivery";
export type TransactionalVerdict = { kind: TransactionalKind; source: "markup" | "subject" };

/** Characters of the HTML body searched for markup: stores put it in the head or at the top of the body. */
export const TRANSACTIONAL_HTML_CHARS = 200_000;
const MAX_SUBJECT_CHARS = 300;
const MAX_JSON_LD_CHARS = 50_000;

const MARKUP_KINDS: ReadonlyArray<[string, TransactionalKind]> = [["ParcelDelivery", "delivery"], ["Invoice", "payment"], ["Order", "order"]];
const JSON_LD_TYPE = /"@type"\s*:\s*"(?:https?:\/\/schema\.org\/)?(ParcelDelivery|Invoice|Order)"/g;
const MICRODATA_TYPE = /itemtype\s*=\s*["']https?:\/\/schema\.org\/(ParcelDelivery|Invoice|Order)["']/gi;

/** Offer markers: any of them in the subject means the subject alone does not prove a transaction. */
const OFFER = /\d\s*%|\b(?:cupom|cupons|desconto|descontos|oferta|ofertas|promocao|promocoes|promo|liquida\w*|imperdive\w*|aproveite|ganhe|black friday|frete gratis|faca seu pedido|carrinho|esqueceu|finalize|coupon|discount|sale|deal|deals|off|free shipping|order now|shop now|cart|left something)\b/;

const DELIVERY: readonly RegExp[] = [
	/\b(?:em transporte|em transito|saiu para entrega|em rota de entrega|objeto postado|codigo de rastreio|rastreio|rastreamento)\b/,
	/\b(?:pedido|encomenda|pacote|compra|objeto)s?\b.{0,30}?\b(?:enviad|despachad|postad|entregue|a caminho|chegou|esta chegando)/,
	/\bentrega\b.{0,30}?\b(?:realizad|confirmad|prevista|agendad|concluid|atrasad|efetuad)/,
	/\b(?:out for delivery|in transit|tracking number|has shipped|have shipped|has been shipped|was delivered|been delivered|on its way)\b/,
	/^delivered\b/,
	/\b(?:package|parcel|shipment|order)\b.{0,30}?\b(?:shipped|delivered|dispatched|arriving)\b/,
];

/** A token that carries a digit: an order, invoice or tracking number, never a word like "notifications". */
const ID = "[a-z0-9-]*\\d[a-z0-9-]*";

/** Billing words name a payment only with a state, a number or "your": newsletters of billing software mention them too. */
const PAYMENT: readonly RegExp[] = [
	/\bpagamento\b.{0,30}?\b(?:confirmad|aprovad|recebid|realizad|efetuad|processad|identificad|recusad|estornad|agendad|concluid)/,
	/\b(?:recebemos|confirmamos|identificamos)\s+(?:o\s+|a\s+)?(?:seu\s+|sua\s+)?pagamento\b/,
	/\bpix\b.{0,40}?\b(?:recebid|enviad|realizad|efetuad|agendad|confirmad)/,
	/\b(?:transferencia|ted)\b.{0,30}?\b(?:recebid|enviad|realizad|efetuad|agendad|confirmad)/,
	/\bcobranca\b.{0,30}?\b(?:realizad|efetuad|aprovad|confirmad|recusad|gerad)/,
	/\b(?:comprovante|recibo)\s+d[aoe]s?\b|\bseu\s+(?:comprovante|recibo)\b/,
	/\b(?:sua|nova)\s+fatura\b|\bfatura\b.{0,30}?\b(?:disponivel|fechad|pag[ao]|venc|chegou|emitid|gerad|em aberto|atrasad)/,
	/\b(?:seu|novo)\s+boleto\b|\bboleto\b.{0,30}?\b(?:disponivel|pag[ao]|venc|emitid|gerad|registrad|compensad)/,
	/\b(?:sua|nova)\s+nota fiscal\b|\bnota fiscal\b(?:\s+eletronica)?\s*(?:#|n[º°.o]\.?|numero|num\.?)\s*\d|\bnota fiscal\b.{0,30}?\b(?:emitid|disponivel|autorizad)/,
	/\bnfs?-?e\b\s*(?:#|n[º°.o]\.?|numero|num\.?)?\s*\d|\bnfs?-?e\b.{0,30}?\b(?:emitid|disponivel|autorizad)/,
	/\b(?:seu\s+reembolso|reembolso\b.{0,30}?\b(?:realizad|efetuad|aprovad|processad|confirmad|concluid|creditad))|\bestorno\b.{0,30}?\b(?:realizad|efetuad|aprovad|processad|confirmad|concluid|creditad)/,
	/\bpayment\b.{0,30}?\b(?:received|confirmed|successful|processed|failed|declined|complete|completed)\b/,
	/\b(?:your|payment|order|purchase)\s+receipt\b|\breceipt\s+(?:for|from)\b/,
	new RegExp(`\\binvoice\\s*(?:#|no\\.|number)?\\s*${ID}|\\b(?:your|new)\\s+invoice\\b(?:\\s+(?:from|for|is|was|has)\\b|$)|\\binvoice\\b.{0,30}?\\b(?:paid|due|available|attached)\\b`),
	/\byour refund\b|\brefund\b.{0,30}?\b(?:processed|issued|approved|completed|initiated)\b/,
];

const ORDER: readonly RegExp[] = [
	new RegExp(`\\bpedido\\s*(?:#\\s*[a-z0-9-]{3,}|(?:n[º°.o]\\.?|numero|num\\.?)\\s*${ID})`),
	/\bpedido\s+[a-z0-9-]*\d[a-z0-9-]{3,}/,
	/\bpedido\b.{0,40}?\b(?:confirmad|recebid|aprovad|realizad|registrad|efetuad|faturad|pago|concluid|cancelad|em separacao|em preparacao)/,
	/\b(?:recebemos|confirmamos)\s+(?:o\s+|a\s+)?(?:seu\s+|sua\s+)?(?:pedido|compra)\b/,
	/\bconfirmacao\s+d[aoe]s?\s+(?:seu\s+|sua\s+)?(?:pedido|compra)\b/,
	/\bcompra\b.{0,30}?\b(?:aprovad|confirmad|realizad|concluid|efetuad)/,
	new RegExp(`\\border\\s*(?:#\\s*[a-z0-9-]{3,}|(?:no\\.|number|num\\.?)\\s*${ID})`),
	/\border\b.{0,30}?\b(?:confirmed|confirmation|received|placed|processed|complete|completed|cancell?ed)\b/,
	/\b(?:thanks|thank you) for (?:your )?(?:order|purchase)\b/,
];

function normalizeSubject(subject: string): string {
	return subject.slice(0, MAX_SUBJECT_CHARS).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function strongestKind(found: Iterable<string>): TransactionalKind | null {
	const types = new Set(found);
	for (const [type, kind] of MARKUP_KINDS) if (types.has(type)) return kind;
	return null;
}

/** JSON-LD blocks found with indexOf (a regex over hostile HTML can go quadratic), then their `@type`s. */
function jsonLdTypes(html: string): string[] {
	const types: string[] = [];
	let from = 0;
	for (;;) {
		const marker = html.indexOf("application/ld+json", from);
		if (marker < 0) return types;
		const open = html.indexOf(">", marker);
		if (open < 0) return types;
		const close = html.indexOf("</script", open);
		const block = html.slice(open + 1, close < 0 ? Math.min(html.length, open + 1 + MAX_JSON_LD_CHARS) : Math.min(close, open + 1 + MAX_JSON_LD_CHARS));
		for (const match of block.matchAll(JSON_LD_TYPE)) types.push(match[1]);
		if (close < 0) return types;
		from = close + 1;
	}
}

function markupKind(html: string): TransactionalKind | null {
	const head = html.slice(0, TRANSACTIONAL_HTML_CHARS);
	return strongestKind([...jsonLdTypes(head), ...[...head.matchAll(MICRODATA_TYPE)].map((match) => match[1])]);
}

function subjectKind(subject: string): TransactionalKind | null {
	const text = normalizeSubject(subject);
	if (!text || OFFER.test(text)) return null;
	if (DELIVERY.some((pattern) => pattern.test(text))) return "delivery";
	if (PAYMENT.some((pattern) => pattern.test(text))) return "payment";
	if (ORDER.some((pattern) => pattern.test(text))) return "order";
	return null;
}

/** The transaction a message is about, or null for anything else. Never throws. */
export function detectTransactionalMail(input: { subject: string | null | undefined; html: string | null | undefined }): TransactionalVerdict | null {
	const fromMarkup = input.html ? markupKind(input.html) : null;
	if (fromMarkup) return { kind: fromMarkup, source: "markup" };
	const fromSubject = input.subject ? subjectKind(input.subject) : null;
	return fromSubject ? { kind: fromSubject, source: "subject" } : null;
}
