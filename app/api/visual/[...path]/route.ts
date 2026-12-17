import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { NextResponse } from "next/server";
import invariant from "tiny-invariant";
import { getConfig } from "../../../../lib/config/config";
import { getSectionById, isSafePathSegments, jsonError } from "../../../../lib/api/api-route";
import { getStoredMetaDate, readStoredMetaForFile } from "../../../../lib/media/file-meta";
import { joinContainedSectionPath } from "../../../../lib/media/files";
import {
	ensureSectionThumb,
	isSupportedMediaPath,
	readStoredSectionThumb,
} from "../../../../lib/media/thumb-store";
import { SearchIndexUnavailableError } from "../../../../lib/search/search-index";
import {
	ensureVisualCollection,
	getVisualEmbedding,
	getVisualModelId,
	upsertVisualDocument,
	visualDocumentId,
	visualEmbedding,
} from "../../../../lib/search/visual-search";

interface RouteContext {
	params: Promise<{
		path?: string[];
	}>;
}

async function readThumbBuffer(thumb: {
	kind: string;
	buffer?: Buffer;
	path?: string;
}): Promise<Buffer> {
	if (thumb.kind === "buffer" && thumb.buffer?.length) {
		return thumb.buffer;
	}
	if (thumb.path) {
		return fs.readFile(thumb.path);
	}
	throw new Error("Thumbnail payload missing");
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
		const buffer = await readThumbBuffer(thumb);

		const embedding = await visualEmbedding("image", buffer.toString("base64"));
		if (embedding.model_id !== model) {
			throw new Error("SigLIP model changed during vectorization");
		}

		const relative = filePath.join("/");
		const meta = await readStoredMetaForFile(section, filePath);
		let date = "undated";
		if (section.path) {
			const fullPath = joinContainedSectionPath(section.path, filePath);
			const storedDate = getStoredMetaDate(fullPath, meta);
			if (storedDate) {
				date = storedDate;
			} else {
				const stat = await fs.stat(fullPath).catch(() => null);
				if (stat) {
					date = stat.mtime.toISOString().slice(0, 10);
				}
			}
		} else if (typeof meta?.date === "string" && meta.date) {
			date = meta.date;
		}

		const fingerprint = createHash("sha256")
			.update(model)
			.update(date)
			.update(buffer)
			.digest("hex");

		await ensureVisualCollection(model, embedding.vector.length);
		await upsertVisualDocument(
			model,
			section.name,
			relative,
			date,
			fingerprint,
			embedding.vector,
		);

		return NextResponse.json(
			{
				ok: true,
				available: true,
				model,
				indexed: true,
				dimensions: embedding.vector.length,
				vector: embedding.vector,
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
