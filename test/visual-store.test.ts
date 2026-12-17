import assert from "node:assert/strict";
import { test } from "node:test";
import {
	decodeStoredVisualRecordForTesting,
	encodeStoredVisualRecordForTesting,
	type StoredVisualRecord,
} from "../lib/search/visual-store.ts";

test("visual records round-trip normalized 768-dimension vectors compactly", () => {
	const vector = Array.from({ length: 768 }, (_, index) => Math.fround(Math.sin(index / 10)));
	const record: StoredVisualRecord = {
		id: "doc-id",
		modelId: "siglip2:model-revision:runtime:digest",
		sectionName: "photos",
		filePath: "2024/trip/photo.jpg",
		date: "2024-02-02",
		fingerprint: "source-fingerprint",
		dimensions: vector.length,
		vector,
		updatedAt: "2026-12-17T10:00:00.000Z",
	};

	const encoded = encodeStoredVisualRecordForTesting(record);
	const decoded = decodeStoredVisualRecordForTesting(encoded);
	assert(decoded);
	assert.deepEqual(decoded, record);

	const parsed = JSON.parse(encoded) as Record<string, unknown>;
	assert.equal(parsed.dimensions, 768);
	assert.equal(typeof parsed.vectorF32Base64, "string");
	assert.equal("vector" in parsed, false);
	assert.equal(Buffer.from(parsed.vectorF32Base64 as string, "base64").length, 768 * 4);
	assert.equal(decodeStoredVisualRecordForTesting("not-json"), null);
});
