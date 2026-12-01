import { redirect } from "next/navigation";
import { movedCategoryPath } from "@/lib/promotions/route-utils";

/** Promotions moved under the Inbox; old links, bookmarks and installed shortcuts land on its new address. */
export default async function MovedPromotionsPage({ params }: { params: Promise<{ rest?: string[] }> }) {
	const { rest } = await params;
	redirect(movedCategoryPath("promotions", rest));
}
