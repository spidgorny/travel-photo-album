import fs from "fs";
import { Readable } from "stream";
import mime from "mime-types";
import invariant from "tiny-invariant";
import { getConfig, type ConfigSection } from "../../../../lib/config/config";
import {
	getSectionById,
	isSafePathSegments,
	jsonError,
} from "../../../../lib/api/api-route";
import { joinContainedSectionPath } from "../../../../lib/media/files";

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

export async function GET(_request: Request, { params }: RouteContext) {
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
		if (fullPath.toLowerCase().endsWith("mp4")) {
			throw new Error("MP4 preview");
		}
		const mimeType = mime.lookup(fullPath) || "application/octet-stream";
		const stat = fs.statSync(fullPath);
		const etag = createStatEtag(stat);
		if (_request.headers.get("if-none-match") === etag) {
			return new Response(null, {
				status: 304,
				headers: {
					"Cache-Control": "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
					"Access-Control-Allow-Origin": "*",
					ETag: etag,
				},
			});
		}
		const stream = fs.createReadStream(fullPath);

		return new Response(Readable.toWeb(stream) as ReadableStream, {
			status: 200,
			headers: {
				"Content-Type": mimeType,
				"Cache-Control": "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
				"Access-Control-Allow-Origin": "*",
				ETag: etag,
			},
		});
	} catch (error) {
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

function createStatEtag(stat: fs.Stats) {
	return `"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
}
