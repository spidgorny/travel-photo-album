import "../lib/system/load-env.ts";
import config from "../lib/config/config.ts";
import {
	closeSearchIndex,
	countSearchEntries,
	getSearchIndexPath,
	rebuildSearchIndex,
	type RebuildSearchIndexProgress,
	type SearchSection,
} from "../lib/search/search-index.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { closeRedisClient } from "../lib/system/cache.ts";
import { closeScanQueue, getScanQueue } from "../lib/media/scan-queue.ts";
import { closeProcessRegistry, createProcessReporter, getProcessRegistryClient } from "../lib/system/process-registry.ts";
import { acquireSearchRebuildLock } from "../lib/search/rebuild-request.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("index-search");

class SearchRebuildBusyError extends Error {}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => {
		console.warn("search_indexer.shutdown", {
			"search_indexer.result": "waiting",
			"search_indexer.reason": "finishing rebuild before shutdown",
			"process.signal": signal,
		});
	});
}

const sections = (Array.isArray(config.sections) ? config.sections : []).map((section, index) => ({
	...section,
	id: index,
})) as SearchSection[];
const requestedSections = getRequestedSections(sections, process.argv.slice(2));
const startedAt = Date.now();
let lastProgressLogAt = 0;
const structuredLogs = process.env.SEARCH_INDEXER_STRUCTURED_LOGS === "1";
function report(message: string, fields: Record<string, string | number | boolean | undefined> = {}) {
	if (!structuredLogs) {
		logger.log(message);
		return;
	}
	logger.log("search_indexer.progress", {
		"search_indexer.result": "succeeded",
		...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
	});
}
const reporter = await createProcessReporter("search-run", `${requestedSections.length} collection(s)`);
let releaseLock: (() => Promise<void>) | null = null;

try {
const queue = getScanQueue();
if (!queue) throw new Error("Search rebuild requires BullMQ Redis");
releaseLock = await acquireSearchRebuildLock(await getProcessRegistryClient());
if (!releaseLock) {
	throw new SearchRebuildBusyError("Another search rebuild is running or its lock requires recovery");
}
report(
	`Indexing search metadata into ${getSearchIndexPath()} for ${requestedSections.length} collection(s)`,
	{ "search_indexer.phase": "start", "search_indexer.collections": requestedSections.length },
);

const totalEntries = await rebuildSearchIndex(requestedSections, {
	replaceAll: requestedSections.length === sections.length,
	onProgress: logIndexProgress,
});
const indexedEntryCount = await countSearchEntries();

const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
report(
	`Indexed ${indexedEntryCount} file row(s) in ${elapsedSeconds}s (${totalEntries} total entries in Typesense)`,
	{ "search_indexer.phase": "completed", "search_indexer.file_count": indexedEntryCount, "search_indexer.total_entries": totalEntries },
);
await reporter.finish("completed", `Indexed ${indexedEntryCount} file rows in ${elapsedSeconds}s`);
} catch (error) {
	await reporter.finish("failed", error instanceof Error ? error.message : String(error));
	if (error instanceof SearchRebuildBusyError) {
		if (structuredLogs) console.warn("search_indexer.lock", { "search_indexer.result": "waiting", "error.message": error.message });
		else console.error(error.message);
		process.exitCode = 75;
	} else {
		throw error;
	}
} finally {
	try {
		if (releaseLock) await releaseLock();
	} finally {
		await Promise.allSettled([closeThumbKvClient(), closeRedisClient(), closeScanQueue(), closeProcessRegistry()]);
		closeSearchIndex();
	}
}

function getRequestedSections(allSections: SearchSection[], args: string[]) {
	const requestedValues: string[] = [];

	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === "--section" && args[index + 1]) {
			requestedValues.push(args[index + 1]);
			index += 1;
			continue;
		}
		if (argument.startsWith("--section=")) {
			requestedValues.push(argument.slice("--section=".length));
		}
	}

	if (!requestedValues.length) {
		return allSections;
	}

	const normalizedValues = requestedValues.map((value) => value.trim().toLocaleLowerCase());
	const matches = allSections.filter((section) => {
		const sectionId = String(section.id);
		const sectionName = section.name.trim().toLocaleLowerCase();
		return normalizedValues.some(
			(value) => value === sectionId || value === sectionName,
		);
	});

	if (!matches.length) {
		throw new Error(`No collections matched --section ${requestedValues.join(", ")}`);
	}

	return matches;
}

function logIndexProgress(event: RebuildSearchIndexProgress) {
	const now = Date.now();
	const isThrottledPhase = event.phase === "section-scan" || event.phase === "section-import";
	if (isThrottledPhase && now - lastProgressLogAt < 1000) {
		return;
	}

	if (isThrottledPhase) {
		lastProgressLogAt = now;
	}
	reporter.note(`${event.phase}${"sectionName" in event ? `: ${event.sectionName}` : ""}`);

	switch (event.phase) {
 		case "prepare":
			report(
				event.replaceAll
					? "Preparing a full Typesense index rebuild..."
					: "Preparing an update of requested collections...",
				{ "search_indexer.phase": event.phase, "search_indexer.replace_all": event.replaceAll },
 			);
 			break;
		case "section-start":
			report(
				`[${event.sectionId}] ${event.sectionName}: collecting stored metadata for indexing...`,
				{ "search_indexer.phase": event.phase, "section.id": event.sectionId, "section.name": event.sectionName },
			);
			break;
		case "section-scan":
			report(
				`[${event.sectionId}] ${event.sectionName}: scanned ${
					event.source === "thumb-meta"
						? `${event.metaFilesScanned ?? 0} meta.json file(s)`
						: `${event.filesScanned ?? 0} stored file record(s)`
				}, collected ${event.entriesCollected ?? 0} entries / ${event.groupsCollected ?? 0} groups`,
				{ "search_indexer.phase": event.phase, "section.id": event.sectionId, "section.name": event.sectionName, "search_indexer.entries": event.entriesCollected ?? 0, "search_indexer.groups": event.groupsCollected ?? 0 },
			);
			break;
		case "section-import":
			report(
				`[${event.sectionId}] ${event.sectionName}: imported ${event.documentsImported ?? 0}/${event.totalDocuments ?? 0} ${
					event.source === "thumb-meta" ? "group" : "entry"
				} document(s) (batch ${event.batchNumber ?? 0}/${event.batchCount ?? 0})`,
				{ "search_indexer.phase": event.phase, "section.id": event.sectionId, "section.name": event.sectionName, "search_indexer.imported": event.documentsImported ?? 0, "search_indexer.total_documents": event.totalDocuments ?? 0 },
			);
			break;
		case "section-complete":
			report(
				`[${event.sectionId}] ${event.sectionName}: complete with ${event.entriesCollected ?? 0} entries and ${event.groupsCollected ?? 0} groups`,
				{ "search_indexer.phase": event.phase, "section.id": event.sectionId, "section.name": event.sectionName, "search_indexer.entries": event.entriesCollected ?? 0, "search_indexer.groups": event.groupsCollected ?? 0 },
			);
			break;
		default:
			break;
	}
}
