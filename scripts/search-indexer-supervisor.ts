import "../lib/system/load-env.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
	closeProcessRegistry,
	createProcessReporter,
	getProcessRegistryClient,
} from "../lib/system/process-registry.ts";
import { closeScanQueue, getScanQueue } from "../lib/media/scan-queue.ts";
import { claimSearchRebuildRequest, completeSearchRebuildRequest } from "../lib/search/rebuild-request.ts";

const interval = Number(process.env.SEARCH_INDEX_INTERVAL_SECONDS ?? 3600);
const healthTimeout = Number(
	process.env.TYPESENSE_HEALTH_TIMEOUT_SECONDS ?? 60,
);
if (
	!Number.isInteger(interval) ||
	interval <= 0 ||
	!Number.isInteger(healthTimeout) ||
	healthTimeout <= 0
) {
	throw new Error(
		"SEARCH_INDEX_INTERVAL_SECONDS and TYPESENSE_HEALTH_TIMEOUT_SECONDS must be positive integers",
	);
}
const endpoint = `${process.env.TYPESENSE_PROTOCOL ?? "http"}://${process.env.TYPESENSE_HOST ?? "typesense"}:${process.env.TYPESENSE_PORT ?? "8108"}/health`;
const queue = getScanQueue();
if (!queue) throw new Error("Search rebuild requests require BullMQ Redis");
const reporter = await createProcessReporter(
	"search-service",
	"Search indexer",
);
let stopping = false;
let child: ChildProcess | undefined;
const stopSignal = new AbortController();
function stop() {
	stopping = true;
	stopSignal.abort();
	child?.kill("SIGTERM");
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

try {
	reporter.note("Waiting for Typesense");
	const deadline = Date.now() + healthTimeout * 1000;
	let ready = false;
	while (!stopping && Date.now() < deadline) {
		try {
			ready = (await fetch(endpoint, { signal: AbortSignal.timeout(1000) })).ok;
		} catch (error) {
			console.warn("search_indexer.health", {
				"search_indexer.result": "failed",
				"error.message": error instanceof Error ? error.message : String(error),
			});
		}
		if (ready) break;
		await delay(1000);
	}
	if (!ready && !stopping)
		throw new Error(`Timed out waiting for Typesense at ${endpoint}`);
	let requested = await claimSearchRebuildRequest(await getProcessRegistryClient());
	while (!stopping) {
		reporter.note("Rebuilding search index", "running");
		child = spawn(
			process.execPath,
			["--import", "tsx", "scripts/index-search.ts"],
			{ stdio: "inherit", env: { ...process.env, SEARCH_INDEXER_STRUCTURED_LOGS: "1" } },
		);
		const code = await new Promise<number | null>((resolve, reject) => {
			child!.once("error", reject);
			child!.once("exit", resolve);
		});
		child = undefined;
		if (stopping) break;
		if (code === 75) {
			reporter.note("Another rebuild holds the search lock; retrying", "idle");
			await delay(5000, undefined, { signal: stopSignal.signal }).catch((error) => {
				if (!stopping) throw error;
			});
			continue;
		}
		if (code !== 0) throw new Error(`Search indexing exited with code ${code}`);
		if (requested) {
			await completeSearchRebuildRequest(await getProcessRegistryClient(), requested);
			requested = null;
		}
		reporter.note(`Waiting ${interval}s until next rebuild`, "idle");
		try {
			const nextRun = Date.now() + interval * 1000;
			while (!stopping) {
				requested = await claimSearchRebuildRequest(await getProcessRegistryClient());
				if (requested) break;
				const remaining = nextRun - Date.now();
				if (remaining <= 0) break;
				await delay(Math.min(remaining, 2000), undefined, { signal: stopSignal.signal });
			}
		} catch (error) {
			if (!stopping) throw error;
		}
	}
	await reporter.finish("completed", "Search indexer stopped");
} catch (error) {
	await reporter.finish(
		"failed",
		error instanceof Error ? error.message : String(error),
	);
	throw error;
} finally {
	await closeScanQueue();
	await closeProcessRegistry();
}
