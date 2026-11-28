"use client";

import { useState } from "react";
import { UserRound } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { ProgressiveAvatarImage } from "@/components/progressive-avatar-image";
import { getAvatarColorStyle } from "@/lib/avatar-colors";
import type { AccountAvatarProps } from "./mailbox-selector-types";
import { getAccountInitial } from "./mailbox-selector-utils";

const SIZE_CLASSES: Record<NonNullable<AccountAvatarProps["size"]>, string> = {
	xs: "h-7 w-7 text-xs",
	small: "h-10 w-10 text-sm",
	large: "h-16 w-16 text-xl",
};
const ICON_CLASSES: Record<NonNullable<AccountAvatarProps["size"]>, string> = {
	xs: "h-4 w-4",
	small: "h-5 w-5",
	large: "h-7 w-7",
};

/** A mailbox or account picture, falling back to its initial on the address's colour. */
export function AccountAvatar({
	name,
	colorSeed = name,
	hasAvatar = false,
	avatarUrl = "/api/profile/avatar",
	size = "small",
	placeholder = false,
	onAvatarError,
}: AccountAvatarProps) {
	const { t } = useLanguage();
	const sizeClass = SIZE_CLASSES[size];
	const iconClass = ICON_CLASSES[size];
	const [imageFailed, setImageFailed] = useState(false);
	const [prevImage, setPrevImage] = useState({ avatarUrl, hasAvatar });
	if (avatarUrl !== prevImage.avatarUrl || hasAvatar !== prevImage.hasAvatar) {
		setPrevImage({ avatarUrl, hasAvatar });
		setImageFailed(false);
	}

	if (hasAvatar && !imageFailed) {
		return (
			<ProgressiveAvatarImage
				src={avatarUrl}
				alt={t("account.profilePicture", { name })}
				className={`${sizeClass} shrink-0 rounded-full border border-neutral-200 object-cover`}
				skipPreview={size === "small"}
				onError={() => {
					setImageFailed(true);
					onAvatarError?.();
				}}
			/>
		);
	}

	// The account name is not the mailbox identity; showing its initial first
	// makes the chip flip (D -> S). Until the mailbox loads, use a neutral icon.
	if (placeholder) {
		return (
			<div
				className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full bg-neutral-200 text-neutral-500`}
				aria-hidden="true"
			>
				<UserRound className={iconClass} />
			</div>
		);
	}

	return (
		<div
			className={`${sizeClass} flex shrink-0 items-center justify-center rounded-full bg-blue-600 font-semibold text-white`}
			style={getAvatarColorStyle(colorSeed)}
			aria-hidden="true"
		>
			{getAccountInitial(name)}
		</div>
	);
}
