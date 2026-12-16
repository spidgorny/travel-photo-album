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
		console.error("process-info: unable to read queues", error);
		return NextResponse.json(
			{ message: "Unable to read process status" },
			{ status: 503 },
		);
	}
}
