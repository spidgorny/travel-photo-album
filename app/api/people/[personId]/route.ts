import { NextResponse } from "next/server";
import { jsonError } from "../../../../lib/api/api-route";
import {
	getPersonPhotoGroups,
	getPersonSummary,
	renamePerson,
} from "../../../../lib/faces/people-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
	params: Promise<{
		personId?: string;
	}>;
}

export async function GET(_request: Request, { params }: RouteContext) {
	try {
		const { personId = "" } = await params;
		const person = await getPersonSummary(personId);
		if (!person) {
			return NextResponse.json(
				{ status: "error", message: "Person not found" },
				{ status: 404 },
			);
		}
		const groups = await getPersonPhotoGroups(personId);
		return NextResponse.json(
			{ person, groups },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}

export async function PATCH(request: Request, { params }: RouteContext) {
	try {
		const { personId = "" } = await params;
		const body = (await request.json()) as { name?: unknown };
		if (typeof body.name !== "string" || !body.name.trim()) {
			return NextResponse.json(
				{ status: "error", message: "name must be a non-empty string" },
				{ status: 400 },
			);
		}
		const person = await renamePerson(personId, body.name);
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
