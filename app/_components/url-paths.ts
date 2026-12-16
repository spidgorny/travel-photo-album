function encodePathValue(value: string | number) {
	return String(value)
		.split("/")
		.filter(Boolean)
		.map((segment) => encodeURIComponent(segment));
}

export function buildApiPath(
	basePath: string,
	sectionName: string | number,
	...values: Array<string | number | undefined>
) {
	const encodedSegments = [encodeURIComponent(String(sectionName)), ...values.flatMap((value) =>
		value === undefined || value === null || value === "" ? [] : encodePathValue(value),
	)];
	return `${basePath}/${encodedSegments.join("/")}`;
}

export function buildHomeHref(sectionName: string, folderPath?: string) {
	const segments = [encodeURIComponent(sectionName), ...encodePathValue(folderPath ?? "")];
	return `/albums/${segments.join("/")}`;
}

export function buildDayAnchorId(date: string) {
	return `day-${date}`;
}

export function buildHomeDayHref(sectionName: string, folderPath: string | undefined, date: string) {
	return `${buildHomeHref(sectionName, folderPath)}#${buildDayAnchorId(date)}`;
}

export function createGoogleMapsHref(location: string) {
	return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}
