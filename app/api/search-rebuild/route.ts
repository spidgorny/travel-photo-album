import { NextResponse } from "next/server";
import { getScanQueue } from "../../../lib/media/scan-queue";
import { requestSearchRebuild } from "../../../lib/search/rebuild-request";
import {
	getProcessRegistryClient,
	getTrackedProcesses,
} from "../../../lib/system/process-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
	const queue = getScanQueue();
	if (!queue) {
		return NextResponse.json(
			{ message: "Redis is not configured" },
			{ status: 503 },
		);
	}
	try {
		const processes = await getTrackedProcesses();
		if (
			!processes.some(
				(process) =>
					process.kind === "search-service" &&
					(process.state === "running" || process.state === "idle"),
			)
		) {
			return NextResponse.json(
				{
					message:
						"Search indexer is not running; start the search-indexer service",
				},
				{ status: 503 },
			);
		}
		const accepted = await requestSearchRebuild(
			await getProcessRegistryClient(),
		);
		return NextResponse.json(
			{ queued: true, duplicate: !accepted },
			{ status: accepted ? 202 : 200 },
		);
	} catch (error) {
		return NextResponse.json(
			{ message: error instanceof Error ? error.message : String(error) },
			{ status: 503 },
		);
	}
}
