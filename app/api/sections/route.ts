import { NextResponse } from "next/server";
import { getConfig } from "../../../lib/config/config";
import { jsonError } from "../../../lib/api/api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
	try {
		const sections = getConfig().sections.map((section, index) => ({
			id: index,
			name: section.name,
		}));
		return NextResponse.json(
			{ sections },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
