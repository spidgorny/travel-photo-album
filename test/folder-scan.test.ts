import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { PathLike, StatOptions } from "node:fs";
import fs from "node:fs/promises";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Queue, QueueEvents, Worker } from "bullmq";
import { Redis } from "ioredis";

test("scans only a safe subtree, deduplicates active scans, and tracks processes", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "photo-scan-test-"));
	const listener = createServer().listen(0, "127.0.0.1");
	await once(listener, "listening");
	const address = listener.address();
	assert(address && typeof address !== "string");
	const port = address.port;
	await new Promise<void>((resolve, reject) =>
		listener.close((error) => (error ? reject(error) : resolve())),
	);
	const redis = spawn(
		"redis-server",
		[
			"--port",
			String(port),
			"--bind",
			"127.0.0.1",
			"--save",
			"",
			"--appendonly",
			"no",
		],
		{ stdio: "ignore" },
	);
	const originalCwd = process.cwd();
	let client: Redis | undefined;
	let scans: Queue | undefined;
	let media: Queue | undefined;
	let worker: Worker | undefined;
	let events: QueueEvents | undefined;
	let release = () => {};
	let cleanup: (() => Promise<unknown>) | undefined;

	try {
		process.chdir(root);
		const url = `redis://127.0.0.1:${port}`;
		process.env.THUMB_QUEUE_URL = url;
		process.env.BULLMQ_REDIS_URL = url;
		process.env.DESCRIPTION_QUEUE_URL = url;
		process.env.THUMB_KV_URL = url;
		process.env.KV_METADATA_VERSION = "2";
		process.env.THUMB_QUEUE_PREFIX = `scan-test-${process.pid}`;
		process.env.DESCRIPTION_QUEUE_PREFIX = process.env.THUMB_QUEUE_PREFIX;
		process.env.SIGLIP_URL = "http://127.0.0.1:9";
		await mkdir(path.join(root, "01"));
		await mkdir(path.join(root, "02", "nested"), { recursive: true });
		await mkdir(path.join(root, "03"));
		await writeFile(path.join(root, "02", "one.jpg"), "image");
		await fs.utimes(path.join(root, "02", "one.jpg"), new Date("2001-02-03T04:05:06Z"), new Date("2001-02-03T04:05:06Z"));
		await writeFile(path.join(root, "02", "nested", "two.mp4"), "video");
		await writeFile(path.join(root, "02", ".hidden.jpg"), "hidden");
		await writeFile(path.join(root, "02", "note.txt"), "not media");
		await symlink(path.join(root, "03"), path.join(root, "02", "link"));
		const section = { name: "test", path: root, from: "02", till: "03" };

		const { validateScanFolder } = await import("../lib/media/scan-path.ts");
		await validateScanFolder(section, ["02", "nested"]);
		await assert.rejects(validateScanFolder(section, ["01"]), /outside/);
		await assert.rejects(validateScanFolder(section, [".."]), /Invalid/);
		await assert.rejects(
			validateScanFolder(section, ["02", "link"]),
			/symlinks/,
		);
		await assert.rejects(
			validateScanFolder({ ...section, path: path.join(root, "missing") }, []),
		);

		const { scanCollection } =
			await import("../scripts/enqueue-collection-scan.ts");
		const { createScanProcessor } =
			await import("../lib/media/scan-processor.ts");
		const { enqueueFolderScan, closeScanQueue, getScanRecords } =
			await import("../lib/media/scan-queue.ts");
		const { closeThumbKvClient, getThumbSectionRegistryKey, getThumbVariantRegistryKey, getStoredThumb, hasStoredSectionThumb, storeDimensions, storeThumb } =
			await import("../lib/media/thumb-store.ts");
		const {
			readStoredMetaDirectory,
			readStoredMetaForFile,
			writeStoredFaceDataForFile,
			writeStoredMetaForFile,
		} = await import("../lib/media/file-meta.ts");
		const { compareAndSetMetaBlobs } = await import("../lib/media/meta-cas.ts");
		const { getLegacyMetadataDirectoryKeys, getV2MetadataDirectoryKey, getV2MetadataFileKey, migrateLegacyMetadataDirectory } =
			await import("../lib/media/metadata-dao.ts");
		const { inspectDirectoryMetaEntries } = await import("../lib/system/storage-info.ts");
		const { getEnsureSectionThumbVariant } =
			await import("../lib/media/media-worker.ts");
		const { storeFolderListing, readStoredFolderListing } =
			await import("../lib/media/folder-store.ts");
		const { getFilteredFiles, getFilesWithOptionalDates } =
			await import("../lib/media/files.ts");
		const { createProcessReporter, getTrackedProcesses, closeProcessRegistry } =
			await import("../lib/system/process-registry.ts");
		cleanup = async () =>
			Promise.allSettled([
				closeScanQueue(),
				closeThumbKvClient(),
				closeProcessRegistry(),
			]);
		const connection = { host: "127.0.0.1", port, maxRetriesPerRequest: null };
		const prefix = process.env.THUMB_QUEUE_PREFIX;
		scans = new Queue("folder-scans", {
			connection,
			prefix,
			defaultJobOptions: {
				removeOnComplete: 100,
				removeOnFail: 100,
				keepLogs: 100,
				attempts: 3,
				backoff: { type: "fixed", delay: 1 },
			},
		});
		media = new Queue("thumb-jobs", { connection, prefix });
		events = new QueueEvents("folder-scans", { connection, prefix });
		client = new Redis(url);
		await Promise.all([
			scans.waitUntilReady(),
			media.waitUntilReady(),
			events.waitUntilReady(),
		]);
		await client.set("unrelated-existing-data", "keep");
		const variantPath = ["02", "one.jpg"];
		assert.equal(await storeThumb(section.name, variantPath, {
			buffer: Buffer.from("thumb"), mimeType: "image/jpeg", width: 10, height: 20,
		}, "w42-jpeg"), true);
		await storeDimensions(section.name, variantPath, { width: 10, height: 20 }, "w84-jpeg");
		assert.deepEqual(
			(await client.smembers(getThumbVariantRegistryKey(section.name, variantPath))).sort(),
			["w42-jpeg", "w84-jpeg"],
		);
		assert.deepEqual(await client.smembers(getThumbSectionRegistryKey(section.name)), ["02/one.jpg"]);
		assert.equal((await getStoredThumb(section.name, variantPath, "w42-jpeg"))?.buffer.toString(), "thumb");
		const emptySection = { name: "empty", path: path.join(root, "03") };
		await storeFolderListing(
			emptySection,
			[],
			[{ name: "old", isDirectory: () => true }],
			{ strict: true },
		);
		await assert.rejects(
			scanCollection({
				collectionInput: "empty",
				sectionOverride: emptySection,
				sectionIdOverride: 0,
			}),
			/unexpectedly empty/,
		);
		assert.equal(
			(await readStoredFolderListing(emptySection, []))?.[0]?.path,
			"old",
		);

		const reporter = await createProcessReporter("warmup", "isolated-test");
		let tracked = await getTrackedProcesses();
		const trackedId = tracked.find(
			(record) => record.label === "isolated-test",
		)?.id;
		assert(trackedId);
		assert.equal(
			tracked.find((record) => record.id === trackedId)?.state,
			"running",
		);
		await client.del(`${prefix}:processes:v1:heartbeat:${trackedId}`);
		tracked = await getTrackedProcesses();
		assert.equal(
			tracked.find((record) => record.id === trackedId)?.state,
			"unavailable",
		);
		for (let index = 0; index < 150; index++)
			reporter.note(`progress ${index}`);
		await reporter.finish("completed", "discovery only");
		tracked = await getTrackedProcesses();
		assert.equal(
			tracked.find((record) => record.id === trackedId)?.state,
			"completed",
		);
		assert.equal(
			tracked.find((record) => record.id === trackedId)?.logs.length,
			20,
		);
		assert.match(
			tracked.find((record) => record.id === trackedId)?.logs.at(-2) ?? "",
			/progress 149$/,
		);
		assert.match(
			tracked.find((record) => record.id === trackedId)?.message ?? "",
			/discovery/,
		);

		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let retryAttempts = 0;
		const processJob = createScanProcessor((options) => {
			if (options.collectionInput === "retry" && retryAttempts++ === 0) {
				throw new Error("temporary failure");
			}
			return scanCollection({
				...options,
				sectionOverride: section,
				sectionIdOverride: 0,
				force: true,
			});
		});
		worker = new Worker(
			"folder-scans",
			async (job) => {
				await gate;
				return processJob(job);
			},
			{ connection, prefix },
		);
		await worker.waitUntilReady();
		const [first, duplicate] = await Promise.all([
			enqueueFolderScan(scans, { section: "test", folder: ["02"] }),
			enqueueFolderScan(scans, { section: "test", folder: ["02"] }),
		]);
		assert.equal(first.id, duplicate.id);
		assert.notEqual(first.duplicate, duplicate.duplicate);
		const job = await scans.getJob(first.id);
		assert(job);
		release();
		const result = await job.waitUntilFinished(events, 10_000);
		assert.deepEqual(result, {
			directories: 2,
			files: 3,
			inaccessibleDirectories: 0,
			enqueued: 2,
			skipped: 1,
		});
		assert.equal((await media.getJobCounts("waiting")).waiting, 2);
		const cachedPhoto = (await readStoredFolderListing(section, ["02"]))?.find((entry) => entry.path === "one.jpg");
		const photoStats = await fs.lstat(path.join(root, "02", "one.jpg"));
		assert.equal(cachedPhoto?.stats.ctime?.getTime(), photoStats.ctime.getTime());
		assert.equal(cachedPhoto?.stats.mtime?.getTime(), photoStats.mtime.getTime());
		assert.equal(
			(await getFilesWithOptionalDates(section, ["02"], { kvOnly: true }))?.find((entry) => entry.path === "one.jpg")?.date?.getTime(),
			photoStats.ctime.getTime(),
		);
		await storeFolderListing(
			section,
			["mtime-only"],
			[{ name: "photo.jpg", isDirectory: () => false, mtime: new Date("2001-02-03T04:05:06Z") }],
			{ strict: true },
		);
		assert.equal(
			(await getFilesWithOptionalDates(section, ["mtime-only"], { kvOnly: true }))?.[0]?.date?.toISOString(),
			"2001-02-03T04:05:06.000Z",
		);
		const rootListing = await getFilteredFiles(section, []);
		assert.deepEqual(rootListing?.map((entry) => entry.path), ["02", "03"]);
		assert.equal(
			(await getScanRecords(scans)).find((scan) => scan.id === first.id)?.state,
			"completed",
		);
		assert.equal(await client.get("unrelated-existing-data"), "keep");
		assert.match(
			(await scans.getJobLogs(first.id)).logs.at(-1) ?? "",
			/downstream jobs may still be running/,
		);
		const invalidJob = await scans.add(
			"scan",
			{ section: "test", folder: [".."] },
			{ attempts: 1 },
		);
		await assert.rejects(
			invalidJob.waitUntilFinished(events, 10_000),
			/Invalid folder path/,
		);
		assert.equal(await client.get("unrelated-existing-data"), "keep");
		const retry = await enqueueFolderScan(scans, {
			section: "retry",
			folder: ["02"],
		});
		const retryJob = await scans.getJob(retry.id);
		assert(retryJob);
		await retryJob.waitUntilFinished(events, 10_000);
		assert.equal((await scans.getJob(retry.id))?.attemptsMade, 2);
		assert.match(
			(await scans.getJobLogs(retry.id)).logs.join("\n"),
			/attempt 2/,
		);

		const variant = getEnsureSectionThumbVariant({});
		assert.equal(
			await storeThumb(
				"test",
				["02", "one.jpg"],
				{
					buffer: Buffer.from("cached thumbnail"),
					mimeType: "image/jpeg",
				},
				variant,
			),
			true,
		);
		await writeStoredMetaForFile(section, ["02", "one.jpg"], {
			COMPUTED: { Width: 16, Height: 16 },
			phash: "0123456789abcdef",
			description: "Already described",
		});
		await writeStoredFaceDataForFile(section, ["02", "one.jpg"], {
			model: "test",
			analyzedAt: "2026-01-01T00:00:00Z",
		});
		assert.equal(
			await hasStoredSectionThumb(section, ["02", "one.jpg"], variant),
			true,
		);
		assert.equal(
			(await readStoredMetaForFile(section, ["02", "one.jpg"]))?.description,
			"Already described",
		);
		const diskSection = { ...section, thumbPath: path.join(root, ".thumbs") };
		await writeStoredMetaForFile(diskSection, ["02", "one.jpg"], {
			COMPUTED: { Width: 16, Height: 16 },
			description: "Disk metadata",
		});
		assert.equal(
			(await readStoredMetaForFile(diskSection, ["02", "one.jpg"]))
				?.description,
			"Disk metadata",
		);
		const concurrentSection = { name: "concurrent", path: root };
		const concurrentPaths = Array.from({ length: 20 }, (_, index) => ["parallel", `${index}.jpg`]);
		await Promise.all(concurrentPaths.map((filePath, index) =>
			writeStoredMetaForFile(concurrentSection, filePath, { COMPUTED: { Width: index + 1 } }),
		));
		const concurrentMeta = await readStoredMetaDirectory(concurrentSection, concurrentPaths[0]);
		assert.equal(Object.keys(concurrentMeta).length, concurrentPaths.length);
		for (const [index, filePath] of concurrentPaths.entries()) {
			assert.equal(concurrentMeta[filePath[1]]?.COMPUTED?.Width, index + 1);
		}
		const legacySection = { name: "legacy", path: root };
		const legacyPath = ["trip", "old.jpg"];
		const legacyKeys = getLegacyMetadataDirectoryKeys(legacySection, legacyPath);
		const legacyValue = JSON.stringify({ "old.jpg": { COMPUTED: { Width: 12 }, description: "kept" } });
		for (const key of legacyKeys) await client.set(key, legacyValue);
		assert.equal((await readStoredMetaForFile(legacySection, legacyPath))?.description, "kept");
		assert.equal((await migrateLegacyMetadataDirectory(legacySection, legacyPath, false)).created, 1);
		assert.equal(await client.get(getV2MetadataFileKey(legacySection, legacyPath)), null);
		assert.equal((await migrateLegacyMetadataDirectory(legacySection, legacyPath, true)).created, 1);
		assert.equal(await client.get(legacyKeys[0]), legacyValue);
		await writeStoredMetaForFile(legacySection, legacyPath, { COMPUTED: {}, description: "new" });
		assert.equal((await migrateLegacyMetadataDirectory(legacySection, legacyPath, true)).existing, 1);
		assert.equal((await readStoredMetaForFile(legacySection, legacyPath))?.description, "new");
		assert.equal((await readStoredMetaDirectory(legacySection, legacyPath))["old.jpg"].description, "new");
		const { getThumbKvClient } = await import("../lib/media/thumb-store.ts");
		const kvClient = await getThumbKvClient();
		assert(kvClient);
		assert.equal((await inspectDirectoryMetaEntries(kvClient, [legacySection])).fileMetadataEntries, 1);
		await client.set(legacyKeys[1], JSON.stringify({ "old.jpg": { COMPUTED: {}, description: "different" } }));
		await assert.rejects(migrateLegacyMetadataDirectory(legacySection, legacyPath, true), /changed after migration/);
		assert.equal(await compareAndSetMetaBlobs(kvClient, [legacyKeys[0]], ["stale"], "{}"), false);
		process.env.KV_METADATA_VERSION = "1";
		const v1Section = { name: "v1-compat", path: root };
		const v1Path = ["trip", "v1.jpg"];
		await writeStoredMetaForFile(v1Section, v1Path, { COMPUTED: {}, description: "v1-compatible" });
		assert.equal((await readStoredMetaForFile(v1Section, v1Path))?.description, "v1-compatible");
		assert.equal(await client.get(getV2MetadataFileKey(v1Section, v1Path)), null);
		process.env.KV_METADATA_VERSION = "2";
		assert.equal((await readStoredMetaForFile(v1Section, v1Path))?.description, "v1-compatible");
		const migrationRoot = path.join(root, "migration");
		await mkdir(path.join(migrationRoot, "nested"), { recursive: true });
		const migrationSection = { name: "migration", path: migrationRoot };
		const unregisteredPath = ["nested", "unregistered.jpg"];
		const migrationLegacyKeys = getLegacyMetadataDirectoryKeys(migrationSection, unregisteredPath);
		const unregistered = JSON.stringify({ "unregistered.jpg": { COMPUTED: {}, description: "unregistered" } });
		await client.set(migrationLegacyKeys[0], unregistered);
		const { migrateMetadataSections } = await import("../scripts/migrate-metadata-v2.ts");
		const preview = await migrateMetadataSections([migrationSection], { apply: false, checkUnmapped: false });
		assert.equal(preview.created, 1);
		assert.equal(await client.get(getV2MetadataFileKey(migrationSection, unregisteredPath)), null);
		const applied = await migrateMetadataSections([migrationSection], { apply: true, checkUnmapped: false });
		assert.equal(applied.failures, 0);
		assert.equal(applied.created, 1);
		assert.equal((await readStoredMetaForFile(migrationSection, unregisteredPath))?.description, "unregistered");
		assert.equal(await client.get(migrationLegacyKeys[0]), unregistered);
		const conflictPath = ["other", "photo.jpg"];
		const conflictKeys = getLegacyMetadataDirectoryKeys(migrationSection, conflictPath);
		await client.set(conflictKeys[0], JSON.stringify({ "photo.jpg": { COMPUTED: {}, description: "legacy" } }));
		await writeStoredMetaForFile(migrationSection, conflictPath, { COMPUTED: {}, description: "v2" });
		await assert.rejects(migrateLegacyMetadataDirectory(migrationSection, conflictPath, true), /conflicts with legacy/);
		assert.equal((await readStoredMetaForFile(migrationSection, conflictPath))?.description, "v2");
		const badIndexPath = ["bad-index", "photo.jpg"];
		const badIndexKey = getV2MetadataDirectoryKey(migrationSection, badIndexPath);
		await client.set(badIndexKey, "wrong type");
		await assert.rejects(writeStoredMetaForFile(migrationSection, badIndexPath, { COMPUTED: {} }), /invalid type/);
		assert.equal(await client.get(getV2MetadataFileKey(migrationSection, badIndexPath)), null);
		await client.del(badIndexKey);
		const badFilePath = ["bad-file", "photo.jpg"];
		const badFileKey = getV2MetadataFileKey(migrationSection, badFilePath);
		await client.sadd(badFileKey, "preserve");
		await assert.rejects(readStoredMetaForFile(migrationSection, badFilePath), /WRONGTYPE/);
		await assert.rejects(writeStoredMetaForFile(migrationSection, badFilePath, { COMPUTED: {} }), /invalid type|WRONGTYPE/);
		assert.deepEqual(await client.smembers(badFileKey), ["preserve"]);
		const rescan = await scanCollection({
			collectionInput: "test",
			folder: ["02"],
			sectionOverride: section,
			sectionIdOverride: 0,
		});
		assert.equal(rescan.enqueued, 1);
		assert.equal(rescan.skipped, 2);
		const secondRescan = await scanCollection({
			collectionInput: "test",
			folder: ["02"],
			sectionOverride: section,
			sectionIdOverride: 0,
		});
		assert.equal(secondRescan.enqueued, 0);
		assert.equal(secondRescan.skipped, 3);

		await mkdir(path.join(root, "02", "blocked"));
		await mkdir(path.join(root, "02", "later"));
		await writeFile(path.join(root, "02", "later", "new.jpg"), "image");
		await storeFolderListing(
			section,
			["02", "blocked"],
			[{ name: "previous.jpg", isDirectory: () => false }],
			{ strict: true },
		);
		const originalReaddir = fs.readdir;
		let failureCode = "EPERM";
		const mockedReaddir = t.mock.method(fs, "readdir");
		mockedReaddir.mock.mockImplementation(async (directory, options) => {
			if (directory === path.join(root, "02", "blocked")) {
				throw Object.assign(new Error(`${failureCode}: permission denied`), {
					code: failureCode,
				});
			}
			return Reflect.apply(originalReaddir, fs, [directory, options]);
		});
		const messages: string[] = [];
		const partial = await scanCollection({
			collectionInput: "test",
			folder: ["02"],
			sectionOverride: section,
			sectionIdOverride: 0,
			onProgress: (_progress, message) => {
				messages.push(message);
			},
		});
		assert.equal(partial.inaccessibleDirectories, 1);
		assert.equal(partial.enqueued, 1);
		assert(
			messages.some(
				(message) =>
					message.includes("02/blocked") && message.includes("EPERM"),
			),
		);
		assert(messages.at(-1)?.includes("1 inaccessible"));
		assert.equal(
			(await readStoredFolderListing(section, ["02", "blocked"]))?.[0]?.path,
			"previous.jpg",
		);
		await assert.rejects(
			scanCollection({
				collectionInput: "test",
				folder: ["02", "blocked"],
				sectionOverride: section,
				sectionIdOverride: 0,
			}),
			/EPERM/,
		);
		failureCode = "EACCES";
		const secondPartial = await scanCollection({
			collectionInput: "test",
			folder: ["02"],
			sectionOverride: section,
			sectionIdOverride: 0,
		});
		assert.equal(secondPartial.inaccessibleDirectories, 1);
		failureCode = "EIO";
		await assert.rejects(
			scanCollection({
				collectionInput: "test",
				folder: ["02"],
				sectionOverride: section,
				sectionIdOverride: 0,
			}),
			/EIO/,
		);
		mockedReaddir.mock.restore();
		await mkdir(path.join(root, "02", "discovered"));
		const originalLstat = fs.lstat;
		const mockedLstat = t.mock.method(fs, "lstat");
		mockedLstat.mock.mockImplementation((async (file: PathLike, options?: StatOptions) => {
			if (file === path.join(root, "02", "blocked")) {
				throw Object.assign(new Error("EPERM: permission denied"), { code: "EPERM" });
			}
			return Reflect.apply(originalLstat, fs, [file, options]);
		}) as typeof fs.lstat);
		const statPartial = await scanCollection({
			collectionInput: "test",
			folder: ["02"],
			sectionOverride: section,
			sectionIdOverride: 0,
		});
		assert.equal(statPartial.inaccessibleDirectories, 1);
		assert(statPartial.files > 0);
		assert((await readStoredFolderListing(section, ["02"]))?.some((entry) => entry.path === "discovered"));
		mockedLstat.mock.restore();
		await storeFolderListing(
			section,
			[],
			[
				{ name: "02", isDirectory: () => true },
				{ name: "03", isDirectory: () => true },
			],
			{ strict: true },
		);
		await mkdir(path.join(root, "02-new"));
		await writeFile(path.join(root, "02-new", "new.jpg"), "image");
		assert(!(await readStoredFolderListing(section, []))?.some((entry) => entry.path === "02-new"));
		await scanCollection({
			collectionInput: "test",
			sectionOverride: section,
			sectionIdOverride: 0,
		});
		assert((await readStoredFolderListing(section, []))?.some((entry) => entry.path === "02-new"));
		assert.equal((await readStoredFolderListing(section, ["02-new"]))?.[0]?.path, "new.jpg");
		await worker.close();
		worker = undefined;
		const next = await enqueueFolderScan(scans, {
			section: "test",
			folder: ["02"],
		});
		assert.notEqual(next.id, first.id);
		assert.equal(next.duplicate, false);
		await Promise.allSettled([
			events.close(),
			scans.close(),
			media.close(),
			client.quit(),
			cleanup(),
		]);
		redis.kill("SIGTERM");
		if (redis.exitCode === null) await once(redis, "exit");
		await assert.rejects(getTrackedProcesses(), /connect|closed/i);
	} finally {
		release();
		await worker?.close();
		await Promise.allSettled([
			events?.close(),
			scans?.close(),
			media?.close(),
			client?.quit(),
			cleanup?.(),
		]);
		process.chdir(originalCwd);
		redis.kill("SIGTERM");
		if (redis.exitCode === null) await once(redis, "exit");
		await rm(root, { recursive: true, force: true });
	}
});
