import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	appendUploadChunk,
	completeUpload,
	initUpload,
	UploadHttpError,
} from "../lib/uploads/upload-service.ts";
import { readStoredMetaForFile } from "../lib/media/file-meta.ts";

test("resumable upload stages chunks, deduplicates identical content, and rejects conflicts", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "upload-test-"));
	const staging = path.join(root, "staging");
	const section = {
		name: "upload-test",
		path: path.join(root, "photos"),
		thumbPath: path.join(root, "thumbs"),
	};
	await fs.mkdir(section.path, { recursive: true });
	process.env.UPLOAD_STAGING_PATH = staging;
	process.env.UPLOAD_TOKEN = "";
	const original = Buffer.from("original-photo-bytes");
	try {
		const initiated = await initUpload({
			section,
			sectionId: 0,
			fileName: "IMG_2024.jpg",
			totalSize: original.length,
			takenAt: "2024-02-02",
		});
		assert.equal(initiated.offset, 0);
		await assert.rejects(
			appendUploadChunk({
				uploadId: initiated.uploadId,
				offset: 3,
				chunk: original.subarray(0, 4),
			}),
			(error: unknown) =>
				error instanceof UploadHttpError && error.status === 409,
		);
		const half = Math.floor(original.length / 2);
		await appendUploadChunk({
			uploadId: initiated.uploadId,
			offset: 0,
			chunk: original.subarray(0, half),
		});
		const finalChunk = await appendUploadChunk({
			uploadId: initiated.uploadId,
			offset: half,
			chunk: original.subarray(half),
		});
		assert.equal(finalChunk.complete, true);
		const completed = await completeUpload({
			uploadId: initiated.uploadId,
			section,
			sectionId: 0,
		});
		assert.equal(completed.status, 201);
		assert.equal(completed.asset.filePath, "2024/2024-02/IMG_2024.jpg");
		assert.equal(
			await fs.readFile(path.join(section.path, "2024/2024-02/IMG_2024.jpg"), "utf8"),
			original.toString(),
		);
		assert.equal(
			(await readStoredMetaForFile(section, ["2024", "2024-02", "IMG_2024.jpg"]))?.date,
			"2024-02-02",
		);

		// Same content again is idempotent.
		const duplicate = await initUpload({
			section,
			sectionId: 0,
			fileName: "IMG_2024.jpg",
			totalSize: original.length,
			takenAt: "2024-02-02",
		});
		await appendUploadChunk({
			uploadId: duplicate.uploadId,
			offset: 0,
			chunk: original,
		});
		const duplicateComplete = await completeUpload({
			uploadId: duplicate.uploadId,
			section,
			sectionId: 0,
		});
		assert.equal(duplicateComplete.duplicate, true);
		assert.equal(duplicateComplete.status, 200);

		// Different content at the same destination is rejected, never overwritten.
		const conflict = await initUpload({
			section,
			sectionId: 0,
			fileName: "IMG_2024.jpg",
			totalSize: 4,
			takenAt: "2024-02-02",
		});
		await appendUploadChunk({
			uploadId: conflict.uploadId,
			offset: 0,
			chunk: Buffer.from("diff"),
		});
		await assert.rejects(
			completeUpload({ uploadId: conflict.uploadId, section, sectionId: 0 }),
			(error: unknown) =>
				error instanceof UploadHttpError && error.status === 409,
		);
		assert.equal(
			await fs.readFile(path.join(section.path, "2024/2024-02/IMG_2024.jpg"), "utf8"),
			original.toString(),
		);
		await assert.rejects(
			initUpload({
				section,
				sectionId: 0,
				fileName: "../evil.jpg",
				totalSize: 1,
			}),
			/Invalid fileName/,
		);
	} finally {
		delete process.env.UPLOAD_STAGING_PATH;
		delete process.env.UPLOAD_TOKEN;
		await fs.rm(root, { recursive: true, force: true });
	}
});
