import { NextResponse } from "next/server";
import { getConfig } from "../../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	jsonError,
} from "../../../../../lib/api/api-route";
import {
	completeUpload,
	UploadHttpError,
} from "../../../../../lib/uploads/upload-service";
import { requireUploadAuth } from "../../../../../lib/uploads/upload-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
	params: Promise<{ uploadId?: string }>;
}

export async function POST(request: Request, { params }: RouteContext) {
	const unauthorized = requireUploadAuth(request);
	if (unauthorized) return unauthorized;
	try {
		const { uploadId = "" } = await params;
		const body = (await request.json().catch(() => ({}))) as {
			section?: unknown;
		};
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
		const result = await completeUpload({ uploadId, section, sectionId });
		return NextResponse.json(result.asset, {
			status: result.status,
			headers: {
				"Cache-Control": "no-store",
				"X-Upload-Duplicate": String(result.duplicate),
			},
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
