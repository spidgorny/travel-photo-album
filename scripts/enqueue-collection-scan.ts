// @ts-nocheck
import "../lib/system/load-env.ts";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "path";
import process from "process";
import { pathToFileURL } from "url";
import invariant from "tiny-invariant";
import { Queue } from "bullmq";
import type { ConfigSection } from "../lib/config/config.ts";
import type { ScanProgress } from "../lib/media/scan-queue.ts";
import { closeRedisClient } from "../lib/system/cache.ts";
import { getConfig } from "../lib/config/config.ts";
import { createDescriptionQueueConnection, DescriptionQueue } from "../lib/media/description-queue.ts";
import {
	descriptionJobActions,
	descriptionQueueName,
	descriptionQueuePrefix,
	isDescriptionQueueConfigured,
} from "../lib/media/description-jobs.ts";
import { inspectFileEnrichment } from "../lib/media/enrichment-status.ts";
import { isVisualQueueConfigured } from "../lib/media/visual-jobs.ts";
import { isFaceQueueConfigured } from "../lib/media/face-jobs.ts";
import { getVisualModelId } from "../lib/search/visual-search.ts";
import {
	boundScanEntries,
	readScanDirectory,
	validateScanFolder,
} from "../lib/media/scan-path.ts";
import { closeScanQueue } from "../lib/media/scan-queue.ts";
import {
	closeProcessRegistry,
	createProcessReporter,
} from "../lib/system/process-registry.ts";
import {
	readStoredFolderListing,
	storeFolderListing,
} from "../lib/media/folder-store.ts";
import { getSectionById, getSectionIndex } from "../lib/api/api-route.ts";
import { joinSectionPath } from "../lib/media/files.ts";
import {
	hasExifOrientationTransform,
	normalizeStoredPhash,
	readStoredMetaForFile,
} from "../lib/media/file-meta.ts";
import {
	buildMediaJobId,
	createMediaQueue,
	getEnsureSectionThumbVariant,
	mediaJobNames,
} from "../lib/media/media-worker.ts";
import { serializeSectionForWorker } from "../lib/media/thumb-jobs.ts";
import { validateBullMqConnection } from "../lib/media/thumb-queue.ts";
import {
	closeThumbKvClient,
	getMediaKind,
	hasStoredSectionThumb,
	isSupportedMediaPath,
	isVideoPath,
} from "../lib/media/thumb-store.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("enqueue-collection-scan");

const batchSize = 250;

export interface ScanCollectionOptions {
	collectionInput: string;
	folder?: string[];
	force?: boolean;
	forceRotated?: boolean;
	structuredLogs?: boolean;
	onProgress?: (
		progress: ScanProgress,
		message: string,
	) => Promise<void> | void;
	sectionOverride?: ConfigSection;
	sectionIdOverride?: number;
}

export async function scanCollection({
	collectionInput,
	folder = [],
	force = false,
	forceRotated = false,
	structuredLogs = false,
	onProgress,
	sectionOverride,
	sectionIdOverride,
}: ScanCollectionOptions) {
	const startedAt = Date.now();
	const config = sectionOverride ? null : getConfig();
	const section =
		sectionOverride ?? getSectionById(config.sections, collectionInput);
	invariant(section, `section not found: ${collectionInput}`);
	const sectionId = sectionOverride
		? sectionIdOverride
		: getSectionIndex(config.sections, section);
	invariant(section.path, "section.path");
	await validateScanFolder(section, folder);
	if (!folder.length && !(await readScanDirectory(section, [])).length) {
		const previous = await readStoredFolderListing(section, []);
		if (previous?.length)
			throw new Error(
				"Collection root is unexpectedly empty; existing folder listing was preserved",
			);
	}
	const logScan = (event, message, fields = {}, warning = false) => {
		if (!structuredLogs) {
			(warning ? console.warn : console.log)(message);
			return;
		}
		(warning ? console.warn : console.log)(`collection_scan.${event}`, {
			"collection_scan.result": warning ? "failed" : "succeeded",
			"section.name": section.name,
			...fields,
		});
	};
	logScan("start", `Resolved collection: ${section.name}`, { "collection.path": section.path });
	if (!structuredLogs) logger.log(`Root path: ${section.path}`);
	const queue = createMediaQueue();
	let descriptionQueue = null;
	try {
		if (!structuredLogs) logger.log("Validating BullMQ connection...");
		await validateBullMqConnection(queue, mediaJobNames.warmSectionFile);
		if (isDescriptionQueueConfigured()) {
			descriptionQueue = new Queue(descriptionQueueName, {
				connection: createDescriptionQueueConnection(),
				prefix: descriptionQueuePrefix,
				defaultJobOptions: {
					attempts: 3,
					backoff: { type: "fixed", delay: 60 * 60 * 1000 },
					removeOnComplete: 1000,
					removeOnFail: 1000,
				},
			});
			await validateBullMqConnection(descriptionQueue, descriptionQueueName);
		}
		if (!structuredLogs) {
			logger.log("BullMQ connection OK.");
			logger.log("Scanning folders recursively...");
		}

		const scanStats = { directories: 0, files: 0, inaccessibleDirectories: 0 };
		let enqueued = 0;
		let skipped = 0;
		const batchEntries = [];
		const descriptionBatchEntries = [];
		const variant = getEnsureSectionThumbVariant({});
		let visualContext = { checkVisual: false, modelId: undefined as string | undefined };
		if (isVisualQueueConfigured()) {
			try {
				visualContext = { checkVisual: true, modelId: await getVisualModelId() };
			} catch {
				// Keep scanning even if SigLIP is offline; visual work can be backfilled later.
			}
		}
		let lastProgressAt = 0;
		const reportProgress = async (message, forceReport = false) => {
			if (!forceReport && Date.now() - lastProgressAt < 1000) return;
			lastProgressAt = Date.now();
			await onProgress?.({ ...scanStats, enqueued, skipped }, message);
		};

		await reportProgress(`Scanning ${folder.join("/") || section.name}`, true);
		await scanCollectionFiles(
			section,
			folder,
			scanStats,
			async (filePath) => {
				await reportProgress(`Scanning ${filePath.join("/")}`);
				if (!isSupportedMediaPath(filePath)) {
					skipped += 1;
					return;
				}
				const indexState = await getIndexState(
					sectionId,
					section,
					filePath,
					variant,
					force,
					forceRotated,
					visualContext,
				);
				if (!indexState.shouldEnqueue) {
					skipped += 1;
					return;
				}
				const payload = {
					sectionId,
					section: serializeSectionForWorker(section),
					filePath,
					variant,
					force: indexState.force,
				};
				const targetBatch =
					indexState.reason === "missing-description"
						? descriptionBatchEntries
						: batchEntries;
				const targetName =
					indexState.reason === "missing-description"
						? descriptionJobActions.generateImageDescription
						: mediaJobNames.warmSectionFile;
				const targetPrefix =
					indexState.reason === "missing-description" ? "description" : "thumb";
				const jobData = {
					...(indexState.reason === "missing-description"
						? { action: descriptionJobActions.generateImageDescription }
						: {}),
					...payload,
				};
				const hash = indexState.reason === "missing-description"
					? new DescriptionQueue().makeHash(jobData)
					: buildMediaJobId(targetName, payload);
				targetBatch.push({
					name: targetName,
					data: jobData,
					opts: {
						jobId: randomUUID(),
						deduplication: {
							id: `${targetPrefix}:${targetName}:${hash}`,
						},
					},
				});
				if (batchEntries.length >= batchSize) {
					const added = await flushBatch(queue, batchEntries, {
						enqueued,
						skipped,
						scanned: scanStats.files,
						label: "warmup",
						logScan,
					});
					enqueued += added;
					skipped += batchEntries.length - added;
					batchEntries.length = 0;
				}
				if (descriptionQueue && descriptionBatchEntries.length >= batchSize) {
					const added = await flushBatch(descriptionQueue, descriptionBatchEntries, {
						enqueued,
						skipped,
						scanned: scanStats.files,
						label: "description",
						logScan,
					});
					enqueued += added;
					skipped += descriptionBatchEntries.length - added;
					descriptionBatchEntries.length = 0;
				}
			},
			async (directory) =>
				reportProgress(`Scanning ${directory.join("/") || section.name}`),
			async (directory, error) => {
				scanStats.inaccessibleDirectories += 1;
				const message = `Skipped inaccessible path ${directory.join("/")}: ${error.message}`;
				logScan("directory", message, {
					"folder.path": directory.join("/"),
					"error.message": error.message,
				}, true);
				await reportProgress(message, true);
			},
		);

		const mediaAdded = await flushBatch(queue, batchEntries, {
			enqueued,
			skipped,
			scanned: scanStats.files,
			label: "warmup",
			logScan,
		});
		enqueued += mediaAdded;
		skipped += batchEntries.length - mediaAdded;
		batchEntries.length = 0;
		if (descriptionQueue) {
			const descriptionAdded = await flushBatch(descriptionQueue, descriptionBatchEntries, {
				enqueued,
				skipped,
				scanned: scanStats.files,
				label: "description",
				logScan,
			});
			enqueued += descriptionAdded;
			skipped += descriptionBatchEntries.length - descriptionAdded;
			descriptionBatchEntries.length = 0;
		}

		logScan("complete",
			`Scan complete: ${scanStats.directories} director${scanStats.directories === 1 ? "y" : "ies"}, ${scanStats.files} candidate files`,
			{
				"scan.directories": scanStats.directories,
				"scan.files": scanStats.files,
				"scan.inaccessible_directories": scanStats.inaccessibleDirectories,
				"scan.enqueued": enqueued,
				"scan.skipped": skipped,
			},
		);
		if (!structuredLogs) logger.log(
			`Queued ${enqueued} warmup jobs (${skipped} skipped) in ${formatDuration(Date.now() - startedAt)}`,
		);
		const warning = scanStats.inaccessibleDirectories
			? ` ${scanStats.inaccessibleDirectories} inaccessible path(s); check scan logs.`
			: "";
		await reportProgress(
			`Discovery and enqueue complete; downstream jobs may still be running.${warning}`,
			true,
		);
		return { ...scanStats, enqueued, skipped };
	} finally {
		await queue.close();
		await descriptionQueue?.close();
	}
}

async function main() {
	const { collectionInput, force, forceRotated } = parseArgs(
		process.argv.slice(2),
	);
	if (!collectionInput) {
		logger.log(
			"Usage: npm run queue:scan -- <collection-name> [--force] [--force-rotated]",
		);
		return;
	}
	const reporter = await createProcessReporter("queue-scan", collectionInput);
	try {
		const result = await scanCollection({
			collectionInput,
			force,
			forceRotated,
			onProgress: async (stats, message) =>
				reporter.note(
					`${message} (${stats.directories} folders, ${stats.files} files, ${stats.enqueued} enqueued, ${stats.skipped} skipped)`,
				),
		});
		await reporter.finish(
			"completed",
			`Discovery complete: ${result.files} files, ${result.enqueued} enqueued, ${result.inaccessibleDirectories} inaccessible path(s); downstream jobs may still be running.`,
		);
	} catch (error) {
		await reporter.finish(
			"failed",
			error instanceof Error ? error.message : String(error),
		);
		throw error;
	}
}
function parseArgs(args) {
	const force = args.includes("--force");
	const forceRotated = args.includes("--force-rotated");
	const collectionInput = args.find(
		(argument) =>
			argument !== "--force" &&
			argument !== "--force-rotated" &&
			argument !== "--help" &&
			argument !== "-h",
	);
	return { collectionInput, force, forceRotated };
}

async function getIndexState(
	sectionId,
	section,
	filePath,
	variant,
	force,
	forceRotated,
	visualContext = { checkVisual: false, modelId: undefined },
) {
	if (force) {
		return { shouldEnqueue: true, reason: "force", force: true };
	}

	if (forceRotated && !isVideoPath(filePath)) {
		const shouldReindexRotated = await hasExifOrientationTransform(
			section,
			filePath,
		);
		if (shouldReindexRotated) {
			return { shouldEnqueue: true, reason: "force-rotated", force: true };
		}
	}

	const [hasThumb, storedMeta] = await Promise.all([
		hasStoredSectionThumb(section, filePath, variant),
		readStoredMetaForFile(section, filePath),
	]);
	const isImage = getMediaKind(filePath) === "image" && !isVideoPath(filePath);
	const hasMeta = Boolean(storedMeta?.COMPUTED?.Width && storedMeta?.COMPUTED?.Height);
	const enrichment = await inspectFileEnrichment({
		section,
		filePath,
		variant,
		meta: storedMeta,
		visualModelId: visualContext.modelId,
		checkVisual: visualContext.checkVisual && hasThumb,
		checkFace: isImage && isFaceQueueConfigured(),
	});
	const needsDescription =
		isImage && isDescriptionQueueConfigured() && !enrichment.hasDescription;
	const needsVisual =
		visualContext.checkVisual && hasThumb && isVisualQueueConfigured() && !enrichment.hasVisual;
	const needsFace = isImage && isFaceQueueConfigured() && !enrichment.hasFace;
	const needsPhash = isImage && !normalizeStoredPhash(storedMeta?.phash);

	if (
		hasThumb &&
		hasMeta &&
		!needsDescription &&
		!needsPhash &&
		!needsVisual &&
		!needsFace
	) {
		return { shouldEnqueue: false, reason: "already-indexed", force: false };
	}

	if (!hasThumb || !hasMeta || needsPhash) {
		return {
			shouldEnqueue: true,
			reason: "missing-media-data",
			force: false,
		};
	}

	if (needsDescription && !needsVisual && !needsFace) {
		return { shouldEnqueue: true, reason: "missing-description", force: false };
	}

	return {
		shouldEnqueue: true,
		reason: needsVisual
			? "missing-visual"
			: needsFace
				? "missing-face"
				: "missing-description",
		force: false,
	};
}

async function scanCollectionFiles(
	section,
	rootSegments,
	scanStats,
	onFile,
	onDirectory,
	onInaccessible,
	isScanRoot = true,
) {
	let entries;
	try {
		entries = await readScanDirectory(section, rootSegments);
	} catch (error) {
		if (isScanRoot || (error?.code !== "EPERM" && error?.code !== "EACCES")) {
			throw error;
		}
		await onInaccessible(rootSegments, error);
		return;
	}
	const boundedEntries = boundScanEntries(entries, section, rootSegments);
	scanStats.directories += 1;
	await onDirectory(rootSegments);

	const cachedEntries = [];
	const inaccessibleEntries = new Set();
	for (let offset = 0; offset < boundedEntries.length; offset += 64) {
		const batch = boundedEntries.slice(offset, offset + 64);
		cachedEntries.push(
			...(await Promise.all(batch.map(async (entry) => {
				try {
					const stats = await fs.lstat(joinSectionPath(section.path, [...rootSegments, entry.name]));
					return { name: entry.name, isDirectory: () => entry.isDirectory(), ctime: stats.ctime, mtime: stats.mtime };
				} catch (error) {
					if (error?.code !== "EPERM" && error?.code !== "EACCES") throw error;
					inaccessibleEntries.add(entry.name);
					await onInaccessible([...rootSegments, entry.name], error);
					return { name: entry.name, isDirectory: () => entry.isDirectory(), ctime: null, mtime: null };
				}
			}))),
		);
	}
	if (inaccessibleEntries.size) {
		const previousEntries = await readStoredFolderListing(section, rootSegments);
		const previousByName = new Map(previousEntries?.map((entry) => [entry.path, entry]) ?? []);
		for (const entry of cachedEntries) {
			if (!inaccessibleEntries.has(entry.name)) continue;
			const previous = previousByName.get(entry.name);
			entry.ctime = previous?.stats.ctime ?? null;
			entry.mtime = previous?.stats.mtime ?? null;
		}
	}
	await storeFolderListing(section, rootSegments, cachedEntries, {
		strict: Boolean(process.env.THUMB_KV_URL?.trim()),
	});

	for (const entry of boundedEntries) {
		if (inaccessibleEntries.has(entry.name)) continue;
		const nextPath = [...rootSegments, entry.name];
		if (entry.isDirectory()) {
			await scanCollectionFiles(
				section,
				nextPath,
				scanStats,
				onFile,
				onDirectory,
				onInaccessible,
				false,
			);
			continue;
		}
		if (entry.isFile()) {
			scanStats.files += 1;
			await onFile(nextPath, scanStats.files);
		}
	}
}

async function flushBatch(queue, batchEntries, stats) {
	if (!batchEntries.length) {
		return 0;
	}
	const jobs = await queue.addBulk(batchEntries);
	const added = jobs.filter((job, index) => job.id === batchEntries[index].opts.jobId).length;
	stats.logScan("enqueue",
		`enqueued ${stats.enqueued + added} ${stats.label} jobs (${stats.scanned} scanned, ${stats.skipped + batchEntries.length - added} skipped)`,
		{ "queue.kind": stats.label, "scan.enqueued": stats.enqueued + added, "scan.files": stats.scanned, "scan.skipped": stats.skipped + batchEntries.length - added },
	);
	return added;
}

function formatDuration(durationMs) {
	const totalSeconds = Math.round(durationMs / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}m ${seconds}s`;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
	main()
		.catch((error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 1;
		})
		.finally(async () => {
			await Promise.allSettled([
				closeThumbKvClient(),
				closeRedisClient(),
				closeScanQueue(),
				closeProcessRegistry(),
			]);
		});
