export function getMaxPhashDistance(value = process.env.MAX_PHASH_DISTANCE): number {
	if (value === undefined) {
		return 28;
	}

	if (!/^\d+$/.test(value) || Number(value) > 64) {
		throw new Error("MAX_PHASH_DISTANCE must be an integer between 0 and 64");
	}

	return Number(value);
}
