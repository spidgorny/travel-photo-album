import { NextResponse } from "next/server";
import { getConfig } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	jsonError,
} from "../../../../lib/api/api-route";
import {
	initUpload,
	UploadHttpError,
} from "../../../../lib/uploads/upload-service";
import { requireUploadAuth } from "../../../../lib/uploads/upload-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	const unauthorized = requireUploadAuth(request);
	if (unauthorized) return unauthorized;
	try {
		const body = (await request.json()) as Record<string, unknown>;
		const sectionInput =
			typeof body.section === "string" ? body.section.trim() : "";
		if (!sectionInput) {
			return NextResponse.json(
				{ status: "error", message: "section is required" },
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
		const result = await initUpload({
			section,
			sectionId,
			fileName: body.fileName,
			totalSize: body.totalSize,
			sha256: body.sha256,
			takenAt: body.takenAt,
		});
		return NextResponse.json(result, {
			status: 201,
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		if (error instanceof UploadHttpError) {
			return NextResponse.json(
				{ status: "error", message: error.message, ...error.extra },
				{ status: error.status },
			);
		}
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
