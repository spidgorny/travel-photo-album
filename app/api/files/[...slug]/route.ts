import { NextResponse } from "next/server";
import invariant from "tiny-invariant";
import { getConfig, type ConfigSection } from "../../../../lib/config/config";
import {
	getSectionById,
	getSectionIndex,
	isSafePathSegments,
	jsonError,
} from "../../../../lib/api/api-route";
import type { FilteredFileEntry } from "../../../../lib/media/files-types";
import { getFilteredFiles } from "../../../../lib/media/files";

interface FilesSuccessResponse {
	sectionInput?: string;
	sectionId: number;
	section: ConfigSection;
	files: FilteredFileEntry[];
}

interface RouteContext {
	params: Promise<{
		slug?: string[];
	}>;
}

export async function GET(request: Request, { params }: RouteContext) {
	try {
		const { slug = [] } = await params;
		const [sectionInput, ...filePath] = slug;
		if (!isSafePathSegments(filePath))
			return NextResponse.json({ status: "error", message: "Invalid media path" }, { status: 400 });
		const url = new URL(request.url);
		const sections = getConfig().sections;
		const section = getSectionById(sections, sectionInput ?? url.searchParams.get("section") ?? undefined);
		invariant(section, "section");
		const sectionId = getSectionIndex(sections, section);
		const files = (await getFilteredFiles(section, filePath)) as FilteredFileEntry[];

		return NextResponse.json<FilesSuccessResponse>(
			{ sectionInput, sectionId, section, files },
			{
				headers: {
					"Cache-Control": "no-store",
				},
			},
		);
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
