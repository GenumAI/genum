import { describe, it, expect } from "vitest";
import { contentDisposition, isInlineSafe, resolveUploadContentType } from "./file-types";

describe("resolveUploadContentType", () => {
	it.each([
		["image/png", "a.png", "image/png"],
		["image/jpeg", "a.JPG", "image/jpeg"],
		["image/jpg", "a.jpeg", "image/jpeg"],
		["image/gif", "a.gif", "image/gif"],
		["image/webp", "a.webp", "image/webp"],
		["application/pdf", "doc.pdf", "application/pdf"],
		["Application/PDF; charset=binary", "doc.pdf", "application/pdf"],
	])("accepts %s %s as %s", (declared, name, expected) => {
		expect(resolveUploadContentType(declared, name)).toBe(expected);
	});

	it.each([
		["text/html", "x.png"], // allowed extension, forbidden type
		["image/png", "x.html"], // allowed type, forbidden extension
		["image/png", "x.pdf"], // both allowed, but disagree
		["image/svg+xml", "x.svg"],
		["image/png", "x.svg"],
		["application/xml", "x.xml"],
		["application/xhtml+xml", "x.xhtml"],
		["text/javascript", "x.js"],
		["application/javascript", "x.png"],
		["application/octet-stream", "x.png"],
		["image/png", "png"], // no extension
		["", "x.png"],
	])("refuses %s %s", (declared, name) => {
		expect(resolveUploadContentType(declared, name)).toBeNull();
	});
});

describe("isInlineSafe", () => {
	it("is true only for the allowed raster images and PDF", () => {
		expect(isInlineSafe("image/png")).toBe(true);
		expect(isInlineSafe("application/pdf")).toBe(true);
		expect(isInlineSafe("image/svg+xml")).toBe(false);
		expect(isInlineSafe("text/html")).toBe(false);
	});
});

describe("contentDisposition", () => {
	it("escapes quotes and encodes non-ASCII names", () => {
		expect(contentDisposition("attachment", 'a"b ü.png')).toBe(
			"attachment; filename=\"a_b _.png\"; filename*=UTF-8''a%22b%20%C3%BC.png",
		);
	});
});
