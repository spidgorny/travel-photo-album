export interface FilenameGroup {
	label: string;
	anchorId: string;
	indices: number[];
}

export interface FilenameNavigation {
	commonPrefix: string;
	groups: FilenameGroup[];
}

export function getFilenameNavigation(paths: string[]): FilenameNavigation {
	const names = paths.map((path) => path.split("/").at(-1) ?? path);
	const stems = names.map((name) => name.replace(/\.[^.]+$/, ""));
	let commonCharacters = Array.from(stems[0] ?? "");
	for (const stem of stems.slice(1)) {
		const characters = Array.from(stem);
		let length = 0;
		while (
			length < commonCharacters.length &&
			length < characters.length &&
			commonCharacters[length].toLocaleLowerCase() ===
				characters[length].toLocaleLowerCase()
		) {
			length++;
		}
		commonCharacters = commonCharacters.slice(0, length);
	}
	let commonPrefix = commonCharacters.join("");

	const firstTwo = new Set(
		stems.map((stem) =>
			Array.from(stem).slice(0, 2).join("").toLocaleUpperCase(),
		),
	);
	if (
		stems.length < 2 ||
		firstTwo.size !== 1 ||
		stems.some(
			(stem) =>
				!stem.slice(commonPrefix.length).replace(/^[^\p{L}\p{N}]+/u, ""),
		)
	) {
		commonPrefix = "";
	} else {
		const boundary = commonPrefix.match(/^(.*[^\p{L}\p{N}])/u)?.[1];
		if (boundary) {
			const boundaryLabels = new Set(
				stems.map((stem) =>
					Array.from(
						stem
							.slice(boundary.length)
							.replace(/^[^\p{L}\p{N}]+/u, "")
							.toLocaleUpperCase(),
					)
						.slice(0, 2)
						.join(""),
				),
			);
			if (boundaryLabels.size > 1) commonPrefix = boundary;
		}
	}

	const indices = names
		.map((_name, index) => index)
		.sort((left, right) =>
			names[left].localeCompare(names[right], undefined, {
				numeric: true,
				sensitivity: "base",
			}),
		);
	const groups = new Map<string, FilenameGroup>();
	for (const index of indices) {
		const suffix = stems[index]
			.slice(commonPrefix.length)
			.replace(/^[^\p{L}\p{N}]+/u, "");
		const label =
			Array.from(suffix.toLocaleUpperCase()).slice(0, 2).join("") || "#";
		const existing = groups.get(label);
		if (existing) {
			existing.indices.push(index);
		} else {
			const anchorId = `filename-${Array.from(label)
				.map((character) => character.codePointAt(0)?.toString(16))
				.join("-")}`;
			groups.set(label, { label, anchorId, indices: [index] });
		}
	}
	return { commonPrefix, groups: [...groups.values()] };
}
