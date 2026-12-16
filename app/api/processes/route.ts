import { NextResponse } from "next/server";
import { getProcessInfo } from "../../../lib/system/process-info";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
	try {
		return NextResponse.json(
			{ queues: await getProcessInfo(), updatedAt: new Date().toISOString() },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		console.error("process_info.read", {
			"process_info.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		return NextResponse.json(
			{ message: "Unable to read process status" },
			{ status: 503 },
		);
	}
}
