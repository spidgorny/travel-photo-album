import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	buildMediaResponse,
	parseRangeHeader,
} from "../lib/media/media-stream.ts";

test("parseRangeHeader parses byte ranges", () => {
	assert.equal(parseRangeHeader(null, 100), null);
	assert.deepEqual(parseRangeHeader("bytes=0-9", 100), { start: 0, end: 9 });
	assert.deepEqual(parseRangeHeader("bytes=10-", 100), { start: 10, end: 99 });
	assert.deepEqual(parseRangeHeader("bytes=-10", 100), { start: 90, end: 99 });
	assert.deepEqual(parseRangeHeader("bytes=50-500", 100), { start: 50, end: 99 });
	assert.equal(parseRangeHeader("bytes=100-", 100), "invalid");
	assert.equal(parseRangeHeader("bytes=5-2", 100), "invalid");
	assert.equal(parseRangeHeader("bytes=0-1,4-5", 100), "invalid");
	assert.equal(parseRangeHeader("items=0-1", 100), "invalid");
});

test("buildMediaResponse streams video with range support", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "media-stream-"));
	const file = path.join(dir, "clip.mp4");
	await fs.writeFile(file, Buffer.from("0123456789"));
	try {
		const full = await buildMediaResponse(new Request("http://localhost/clip.mp4"), file);
		assert.equal(full.status, 200);
		assert.equal(full.headers.get("content-type"), "video/mp4");
		assert.equal(full.headers.get("accept-ranges"), "bytes");
		assert.equal(full.headers.get("content-length"), "10");
		assert.equal(await full.text(), "0123456789");

		const partial = await buildMediaResponse(
			new Request("http://localhost/clip.mp4", {
				headers: { Range: "bytes=2-5" },
			}),
			file,
		);
		assert.equal(partial.status, 206);
		assert.equal(partial.headers.get("content-range"), "bytes 2-5/10");
		assert.equal(partial.headers.get("content-length"), "4");
		assert.equal(await partial.text(), "2345");

		const suffix = await buildMediaResponse(
			new Request("http://localhost/clip.mp4", {
				headers: { Range: "bytes=-3" },
			}),
			file,
		);
		assert.equal(suffix.status, 206);
		assert.equal(suffix.headers.get("content-range"), "bytes 7-9/10");
		assert.equal(await suffix.text(), "789");

		const invalid = await buildMediaResponse(
			new Request("http://localhost/clip.mp4", {
				headers: { Range: "bytes=20-30" },
			}),
			file,
		);
		assert.equal(invalid.status, 416);
		assert.equal(invalid.headers.get("content-range"), "bytes */10");

		const etag = full.headers.get("etag");
		assert.ok(etag);
		const notModified = await buildMediaResponse(
			new Request("http://localhost/clip.mp4", {
				headers: { "If-None-Match": etag },
			}),
			file,
		);
		assert.equal(notModified.status, 304);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});
