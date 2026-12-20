import { NextResponse } from "next/server";
import { getConfig } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	jsonError,
} from "../../../../lib/api/api-route";
import {
	checkUploadedFiles,
	type UploadCheckEntry,
} from "../../../../lib/uploads/upload-service";
import { requireUploadAuth } from "../../../../lib/uploads/upload-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CHECK_ENTRIES = 50_000;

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
		if (!Array.isArray(body.files)) {
			return NextResponse.json(
				{ status: "error", message: "files must be an array" },
				{ status: 400 },
			);
		}
		if (body.files.length > MAX_CHECK_ENTRIES) {
			return NextResponse.json(
				{
					status: "error",
					message: `Too many files to check; maximum is ${MAX_CHECK_ENTRIES}`,
				},
				{ status: 413 },
			);
		}
		const files: UploadCheckEntry[] = [];
		for (const raw of body.files) {
			if (!raw || typeof raw !== "object") {
				return NextResponse.json(
					{ status: "error", message: "Invalid file entry" },
					{ status: 400 },
				);
			}
			const entry = raw as Record<string, unknown>;
			const fileName =
				typeof entry.fileName === "string" ? entry.fileName.trim() : "";
			const sizeBytes = Number(entry.sizeBytes ?? 0);
			if (!fileName || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
				return NextResponse.json(
					{ status: "error", message: "Invalid file entry" },
					{ status: 400 },
				);
			}
			files.push({ fileName, sizeBytes });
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
		const result = await checkUploadedFiles({
			section: { ...section, id: sectionId },
			files,
		});
		return NextResponse.json(result, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
