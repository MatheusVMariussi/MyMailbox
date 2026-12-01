/**
 * Errors the sync engine understands from any provider (provider-types.d.ts): a refused API call, a change
 * position the provider no longer keeps, a grant it no longer accepts, and an installation not set up for it.
 */

/** A provider API call that failed. Rate limits and server errors may pass on a retry. */
export class ProviderApiError extends Error {
	constructor(readonly status: number, readonly reason: string | null, message: string) {
		super(message);
		this.name = "ProviderApiError";
	}

	get retryable(): boolean {
		return this.status === 429 || this.status >= 500;
	}
}

/** The stored change position is older than the provider keeps: only a full reconcile can catch up. */
export class ChangePositionExpiredError extends Error {
	constructor(message = "The provider no longer has changes from this position") {
		super(message);
		this.name = "ChangePositionExpiredError";
	}
}

/** The provider refused the refresh token (revoked, expired, password changed): the user must connect again. */
export class ReauthRequiredError extends Error {
	constructor(message = "Google no longer accepts this connection") {
		super(message);
		this.name = "ReauthRequiredError";
	}
}

/** The installation has no OAuth client or token key for the provider yet: a setup step, not a failure. */
export class ConnectionsNotConfiguredError extends Error {
	constructor(message = "Connecting Gmail is not set up on this installation") {
		super(message);
		this.name = "ConnectionsNotConfiguredError";
	}
}
