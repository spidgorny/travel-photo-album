import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";

process.env.THUMB_KV_URL = "";
process.env.REDIS_URL = "";
process.env.DESCRIPTION_QUEUE_URL = "";
process.env.THUMB_QUEUE_URL = "";
process.env.BULLMQ_REDIS_URL = "";
process.env.TYPESENSE_HOST = "";
process.env.TYPESENSE_URL = "";

test("missing pHash uses the cached thumbnail without rereading the original", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "media-worker-phash-"));
	const thumbPath = path.join(root, "thumbs");
	const section = { name: "phash-test", path: root, thumbPath };
	const filePath = ["photo.jpg"];
	const metadata = {
		COMPUTED: { Width: 640, Height: 480 },
		description: "Existing description",
		GPS: { latitude: 51.5, longitude: -0.1 },
	};
	const {
		buildImageMetaData,
		readStoredMetaForFile,
		writeStoredMetaForFile,
	} = await import("../lib/media/file-meta.ts");
	const { processMediaJob, mediaJobNames } = await import("../lib/media/media-worker.ts");

	try {
		await mkdir(thumbPath);
		const source = await sharp({
			create: { width: 640, height: 480, channels: 3, background: "#8a7562" },
		})
			.composite([{ input: Buffer.from('<svg width="640" height="480"><circle cx="180" cy="210" r="95" fill="#346b9a"/></svg>') }])
			.jpeg()
			.toBuffer();
		const thumbnail = await sharp(source).resize({ width: 256 }).jpeg().toBuffer();
		await writeFile(path.join(root, "photo.jpg"), source);
		await writeFile(path.join(thumbPath, "photo.jpg"), thumbnail);
		await writeStoredMetaForFile(section, filePath, metadata);
		const oldResult = await buildImageMetaData(section, filePath, {
			sourceBuffer: source,
			phashSourceBuffer: thumbnail,
			existingMeta: metadata,
		});
		assert.ok(oldResult.phash);
		await unlink(path.join(root, "photo.jpg"));

		await processMediaJob(mediaJobNames.warmSectionFile, {
			sectionId: 0,
			section,
			filePath,
		});

		assert.deepEqual(await readStoredMetaForFile(section, filePath), {
			...metadata,
			phash: oldResult.phash,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("an unreadable thumbnail falls back to hashing the original", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "media-worker-phash-"));
	const thumbPath = path.join(root, "thumbs");
	const section = { name: "phash-fallback-test", path: root, thumbPath };
	const filePath = ["photo.jpg"];
	const { buildPerceptualHashFromFile, readStoredMetaForFile, writeStoredMetaForFile } =
		await import("../lib/media/file-meta.ts");
	const { processMediaJob, mediaJobNames } = await import("../lib/media/media-worker.ts");

	try {
		await mkdir(thumbPath);
		await sharp({ create: { width: 80, height: 60, channels: 3, background: "blue" } })
			.jpeg()
			.toFile(path.join(root, "photo.jpg"));
		await writeFile(path.join(thumbPath, "photo.jpg"), "invalid image");
		await writeStoredMetaForFile(section, filePath, {
			COMPUTED: { Width: 80, Height: 60 },
			description: "Existing description",
		});
		const expected = await buildPerceptualHashFromFile(path.join(root, "photo.jpg"));
		assert.ok(expected);

		await processMediaJob(mediaJobNames.warmSectionFile, {
			sectionId: 0,
			section,
			filePath,
		});

		assert.equal((await readStoredMetaForFile(section, filePath))?.phash, expected);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
