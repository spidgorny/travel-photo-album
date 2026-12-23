import { NextResponse } from "next/server";
import { jsonError } from "../../../lib/api/api-route";
import { queryPeopleDirectory } from "../../../lib/faces/people-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	try {
		const params = new URL(request.url).searchParams;
		const query = params.get("q")?.trim() ?? "";
		const tabInput = params.get("tab")?.trim().toLowerCase();
		const tab = tabInput === "known" || tabInput === "unknown" ? tabInput : "all";
		const page = Number(params.get("page") ?? 1);
		const limit = Number(params.get("limit") ?? 120);
		const result = await queryPeopleDirectory({
			tab,
			query,
			page: Number.isFinite(page) ? page : 1,
			pageSize: Number.isFinite(limit) ? limit : 120,
		});
		return NextResponse.json(result, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
