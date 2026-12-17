import { NextResponse } from "next/server";
import { getSystemHealth } from "../../../../lib/system/service-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
	const snapshot = await getSystemHealth();
	return NextResponse.json(snapshot, {
		headers: {
			"Cache-Control": "no-store",
		},
	});
}
