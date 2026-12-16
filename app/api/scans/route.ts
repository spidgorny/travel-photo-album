import { NextResponse } from "next/server";
import { getConfig } from "../../../lib/config/config";
import {
	enqueueFolderScan,
	getScanQueue,
	getScanRecords,
} from "../../../lib/media/scan-queue";
import { validateScanFolder } from "../../../lib/media/scan-path";
import { getTrackedProcesses } from "../../../lib/system/process-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function bounded<T>(promise: Promise<T>, message: string): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), 3000);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

export async function GET() {
	const queue = getScanQueue();
	if (!queue)
		return NextResponse.json(
			{ message: "Scan queue is not configured" },
			{ status: 503 },
		);
	try {
		const [scans, workers, processes] = await bounded(
			Promise.all([
				getScanRecords(queue),
				queue.getWorkers(),
				getTrackedProcesses(),
			]),
			"Redis did not respond",
		);
		return NextResponse.json(
			{ scans, workers: workers.length, processes },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return NextResponse.json(
			{ message: error instanceof Error ? error.message : String(error) },
			{ status: 503 },
		);
	}
}

export async function POST(request: Request) {
	let input: unknown;
	try {
		input = await request.json();
	} catch {
		return NextResponse.json({ message: "Invalid JSON" }, { status: 400 });
	}
	if (
		!input ||
		typeof input !== "object" ||
		!("section" in input) ||
		typeof input.section !== "string" ||
		!("folder" in input)
	) {
		return NextResponse.json(
			{ message: "Expected a collection name and folder segments" },
			{ status: 400 },
		);
	}
	const section = getConfig().sections.find(
		(item) => item.name === input.section,
	);
	if (!section)
		return NextResponse.json(
			{ message: "Collection not found" },
			{ status: 404 },
		);
	let folder: string[];
	try {
		folder = await validateScanFolder(section, input.folder);
	} catch (error) {
		return NextResponse.json(
			{ message: error instanceof Error ? error.message : String(error) },
			{ status: 400 },
		);
	}
	const queue = getScanQueue();
	if (!queue)
		return NextResponse.json(
			{ message: "Scan queue is not configured" },
			{ status: 503 },
		);
	try {
		const workers = await bounded(queue.getWorkers(), "Redis did not respond");
		if (!workers.length)
			return NextResponse.json(
				{ message: "No scan worker is running; start the media worker" },
				{ status: 503 },
			);
		const result = await bounded(
			enqueueFolderScan(queue, { section: section.name, folder }),
			"Scan submission timed out; check scan history before retrying",
		);
		return NextResponse.json(result, { status: result.duplicate ? 200 : 202 });
	} catch (error) {
		return NextResponse.json(
			{ message: error instanceof Error ? error.message : String(error) },
			{ status: 503 },
		);
	}
}
