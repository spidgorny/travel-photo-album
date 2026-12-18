export function buildFaceCropPath(
	sectionName: string,
	filePath: string | string[],
	faceId: string,
	size = 192,
) {
	const segments = Array.isArray(filePath) ? filePath : filePath.split("/").filter(Boolean);
	const encoded = [sectionName, ...segments].map((segment) => encodeURIComponent(segment)).join("/");
	const query = new URLSearchParams({ faceId, size: String(size) });
	return `/api/faces/crop/${encoded}?${query.toString()}`;
}

export function buildPersonHref(personId: string) {
	return `/people/${encodeURIComponent(personId)}`;
}
