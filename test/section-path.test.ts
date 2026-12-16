import assert from "node:assert/strict";
import { test } from "node:test";
import { joinSectionPath } from "../lib/media/files.ts";

test("joins collection roots and ordinary nested media paths", () => {
	assert.equal(joinSectionPath("/photos"), "/photos");
	assert.equal(
		joinSectionPath("/photos", ["Japan 2024", "100% ready.jpg"]),
		"/photos/Japan 2024/100% ready.jpg",
	);
	assert.equal(joinSectionPath("thumbs", ["trip", "photo.jpg"]), "thumbs/trip/photo.jpg");
});

test("preserves Windows drive paths and NAS remapping", () => {
	const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
	assert(descriptor);
	try {
		Object.defineProperty(process, "platform", { value: "win32" });
		assert.equal(joinSectionPath("D:\\Photos", ["trip", "photo.jpg"]), "D:\\Photos/trip/photo.jpg");
		assert.equal(
			joinSectionPath("/media/nas/photo/trips", ["photo.jpg"]),
			"//192.168.1.189/photo/trips/photo.jpg",
		);
	} finally {
		Object.defineProperty(process, "platform", descriptor);
	}
});

test("rejects traversal, hidden, absolute and embedded path segments", () => {
	for (const segment of [
		"",
		".",
		"..",
		".hidden",
		"../outside",
		"inside/../../outside",
		"/etc/passwd",
		"folder/photo.jpg",
		"..\\outside",
		"C:\\outside",
		"a\0b",
	]) {
		assert.throws(() => joinSectionPath("/photos", [segment]), /Invalid/);
		assert.throws(() => joinSectionPath("/photos", ["trip", segment]), /Invalid/);
	}
});

test("rejects decoded URL traversal without decoding literal filenames again", () => {
	for (const segment of ["%2E%2E", "%2Fetc%2Fpasswd", "..%2Foutside"]) {
		assert.throws(() => joinSectionPath("/photos", [decodeURIComponent(segment)]), /Invalid/);
	}
	assert.equal(joinSectionPath("/photos", ["%2F.jpg"]), "/photos/%2F.jpg");
});

test("rejects missing roots and malformed path arrays", () => {
	assert.throws(() => joinSectionPath("", []), /Invalid/);
	// @ts-expect-error Invalid input must be rejected at runtime.
	assert.throws(() => joinSectionPath("/photos", null), /Invalid/);
	// @ts-expect-error Invalid input must be rejected at runtime.
	assert.throws(() => joinSectionPath("/photos", [undefined]), /Invalid/);
});
