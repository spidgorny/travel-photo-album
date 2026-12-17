import "../lib/system/load-env.ts";
import { getConfig, type ConfigSection } from "../lib/config/config.ts";
import { getSectionById } from "../lib/api/api-route.ts";
import { readStoredFaceDataForFile } from "../lib/media/file-meta.ts";
import { boundScanEntries, readScanDirectory } from "../lib/media/scan-path.ts";
import {
	closeThumbKvClient,
	getMediaKind,
	isSupportedMediaPath,
} from "../lib/media/thumb-store.ts";
import {
	FaceQueue,
	closeFaceQueue,
	getFaceQueue,
} from "../lib/media/face-queue.ts";
import {
	faceJobActions,
	isFaceQueueConfigured,
	type AnalyzeFacesJob,
} from "../lib/media/face-jobs.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("enqueue-face-jobs");
const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
	logger.log(
		[
			"Usage: pnpm queue:faces [--section <name|id>]... [--limit <n>] [--force]",
			"",
			"Enqueues InsightFace analysis for images that do not have face metadata in Kvrocks yet.",
			"Sections default to all configured collections; --limit caps enqueued files.",
		].join("\n"),
	);
	process.exit(0);
}

const requestedSections: string[] = [];
let limit = 0;
let force = false;
for (let index = 0; index < args.length; index += 1) {
	const arg = args[index];
	if (arg === "--section") {
		const value = args[index + 1];
		if (!value || value.startsWith("--"))
			throw new Error("--section requires a section name or id");
		requestedSections.push(value);
		index += 1;
	} else if (arg.startsWith("--section=")) {
		const value = arg.slice("--section=".length).trim();
		if (!value) throw new Error("--section requires a section name or id");
		requestedSections.push(value);
	} else if (arg === "--limit") {
		const value = Number(args[index + 1]);
		if (!Number.isSafeInteger(value) || value < 1)
			throw new Error("--limit must be a positive integer");
		limit = value;
		index += 1;
	} else if (arg.startsWith("--limit=")) {
		const value = Number(arg.slice("--limit=".length));
		if (!Number.isSafeInteger(value) || value < 1)
			throw new Error("--limit must be a positive integer");
		limit = value;
	} else if (arg === "--force") {
		force = true;
	} else {
		throw new Error(`Unknown argument: ${arg}`);
	}
}

async function* imageFiles(
	section: ConfigSection,
	folder: string[] = [],
): AsyncGenerator<string[]> {
	const entries = boundScanEntries(
		await readScanDirectory(section, folder),
		section,
		folder,
	);
	for (const entry of entries) {
		const path = [...folder, entry.name];
		if (entry.isDirectory()) yield* imageFiles(section, path);
		else if (
			entry.isFile() &&
			isSupportedMediaPath(path) &&
			getMediaKind(path) === "image"
		) {
			yield path;
		}
	}
}

async function main() {
	if (!isFaceQueueConfigured()) {
		throw new Error(
			"Face queue is not configured; set FACE_QUEUE_URL, THUMB_QUEUE_URL, or BULLMQ_REDIS_URL",
		);
	}
	const queue = await getFaceQueue();
	if (!queue) throw new Error("Face queue is not configured");
	await queue.waitUntilReady();

	const sectionsConfig = getConfig().sections ?? [];
	const sections =
		requestedSections.length > 0
			? requestedSections.map((input) => {
					const section = getSectionById(sectionsConfig, input);
					if (!section?.path)
						throw new Error(`Section not found or missing path: ${input}`);
					return { section, id: sectionsConfig.indexOf(section) };
				})
			: sectionsConfig
					.map((section, id) => ({ section, id }))
					.filter(({ section }) => Boolean(section.path));

	const faceQueue = new FaceQueue();
	let enqueued = 0;
	let skipped = 0;
	let scanned = 0;
	const batchSize = 250;
	let batch: AnalyzeFacesJob[] = [];

	const flush = async () => {
		if (!batch.length) return;
		await faceQueue.enqueueBulk(batch);
		batch = [];
	};

	for (const { section, id } of sections) {
		if (!section.path) continue;
		for await (const filePath of imageFiles(section)) {
			if (limit > 0 && enqueued >= limit) {
				await flush();
				logger.log(
					JSON.stringify({
						sections: sections.length,
						scanned,
						enqueued,
						skipped,
						force,
					}),
				);
				return;
			}
			scanned += 1;
			if (!force) {
				const existing = await readStoredFaceDataForFile(section, filePath);
				if (existing) {
					skipped += 1;
					continue;
				}
			}
			batch.push({
				action: faceJobActions.analyzeFaces,
				sectionId: id,
				section,
				filePath,
				force,
			});
			enqueued += 1;
			if (batch.length >= batchSize) await flush();
		}
	}
	await flush();
	logger.log(
		JSON.stringify({
			sections: sections.length,
			scanned,
			enqueued,
			skipped,
			force,
		}),
	);
}

try {
	await main();
} catch (error) {
	logger.log("face_backfill.failed", {
		"face_backfill.result": "failed",
		"error.message": error instanceof Error ? error.message : String(error),
	});
	process.exitCode = 1;
} finally {
	await closeFaceQueue();
	await closeThumbKvClient();
}
