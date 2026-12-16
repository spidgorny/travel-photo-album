function modelNameWithTag(name: string) {
	return name.slice(name.lastIndexOf("/") + 1).includes(":")
		? name
		: `${name}:latest`;
}

export async function ensureOllamaModel(baseUrl: string, model: string) {
	const base = `${baseUrl.replace(/\/+$/, "")}/`;
	const tagsUrl = new URL("api/tags", base);
	const tagsResponse = await fetch(tagsUrl, {
		signal: AbortSignal.timeout(10_000),
	});
	if (!tagsResponse.ok) {
		throw new Error(`Ollama model list returned HTTP ${tagsResponse.status}`);
	}
	const payload: unknown = await tagsResponse.json();
	if (
		!payload ||
		typeof payload !== "object" ||
		!("models" in payload) ||
		!Array.isArray(payload.models)
	) {
		throw new Error("Ollama returned an invalid model list");
	}
	const wanted = modelNameWithTag(model);
	if (
		payload.models.some(
			(entry: unknown) =>
				typeof entry === "object" &&
				entry !== null &&
				"name" in entry &&
				typeof entry.name === "string" &&
				modelNameWithTag(entry.name) === wanted,
		)
	) {
		return;
	}

	throw new Error(`Ollama model ${model} is not installed`);
}
