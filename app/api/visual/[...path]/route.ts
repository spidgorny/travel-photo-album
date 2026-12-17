import { NextResponse } from "next/server";
import invariant from "tiny-invariant";
import { getConfig } from "../../../../lib/config/config";
import { getSectionById, isSafePathSegments, jsonError } from "../../../../lib/api/api-route";
import { readStoredMetaForFile } from "../../../../lib/media/file-meta";
import {
	ensureSectionThumb,
	isSupportedMediaPath,
	readStoredSectionThumb,
} from "../../../../lib/media/thumb-store";
import { SearchIndexUnavailableError } from "../../../../lib/search/search-index";
import {
	indexVisualThumbnail,
	readThumbnailBuffer,
	resolveVisualDate,
} from "../../../../lib/search/visual-indexing";
import {
	getVisualEmbedding,
	getVisualModelId,
	visualDocumentId,
} from "../../../../lib/search/visual-search";

interface RouteContext {
	params: Promise<{
		path?: string[];
	}>;
}

export async function GET(_request: Request, { params }: RouteContext) {
	const { path: pathSegments = [] } = await params;
	const [sectionInput, ...filePath] = pathSegments;
	if (!filePath.length || !isSafePathSegments(filePath)) {
		return NextResponse.json({ status: "error", message: "Invalid media path" }, { status: 400 });
	}

	const section = getSectionById(getConfig().sections, sectionInput);
	if (!section) {
		return NextResponse.json({ status: "error", message: "Section not found" }, { status: 404 });
	}

	try {
		const model = await getVisualModelId();
		const relative = filePath.join("/");
		const saved = await getVisualEmbedding(model, visualDocumentId(section.name, relative));
		return NextResponse.json(
			{
				available: true,
				model,
				indexed: Boolean(saved),
				dimensions: saved?.embedding.length ?? 0,
				vector: saved?.embedding ?? null,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		if (error instanceof SearchIndexUnavailableError) {
			return NextResponse.json(
				{
					available: false,
					model: null,
					indexed: false,
					dimensions: 0,
					vector: null,
					reason: error.message,
				},
				{ headers: { "Cache-Control": "no-store" } },
			);
		}
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}

export async function POST(_request: Request, { params }: RouteContext) {
	const { path: pathSegments = [] } = await params;
	const [sectionInput, ...filePath] = pathSegments;
	if (!filePath.length || !isSafePathSegments(filePath)) {
		return NextResponse.json({ status: "error", message: "Invalid media path" }, { status: 400 });
	}

	try {
		const section = getSectionById(getConfig().sections, sectionInput);
		invariant(section, "section not found");
		if (!isSupportedMediaPath(filePath)) {
			return NextResponse.json(
				{ status: "error", message: "Unsupported media file" },
				{ status: 400 },
			);
		}

		const model = await getVisualModelId();
		const storedThumb = await readStoredSectionThumb(section, filePath, undefined, undefined);
		const thumb = storedThumb ?? (await ensureSectionThumb(section, filePath, undefined, undefined));
		const buffer = await readThumbnailBuffer(thumb);

		const meta = await readStoredMetaForFile(section, filePath);
		const date = await resolveVisualDate({
			section,
			filePath,
			meta,
			allowFileStat: true,
		});

		const result = await indexVisualThumbnail({
			section,
			filePath,
			date,
			buffer,
			force: true,
			model,
		});

		return NextResponse.json(
			{
				ok: true,
				available: true,
				model: result.model,
				indexed: true,
				dimensions: result.dimensions,
				vector: result.embedding,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		if (error instanceof SearchIndexUnavailableError) {
			return NextResponse.json({ status: "error", message: error.message }, { status: 503 });
		}
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
