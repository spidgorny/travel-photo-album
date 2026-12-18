import { NextResponse } from "next/server";
import { jsonError } from "../../../../../lib/api/api-route";
import { mergePeople } from "../../../../../lib/faces/people-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
	params: Promise<{
		personId?: string;
	}>;
}

export async function POST(request: Request, { params }: RouteContext) {
	try {
		const { personId = "" } = await params;
		const body = (await request.json()) as { sourceId?: unknown };
		const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
		if (!sourceId) {
			return NextResponse.json(
				{ status: "error", message: "sourceId is required" },
				{ status: 400 },
			);
		}
		const person = await mergePeople(personId, sourceId);
		return NextResponse.json(
			{ person },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const status = /not found/i.test(message) ? 404 : 400;
		return NextResponse.json(jsonError(error), { status });
	}
}
