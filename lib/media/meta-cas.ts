const compareAndSetScript = `
for i, key in ipairs(KEYS) do
	local actual = redis.call("GET", key)
	local present = ARGV[2 * i - 1]
	local expected = ARGV[2 * i]
	if (present == "0" and actual) or (present == "1" and actual ~= expected) then
		return 0
	end
end
for _, key in ipairs(KEYS) do
	redis.call("SET", key, ARGV[2 * #KEYS + 1])
end
return 1
`;

export async function compareAndSetMetaBlobs(
	client: {
		eval(
			script: string,
			options: { keys: string[]; arguments: string[] },
		): Promise<unknown>;
	},
	keys: string[],
	expected: (string | null)[],
	value: string,
) {
	const args = expected.flatMap((raw) =>
		raw === null ? ["0", ""] : ["1", raw],
	);
	return (
		Number(
			await client.eval(compareAndSetScript, {
				keys,
				arguments: [...args, value],
			}),
		) === 1
	);
}
