import assert from "node:assert/strict";
import { test } from "node:test";
import {
	computeVisualFingerprint,
	readThumbnailBuffer,
	resolveVisualDate,
} from "../lib/search/visual-indexing.ts";

test("computeVisualFingerprint is deterministic and sensitive to model, date, and bytes", () => {
	const buffer = Buffer.from("thumbnail-bytes");
	const fp = computeVisualFingerprint("siglip2:model-a", "2024-02-02", buffer);
	assert.equal(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-02", Buffer.from("thumbnail-bytes")));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-b", "2024-02-02", buffer));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-03", buffer));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-02", Buffer.from("other")));
	assert.match(fp, /^[0-9a-f]{64}$/);
});

test("readThumbnailBuffer returns buffer payloads and rejects missing payloads", async () => {
	const buffer = Buffer.from([0, 1, 2, 255]);
	assert.deepEqual(
		await readThumbnailBuffer({ kind: "buffer", buffer, mimeType: "image/jpeg" }),
		buffer,
	);
	await assert.rejects(
		readThumbnailBuffer({ kind: "buffer", mimeType: "image/jpeg" }),
		/thumbnail payload missing/,
	);
});

test("resolveVisualDate prefers stored meta, then filename date, then undated", async () => {
	const section = { name: "photos", path: "/nonexistent-root" };

	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["2024", "IMG_20240202_084116.jpg"],
			meta: { date: "2023-12-31" } as never,
		}),
		"2023-12-31",
	);
	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["2024", "IMG_20240202_084116.jpg"],
			meta: null,
		}),
		"2024-02-02",
	);
	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["holiday.jpg"],
			meta: null,
		}),
		"undated",
	);
});
