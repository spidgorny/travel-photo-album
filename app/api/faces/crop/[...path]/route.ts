import { NextResponse } from "next/server";
import invariant from "tiny-invariant";
import { getConfig } from "../../../../../lib/config/config";
import {
	getSectionById,
	isSafePathSegments,
	jsonError,
} from "../../../../../lib/api/api-route";
import { getFaceCropBuffer } from "../../../../../lib/faces/face-crop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
	params: Promise<{
		path?: string[];
	}>;
}

const corsHeaders = {
	"Access-Control-Allow-Origin": "*",
	"Cache-Control": "public, max-age=31536000, immutable, s-maxage=31536000",
};

export async function GET(request: Request, { params }: RouteContext) {
	try {
		const { path: pathSegments = [] } = await params;
		const [sectionInput, ...filePath] = pathSegments;
		if (!filePath.length || !isSafePathSegments(filePath)) {
			return NextResponse.json(
				{ status: "error", message: "Invalid media path" },
				{ status: 400 },
			);
		}
		const section = getSectionById(getConfig().sections, sectionInput);
		invariant(section, "section");
		invariant(section.path, "section.path");
		const requestUrl = new URL(request.url);
		const faceId = requestUrl.searchParams.get("faceId")?.trim() ?? "";
		if (!faceId) {
			return NextResponse.json(
				{ status: "error", message: "faceId is required" },
				{ status: 400 },
			);
		}
		const size = Number(requestUrl.searchParams.get("size") ?? 192);
		const buffer = await getFaceCropBuffer({
			section,
			filePath,
			faceId,
			size: Number.isFinite(size) ? size : 192,
		});
		if (!buffer) {
			return NextResponse.json(
				{ status: "error", message: "Face not found" },
				{ status: 404 },
			);
		}
		return new Response(new Uint8Array(buffer), {
			status: 200,
			headers: {
				"Content-Type": "image/jpeg",
				...corsHeaders,
			},
		});
	} catch (error) {
		const payload = jsonError(error);
		const status = /Face not found|ENOENT/.test(payload.message) ? 404 : 500;
		return NextResponse.json(payload, { status });
	}
}
