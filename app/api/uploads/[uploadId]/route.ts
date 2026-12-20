import { NextResponse } from "next/server";
import {
	appendUploadChunk,
	cancelUpload,
	getUploadStatus,
	UploadHttpError,
} from "../../../../lib/uploads/upload-service";
import { requireUploadAuth } from "../../../../lib/uploads/upload-auth";
import { jsonError } from "../../../../lib/api/api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
	params: Promise<{ uploadId?: string }>;
}

function handleUploadError(error: unknown) {
	if (error instanceof UploadHttpError) {
		return NextResponse.json(
			{ status: "error", message: error.message, ...error.extra },
			{ status: error.status, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.json(jsonError(error), { status: 500 });
}

export async function GET(request: Request, { params }: RouteContext) {
	const unauthorized = requireUploadAuth(request);
	if (unauthorized) return unauthorized;
	try {
		const { uploadId = "" } = await params;
		return NextResponse.json(await getUploadStatus(uploadId), {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return handleUploadError(error);
	}
}

export async function PUT(request: Request, { params }: RouteContext) {
	const unauthorized = requireUploadAuth(request);
	if (unauthorized) return unauthorized;
	try {
		const { uploadId = "" } = await params;
		const offset = Number(new URL(request.url).searchParams.get("offset"));
		const body = Buffer.from(await request.arrayBuffer());
		const result = await appendUploadChunk({ uploadId, offset, chunk: body });
		return NextResponse.json(result, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return handleUploadError(error);
	}
}

export async function DELETE(request: Request, { params }: RouteContext) {
	const unauthorized = requireUploadAuth(request);
	if (unauthorized) return unauthorized;
	try {
		const { uploadId = "" } = await params;
		await cancelUpload(uploadId);
		return NextResponse.json(
			{ status: "ok", deleted: true },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return handleUploadError(error);
	}
}
