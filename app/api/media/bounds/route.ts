import { NextResponse } from "next/server";
import { getConfig } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	jsonError,
} from "../../../../lib/api/api-route";
import { getSectionBounds } from "../../../../lib/media/timeline";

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
		const bounds = await getSectionBounds({ ...section, id: sectionId });
		return NextResponse.json(
			{
				sectionId,
				sectionName: section.name,
				...bounds,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
