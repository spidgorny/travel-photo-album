import { NextResponse } from "next/server";
import { jsonError } from "../../../../lib/api/api-route";
import { mergePeopleMany } from "../../../../lib/faces/people-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	try {
		const body = (await request.json()) as {
			personIds?: unknown;
			targetId?: unknown;
			name?: unknown;
		};
		if (!Array.isArray(body.personIds)) {
			return NextResponse.json(
				{ status: "error", message: "personIds must be an array" },
				{ status: 400 },
			);
		}
		const personIds = body.personIds.filter(
			(id): id is string => typeof id === "string" && id.trim().length > 0,
		);
		const targetId =
			typeof body.targetId === "string" && body.targetId.trim()
				? body.targetId.trim()
				: undefined;
		const name = typeof body.name === "string" ? body.name : undefined;
		const result = await mergePeopleMany({ personIds, targetId, name });
		return NextResponse.json(result, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const status = /not found/i.test(message) ? 404 : 400;
		return NextResponse.json(jsonError(error), { status });
	}
}
