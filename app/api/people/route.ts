import { NextResponse } from "next/server";
import { jsonError } from "../../../lib/api/api-route";
import { listPeopleSummaries } from "../../../lib/faces/people-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	try {
		const query = new URL(request.url).searchParams.get("q")?.trim().toLowerCase() ?? "";
		let people = await listPeopleSummaries();
		if (query) {
			people = people.filter((person) =>
				[person.displayName, person.name, ...person.aliases]
					.join(" ")
					.toLowerCase()
					.includes(query),
			);
		}
		return NextResponse.json({ people }, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		return NextResponse.json(jsonError(error), { status: 500 });
	}
}
