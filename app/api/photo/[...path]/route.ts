import invariant from "tiny-invariant";
import { getConfig, type ConfigSection } from "../../../../lib/config/config";
import {
	getSectionById,
	isSafePathSegments,
	jsonError,
} from "../../../../lib/api/api-route";
import { joinContainedSectionPath } from "../../../../lib/media/files";
import {
	buildMediaResponse,
	MediaStreamError,
} from "../../../../lib/media/media-stream";

interface PhotoErrorResponse {
	sectionId?: string;
	section?: ConfigSection;
	fullPath?: string;
	status: "error";
	message: string;
	stack?: string[];
}

interface RouteContext {
	params: Promise<{
		path?: string[];
	}>;
}

export async function GET(request: Request, { params }: RouteContext) {
	const { path: pathSegments = [] } = await params;
	const [sectionInput, ...filePath] = pathSegments;
	if (!filePath.length || !isSafePathSegments(filePath))
		return Response.json({ status: "error", message: "Invalid media path" }, { status: 400 });
	let fullPath: string | undefined;
	let section: ConfigSection | undefined;

	try {
		section = getSectionById(getConfig().sections, sectionInput);
		invariant(section, "section");
		invariant(section.path, "section.path");
		fullPath = joinContainedSectionPath(section.path, filePath);
		return await buildMediaResponse(request, fullPath);
	} catch (error) {
		if (error instanceof MediaStreamError) {
			return Response.json(
				{ status: "error", message: error.message },
				{ status: error.status, headers: { "Access-Control-Allow-Origin": "*" } },
			);
		}
		return Response.json(
			jsonError(error, {
				sectionId: sectionInput,
				section,
				fullPath,
			}) as PhotoErrorResponse,
			{ status: 500, headers: { "Access-Control-Allow-Origin": "*" } },
		);
	}
}
