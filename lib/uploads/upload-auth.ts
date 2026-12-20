import { NextResponse } from "next/server";

export function requireUploadAuth(request: Request) {
	const configured = process.env.UPLOAD_TOKEN?.trim();
	if (!configured) return null;
	const headerToken = request.headers.get("x-upload-token")?.trim();
	const bearer = request.headers
		.get("authorization")
		?.replace(/^Bearer\s+/i, "")
		.trim();
	const provided = headerToken || bearer;
	if (provided === configured) return null;
	return NextResponse.json(
		{ status: "error", message: "Unauthorized upload request" },
		{ status: 401, headers: { "Cache-Control": "no-store" } },
	);
}
