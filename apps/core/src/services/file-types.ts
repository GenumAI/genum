import path from "node:path";

/**
 * The file types a project may upload: raster images and PDF -- what the model providers
 * accept as input. Anything a browser could execute when it opens the file (HTML, SVG,
 * XML, XHTML, JavaScript) is deliberately not on the list.
 *
 * Both the declared content type and the extension must name the same entry, and the
 * object is stored with the canonical type from this table, never the client's string.
 */
const ALLOWED_BY_EXTENSION: Record<string, string> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".gif": "image/gif",
	".webp": "image/webp",
	".pdf": "application/pdf",
};

/** Declared content types accepted for each canonical type (aliases browsers send). */
const DECLARED_ALIASES: Record<string, string> = {
	"image/jpeg": "image/jpeg",
	"image/jpg": "image/jpeg",
	"image/pjpeg": "image/jpeg",
	"image/png": "image/png",
	"image/gif": "image/gif",
	"image/webp": "image/webp",
	"application/pdf": "application/pdf",
};

const INLINE_SAFE = new Set(Object.values(ALLOWED_BY_EXTENSION));

export const ALLOWED_UPLOAD_DESCRIPTION = "JPEG, PNG, GIF, WebP images and PDF files";

/**
 * The canonical content type to store for an upload, or null when the declared type and
 * the extension are not both on the allow-list or disagree.
 */
export function resolveUploadContentType(declared: string, fileName: string): string | null {
	const byExtension = ALLOWED_BY_EXTENSION[path.extname(fileName).toLowerCase()];
	const byDeclared = DECLARED_ALIASES[declared.split(";")[0].trim().toLowerCase()];
	if (!byExtension || !byDeclared || byExtension !== byDeclared) return null;
	return byExtension;
}

/** True for a stored type that a browser may display inline (raster image or PDF). */
export function isInlineSafe(contentType: string): boolean {
	return INLINE_SAFE.has(contentType);
}

/**
 * A Content-Disposition value with the file name escaped: an ASCII fallback in `filename`
 * and the exact name, RFC 5987-encoded, in `filename*`.
 */
export function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
	const fallback = fileName.replace(/[^\x20-\x7e]|["\\%]/g, "_");
	const encoded = encodeURIComponent(fileName).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
