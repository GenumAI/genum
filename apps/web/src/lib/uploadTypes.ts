/**
 * The file types a project may upload. A deliberate copy of the server's allow-list in
 * `apps/core/src/services/file-types.ts`: a picker that offers a file the server refuses
 * only turns into an error after the upload. Keep the two in step.
 */
const ALLOWED_BY_EXTENSION: Record<string, string> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".gif": "image/gif",
	".webp": "image/webp",
	".pdf": "application/pdf",
};

const DECLARED_ALIASES: Record<string, string> = {
	"image/jpeg": "image/jpeg",
	"image/jpg": "image/jpeg",
	"image/pjpeg": "image/jpeg",
	"image/png": "image/png",
	"image/gif": "image/gif",
	"image/webp": "image/webp",
	"application/pdf": "application/pdf",
};

/** For `<input type="file" accept>`: the canonical types plus their extensions. */
export const UPLOAD_ACCEPT = [
	...new Set(Object.values(ALLOWED_BY_EXTENSION)),
	...Object.keys(ALLOWED_BY_EXTENSION),
].join(",");

export const UPLOAD_TYPES_MESSAGE = "Only JPEG, PNG, GIF, WebP images and PDF files are allowed";

/** Same rule as the server: the declared type and the extension must name the same entry. */
export function isAllowedUpload(file: Pick<File, "name" | "type">): boolean {
	const dot = file.name.lastIndexOf(".");
	const byExtension =
		dot >= 0 ? ALLOWED_BY_EXTENSION[file.name.slice(dot).toLowerCase()] : undefined;
	const byDeclared = DECLARED_ALIASES[file.type.split(";")[0].trim().toLowerCase()];
	return Boolean(byExtension && byDeclared && byExtension === byDeclared);
}
