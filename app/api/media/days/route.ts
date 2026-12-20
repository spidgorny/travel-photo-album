import { NextResponse } from "next/server";
import { getConfig } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	jsonError,
} from "../../../../lib/api/api-route";
import { parseDayKey } from "../../../../lib/media/files";
import { querySectionDays } from "../../../../lib/media/timeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	try {
		const url = new URL(request.url);
		const sectionInput = url.searchParams.get("section")?.trim();
		if (!sectionInput) {
			return NextResponse.json(
				{ status: "error", message: "section query parameter is required" },
				{ status: 400 },
			);
		}
		const sections = getConfig().sections;
		const section = getSectionById(sections, sectionInput);
		if (!section) {
			return NextResponse.json(
				{ status: "error", message: `Section not found: ${sectionInput}` },
				{ status: 404 },
			);
		}
		const sectionId = getSectionIndex(sections, section);
		const limitValue = Number(url.searchParams.get("limit") ?? 100);
		const limit =
			Number.isFinite(limitValue) && limitValue > 0
				? Math.min(200, Math.floor(limitValue))
				: 100;
		const fromInput = url.searchParams.get("from");
		const toInput = url.searchParams.get("to");
		const from = fromInput ? parseDayKey(fromInput) : null;
		const to = toInput ? parseDayKey(toInput) : null;
		if ((fromInput && !from) || (toInput && !to)) {
			return NextResponse.json(
				{ status: "error", message: "from/to must be YYYY-MM-DD dates" },
				{ status: 400 },
			);
		}
		const result = await querySectionDays({
			section: { ...section, id: sectionId },
			cursor: url.searchParams.get("cursor"),
			limit,
			from,
			to,
		});
		return NextResponse.json(result, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
