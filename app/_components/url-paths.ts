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

export const PHOTO_QUERY_PARAM = "photo";
export const PHOTO_DAY_QUERY_PARAM = "day";
export const PHOTO_SECTION_QUERY_PARAM = "section";

export function normalizeSafeRelativePhotoPath(value: string | null | undefined): string | null {
	if (!value) {
		return null;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return null;
	}
	const segments = trimmed.split("/").filter(Boolean);
	if (!segments.length) {
		return null;
	}
	const isSafe = segments.every(
		(segment) =>
			segment.length > 0 &&
			!segment.startsWith(".") &&
			!segment.includes("\\") &&
			!segment.includes("\0"),
	);
	return isSafe ? segments.join("/") : null;
}

export function buildPhotoUrl(
	pathname: string,
	searchParams: URLSearchParams | { toString(): string },
	photo: { path: string; day?: string; section?: string } | null,
	hash = "",
) {
	const nextSearchParams = new URLSearchParams(searchParams.toString());
	if (photo?.path) {
		nextSearchParams.set(PHOTO_QUERY_PARAM, photo.path);
		if (photo.day) {
			nextSearchParams.set(PHOTO_DAY_QUERY_PARAM, photo.day);
		} else {
			nextSearchParams.delete(PHOTO_DAY_QUERY_PARAM);
		}
		if (photo.section) {
			nextSearchParams.set(PHOTO_SECTION_QUERY_PARAM, photo.section);
		} else {
			nextSearchParams.delete(PHOTO_SECTION_QUERY_PARAM);
		}
	} else {
		nextSearchParams.delete(PHOTO_QUERY_PARAM);
		nextSearchParams.delete(PHOTO_DAY_QUERY_PARAM);
		nextSearchParams.delete(PHOTO_SECTION_QUERY_PARAM);
	}
	const queryString = nextSearchParams.toString();
	return `${pathname}${queryString ? `?${queryString}` : ""}${hash}`;
}

export function createGoogleMapsHref(location: string) {
	return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}
