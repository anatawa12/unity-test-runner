const releasesApi =
	"https://services.api.unity.com/unity/editor/release/v1/releases";
const maxAttempts = 4;

export interface UnityArchive {
	url: string;
	integrity: string;
	type: string;
	/** relative to the Unity installation */
	destination: string;
}

interface Download {
	url: string;
	integrity?: string | null;
	type: string;
}

interface Release {
	version: string;
	downloads: (Download & {
		platform: string;
		architecture: string;
		modules: (Download & { id: string; destination?: string | null })[];
	})[];
}

// Script compilation of 2022.1 or older hangs on glibc 2.38 or later
// https://sourceware.org/bugzilla/show_bug.cgi?id=31841
export function isSupportedByDefaultImage(unityVersion: string): boolean {
	const [major, minor] = unityVersion.split(".").map(Number);
	return major > 2022 || (major === 2022 && minor >= 2);
}

export async function findUnityArchives(
	unityVersion: string,
	modules: string[],
	retryDelayMs = 5000,
): Promise<UnityArchive[]> {
	const url = `${releasesApi}?${new URLSearchParams({
		version: unityVersion,
		platform: "LINUX",
		architecture: "X86_64",
		limit: "25",
	})}`;

	const release = await retry(retryDelayMs, async () => {
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok)
			throw new Error(`Unity Release API returned ${response.status}`);
		const { results } = (await response.json()) as { results: Release[] };
		// version parameter is a full text search
		const release = results.find((x) => x.version === unityVersion);
		// The API also returns an empty list on internal errors, so this is retried
		if (!release)
			throw new Error(`Unity Release API did not return ${unityVersion}`);
		return release;
	});

	const editor = release.downloads.find(
		(x) => x.platform === "LINUX" && x.architecture === "X86_64",
	);
	if (!editor) throw new Error(`Unity ${unityVersion} has no Linux Editor`);

	return [
		toArchive("Unity Editor", editor, ""),
		...modules.map((id) => {
			const module = editor.modules.find((x) => x.id === id);
			if (!module)
				throw new Error(
					`Unity ${unityVersion} has no module '${id}'. Available modules: ${editor.modules.map((x) => x.id).join(", ")}`,
				);
			return toArchive(`Module '${id}'`, module, module.destination ?? "");
		}),
	];
}

function toArchive(
	name: string,
	{ url, integrity, type }: Download,
	destination: string,
): UnityArchive {
	if (!integrity) throw new Error(`${name} has no integrity`);
	switch (type) {
		case "TAR_XZ":
			// Paths in the archive are relative to the installation regardless of destination
			return { url, integrity, type, destination: "" };
		case "PKG": {
			const prefix = "{UNITY_PATH}/";
			if (!destination.startsWith(prefix))
				throw new Error(`${name} has unexpected destination '${destination}'`);
			return {
				url,
				integrity,
				type,
				destination: destination.slice(prefix.length),
			};
		}
		default:
			throw new Error(`${name} is ${type}, which is not supported`);
	}
}

async function retry<T>(delayMs: number, body: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await body();
		} catch (error) {
			if (attempt >= maxAttempts) throw error;
			await new Promise((resolve) =>
				setTimeout(resolve, delayMs * 2 ** (attempt - 1)),
			);
		}
	}
}
