import assert from "node:assert/strict";
import test from "node:test";
import { detectTransactionalMail, TRANSACTIONAL_HTML_CHARS } from "../src/lib/email/transactional-mail.ts";

const kindOf = (subject, html) => detectTransactionalMail({ subject, html })?.kind ?? null;

test("orders, payments and deliveries are recognised from the subject, in Portuguese and English", () => {
	const cases = [
		// From real mail.
		["Em transporte", "delivery"],
		["✅ Pagamento Confirmado - Pedido #8YWCHWZ - Curso", "payment"],
		// Orders.
		["Pedido #8YWCHWZ", "order"],
		["Seu pedido nº 123456 foi recebido", "order"],
		["Pedido 4519283 confirmado", "order"],
		["Recebemos o seu pedido", "order"],
		["Confirmação do pedido", "order"],
		["Sua compra foi aprovada!", "order"],
		["Compra confirmada na Loja X", "order"],
		["Your order #A1B2-3C4 is confirmed", "order"],
		["Order confirmation", "order"],
		["Thanks for your purchase", "order"],
		// Payments.
		["Recebemos seu pagamento", "payment"],
		["Pagamento aprovado", "payment"],
		["Seu Pix de R$ 50,00 foi recebido", "payment"],
		["Comprovante de transferência", "payment"],
		["Sua fatura de dezembro chegou", "payment"],
		["Boleto disponível para pagamento", "payment"],
		["Nota Fiscal Eletrônica nº 1234", "payment"],
		["NF-e emitida", "payment"],
		["Seu reembolso foi processado", "payment"],
		["Payment received", "payment"],
		["Your receipt from Acme", "payment"],
		["Invoice #2024-0012", "payment"],
		["Your invoice from Acme is available", "payment"],
		["Fatura disponível", "payment"],
		["Seu boleto vence amanhã", "payment"],
		["Sua nota fiscal foi emitida", "payment"],
		["Your refund has been processed", "payment"],
		["Order No. 5512 confirmed", "order"],
		["Pedido n. 98765", "order"],
		// Deliveries.
		["Seu pedido saiu para entrega", "delivery"],
		["Seu pedido foi enviado", "delivery"],
		["Sua encomenda está a caminho", "delivery"],
		["Objeto postado", "delivery"],
		["Código de rastreio do seu pedido", "delivery"],
		["Entrega realizada com sucesso", "delivery"],
		["Your package is out for delivery", "delivery"],
		["Your order has shipped", "delivery"],
		["Delivered: your Amazon package", "delivery"],
	];
	for (const [subject, kind] of cases) assert.equal(kindOf(subject), kind, subject);
});

test("offers, account notices, codes and everyday mail stay out", () => {
	const subjects = [
		// From real mail.
		"🛒 Até 50% OFF para equipar sua cozinha!",
		"Atualizamos os termos de uso de nosso site! 📢",
		"Seu acesso ao KairosFit 🔥",
		"🔑 Seus dados de acesso",
		"Access Your MinIO AIStor Free License",
		"Professores Homenageados_Escola Politécnica",
		"Fwd: Certificado Digital.",
		// Offers that talk about orders or payments.
		"Faça seu pedido e ganhe frete grátis",
		"Pedido realizado? Aproveite 10% OFF na próxima compra",
		"Cupom de 15% no seu primeiro pedido",
		"Black Friday: pague no boleto com desconto",
		"Order now and get 20% off",
		// Codes, security and account mail belong in the main inbox.
		"Seu código de verificação é 482913",
		"Alerta de segurança: novo acesso à sua conta",
		"Redefinição de senha",
		"Your verification code",
		"New sign-in to your account",
		// Words that only look like order ids or billing.
		"Manage your order notifications",
		"Seu pedido novamente disponível? Veja",
		"Pedido normal ou expresso: qual escolher",
		"Webinar: Invoice automation tips",
		"Your invoice template is ready: 5 tips",
		"Como emitir nota fiscal para clientes",
		"Tudo sobre NF-e em 2027",
		"Recibo, boleto ou Pix: qual aceitar?",
		"Refund policy update",
		// Abandoned carts.
		"Seu carrinho está esperando: finalize seu pedido",
		"Esqueceu algo? Seu pedido ainda não foi finalizado",
		"You left something in your cart",
		// Ordinary words that are not transactions.
		"Pedido de orçamento para a reforma",
		"Reunião amanhã",
		"",
	];
	for (const subject of subjects) assert.equal(kindOf(subject), null, subject);
	assert.equal(detectTransactionalMail({ subject: null, html: null }), null);
});

test("schema.org markup decides even when the subject says nothing, and beats an offer in the subject", () => {
	const jsonLd = (type) => `<html><head><script type="application/ld+json">{"@context":"http://schema.org","@type":"${type}","orderNumber":"123"}</script></head><body>Olá</body></html>`;
	assert.deepEqual(detectTransactionalMail({ subject: "Olá, Matheus", html: jsonLd("Order") }), { kind: "order", source: "markup" });
	assert.equal(kindOf("Novidades", jsonLd("ParcelDelivery")), "delivery");
	assert.equal(kindOf("Novidades", jsonLd("Invoice")), "payment");
	assert.equal(kindOf("Ganhe 10% OFF na próxima compra", jsonLd("Order")), "order");
	// Nested and listed types, and the full schema.org URL.
	assert.equal(kindOf("Hi", '<script type="application/ld+json">[{"@type":"Person"},{"@type":"http://schema.org/ParcelDelivery"}]</script>'), "delivery");
	// Microdata.
	assert.equal(kindOf("Hi", '<div itemscope itemtype="https://schema.org/Order"><span itemprop="orderNumber">9</span></div>'), "order");
	// Offer markup is not a transaction.
	assert.equal(kindOf("Hi", jsonLd("DiscountOffer")), null);
	assert.equal(kindOf("Hi", "<p>@type Order</p>"), null);
});

test("subject matches report their source, and only the first part of a huge body is read", () => {
	assert.deepEqual(detectTransactionalMail({ subject: "Pagamento aprovado", html: null }), { kind: "payment", source: "subject" });
	const late = `${"x".repeat(TRANSACTIONAL_HTML_CHARS)}<script type="application/ld+json">{"@type":"Order"}</script>`;
	assert.equal(kindOf("Hi", late), null);
});
