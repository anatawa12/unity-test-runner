import { afterEach, describe, expect, test, vi } from "vitest";
import {
	findUnityArchives,
	isSupportedByDefaultImage,
} from "../src/unity-release.js";

const release = (version: string) => ({
	version,
	downloads: [
		{
			url: `https://example.com/${version}.tar.xz`,
			integrity: "md5-AAAA",
			type: "TAR_XZ",
			platform: "LINUX",
			architecture: "X86_64",
			modules: [
				{
					id: "linux-il2cpp",
					url: "https://example.com/il2cpp.tar.xz",
					integrity: "md5-BBBB",
					type: "TAR_XZ",
					destination:
						"{UNITY_PATH}/Editor/Data/PlaybackEngines/LinuxStandaloneSupport",
				},
				{
					id: "windows-mono",
					url: "https://example.com/windows.pkg",
					integrity: "md5-CCCC",
					type: "PKG",
					destination:
						"{UNITY_PATH}/Editor/Data/PlaybackEngines/WindowsStandaloneSupport",
				},
				{
					id: "bad-destination",
					url: "https://example.com/bad.pkg",
					integrity: "md5-EEEE",
					type: "PKG",
					destination: "{UNITY_PATH}",
				},
				{
					id: "documentation",
					url: "https://example.com/doc.zip",
					integrity: "md5-DDDD",
					type: "ZIP",
				},
			],
		},
	],
});

const mockResponses = (...responses: Response[]) => {
	const mock = vi.fn<typeof fetch>();
	for (const response of responses) mock.mockResolvedValueOnce(response);
	vi.stubGlobal("fetch", mock);
	return mock;
};

afterEach(() => vi.unstubAllGlobals());

test.each([
	["2021.3.45f1", false],
	["2022.1.24f1", false],
	["2022.2.0f1", true],
	["2022.3.22f1", true],
	["6000.7.0f1", true],
	["7000.0.0b1", true],
])("isSupportedByDefaultImage(%s) is %s", (version, expected) => {
	expect(isSupportedByDefaultImage(version)).toBe(expected);
});

describe("findUnityArchives", () => {
	test("selects the exactly matching version", async () => {
		mockResponses(
			Response.json({
				results: [release("6000.7.0f10"), release("6000.7.0f1")],
			}),
		);
		expect(await findUnityArchives("6000.7.0f1", [], 0)).toEqual([
			{
				url: "https://example.com/6000.7.0f1.tar.xz",
				integrity: "md5-AAAA",
				type: "TAR_XZ",
				destination: "",
			},
		]);
	});

	test("resolves where modules are extracted", async () => {
		mockResponses(Response.json({ results: [release("6000.7.0f1")] }));
		const archives = await findUnityArchives(
			"6000.7.0f1",
			["linux-il2cpp", "windows-mono"],
			0,
		);
		expect(archives.map((x) => [x.type, x.destination])).toEqual([
			["TAR_XZ", ""],
			["TAR_XZ", ""],
			["PKG", "Editor/Data/PlaybackEngines/WindowsStandaloneSupport"],
		]);
	});

	test.each([
		["unknown", "Available modules: linux-il2cpp"],
		["documentation", "ZIP"],
		["bad-destination", "unexpected destination"],
	])("rejects module %s", async (id, message) => {
		mockResponses(Response.json({ results: [release("6000.7.0f1")] }));
		await expect(findUnityArchives("6000.7.0f1", [id], 0)).rejects.toThrow(
			message,
		);
	});

	test("retries on error responses and empty results", async () => {
		const mock = mockResponses(
			new Response(null, { status: 429 }),
			Response.json({ results: [] }),
			Response.json({ results: [release("6000.7.0f1")] }),
		);
		await findUnityArchives("6000.7.0f1", [], 0);
		expect(mock).toHaveBeenCalledTimes(3);
	});
});
