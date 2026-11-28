import { getServerTranslator } from "@/lib/i18n/server";
import { ConnectedAccountsSettings } from "@/components/settings/connected-accounts-settings";

export default async function ConnectedAccountsSettingsPage() {
	const t = await getServerTranslator();
	return <div className="space-y-8 py-4">
		<section className="space-y-4">
			<div>
				<h1 className="text-xl font-semibold text-neutral-900">{t("settingsPage.connectedAccounts.title")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("settingsPage.connectedAccounts.description")}</p>
			</div>
			<div className="space-y-4 rounded-3xl bg-white p-6">
				<ConnectedAccountsSettings />
			</div>
		</section>
	</div>;
}
