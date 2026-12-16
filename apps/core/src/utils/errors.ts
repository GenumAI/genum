export class HttpError extends Error {
	public readonly statusCode: number;

	constructor(statusCode: number, message: string) {
		super(message);
		this.name = "HttpError";
		this.statusCode = statusCode;
	}
}

/**
 * Marks an error whose message is meant for the caller even when it is answered as a 5xx
 * (an AI provider's own error about the caller's key or request, a "retry" instruction).
 * In production the error handler hides the message of every unmarked 5xx. The status
 * code is not touched. Returns the same object, so `throw exposeError(error)` works.
 */
export function exposeError<T>(error: T): T {
	if (error && typeof error === "object") {
		(error as { expose?: boolean }).expose = true;
	}
	return error;
}

export function isExposedError(error: unknown): boolean {
	return !!error && typeof error === "object" && (error as { expose?: unknown }).expose === true;
}
