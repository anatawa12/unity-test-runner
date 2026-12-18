import * as fs from "node:fs/promises";
import path from "node:path";
import * as core from "@actions/core";
import { exec, getExecOutput } from "@actions/exec";
import os from "os";
import {
	containerHostname,
	editorBaseImageTag,
	licenseServerImageTag,
} from "./containers.js";
import { loadInputs } from "./inputs.js";
import { loadMachineId } from "./license-xml.js";
import { parallelRun } from "./parallel-exec-with-pretty-log.js";
import {
	findUnityArchives,
	isSupportedByDefaultImage,
	type UnityArchive,
} from "./unity-release.js";

const actionsPath = path.dirname(path.dirname(import.meta.filename));
const unityInstallPath = "/opt/unity";

async function run(): Promise<void> {
	const unityCiContainer = "unity-test-runner.unity-ci";
	const licenceClientContainer = "unity-test-runner.license-client";
	await using tempDir = await fs.mkdtempDisposable(
		path.join(os.tmpdir(), "unity-test-runner-"),
	);
	await fs.chmod(tempDir.path, 0o700);
	const tmpLicenseClient = path.join(tempDir.path, "tmp-license-client");
	const tmpUnityCi = path.join(tempDir.path, "tmp-unity-ci");
	await fs.mkdir(tmpLicenseClient);
	await fs.mkdir(tmpUnityCi);
	await fs.chmod(tmpLicenseClient, 0o1777);
	await fs.chmod(tmpUnityCi, 0o1777);

	try {
		const inputs = loadInputs();

		const machineId = loadMachineId(inputs.licenseXml);
		const unityCIImageTag = inputs.baseImage || editorBaseImageTag;

		let unityVersion = "";
		let unityArchives: UnityArchive[] = [];
		if (inputs.install !== "none") {
			unityVersion =
				inputs.unityVersion === "auto"
					? await loadUnityVersion(inputs.projectPath)
					: inputs.unityVersion;
			if (!inputs.baseImage && !isSupportedByDefaultImage(unityVersion))
				throw new Error(
					`Unity ${unityVersion} does not work on the default image. Use Unity 2022.2 or later, or specify baseImage which supports it.`,
				);
			unityArchives = await findUnityArchives(unityVersion, inputs.modules);
		}

		await core.group("Pulling docker images", async () => {
			await exec("docker", ["image", "pull", unityCIImageTag]);
			await exec("docker", ["image", "pull", licenseServerImageTag]);
		});

		await core.group("starting containers", async () => {
			await exec("docker", [
				"container",
				"run",
				"--detach",
				`--hostname=${containerHostname}`,
				`--volume=${tmpLicenseClient}:/tmp:z`,
				`--volume=${actionsPath}/scripts:/scripts:z`,
				`--name=${licenceClientContainer}`,
				"--network=none",
				licenseServerImageTag,
				"sleep",
				"infinity",
			]);
			await exec("docker", [
				"container",
				"run",
				"--detach",
				"--init",
				`--hostname=${containerHostname}`,
				`--volume=${tmpUnityCi}:/tmp:z`,
				`--volume=${actionsPath}/scripts:/scripts:z`,
				`--volume=${inputs.projectPath}:/project:z`,
				`--env=PROJECT_PATH=/project`,
				`--volume=${inputs.artifactsPath}:/artifacts:z`,
				`--env=ARTIFACTS_PATH=/artifacts`,
				...(unityVersion ? [`--env=UNITY_VERSION=${unityVersion}`] : []),
				...(inputs.install === "full"
					? [
							`--env=UNITY_PATH=${unityInstallPath}`,
							`--env=UNITY_EDITOR_PATH=${unityInstallPath}/Editor/Unity`,
						]
					: []),
				`--name=${unityCiContainer}`,
				`--cpus=${inputs.dockerCpuLimit}`,
				`--memory=${inputs.dockerMemoryLimit}`,
				"--shm-size=1025m",
				unityCIImageTag,
				"sleep",
				"infinity",
			]);
		});

		if (inputs.install !== "none") {
			const installPath =
				inputs.install === "full"
					? unityInstallPath
					: await findUnityPath(unityCiContainer);
			const install = ({ url, integrity, type, destination }: UnityArchive) =>
				exec("docker", [
					"container",
					"exec",
					unityCiContainer,
					"/scripts/install-unity-archive.sh",
					url,
					integrity,
					type,
					`${installPath}/${destination}`,
				]);
			const [editor, ...modules] = unityArchives;
			// Some modules contain the same files, so modules are installed one by one
			const installModules = async () => {
				for (const module of modules) await install(module);
			};
			await core.group("Installing Unity", () =>
				Promise.all([
					inputs.install === "full" && install(editor),
					installModules(),
				]),
			);
		}

		await core.group("Running", async () => {
			const unityTester = parallelRun(
				"unity  ",
				"docker",
				[
					"container",
					"exec",
					"--env=CUSTOM_UNITY_PARAMETERS",
					"--env=TEST_MODE",
					"--env=COVERAGE_OPTIONS",
					unityCiContainer,
					"/scripts/unity-test-runner.sh",
				],
				{
					env: {
						CUSTOM_UNITY_PARAMETERS: inputs.customParameters,
						TEST_MODE: inputs.testMode.join(" "),
						COVERAGE_OPTIONS: inputs.coverageOptions,
					},
				},
			);

			const runnerLog = (log: string) => console.log(`[runner ] ${log}`);

			const unityExited = new AbortController();
			const abortPromise = new Promise<false>((resolve) => {
				if (unityExited.signal.aborted) return resolve(false);
				unityExited.signal.addEventListener("abort", () => resolve(false), {
					once: true,
				});
			});

			const user = "root";
			const clientMainSocket = `${tmpLicenseClient}/Unity-LicenseClient.sock`;
			const clientNotifSocket = `${tmpLicenseClient}/Unity-LicenseClient-notifications.sock`;
			const requestFile = `${tmpUnityCi}/Request-Unity-LicenseClient`;
			const mainSocket = `${tmpUnityCi}/Unity-LicenseClient-${user}.sock`;
			const notifSocket = `${tmpUnityCi}/Unity-LicenseClient-${user}-notifications.sock`;

			const runLicenseClient = async () => {
				const licenseClient = parallelRun(
					"license",
					"docker",
					[
						"container",
						"exec",
						"--env=MACHINE_ID",
						"--env=LICENSE_XML",
						licenceClientContainer,
						"/scripts/license-client-runner.sh",
					],
					{
						env: {
							MACHINE_ID: machineId,
							LICENSE_XML: inputs.licenseXml,
						},
					},
				);

				if (
					!(await Promise.race([
						await Promise.all([
							await pollFor(() => exists(clientMainSocket)),
							await pollFor(() => exists(clientNotifSocket)),
						]).then(() => true),
						abortPromise,
					]))
				)
					return;

				runnerLog(`Unity License Client has started!`);

				await fs.rename(clientMainSocket, mainSocket);
				await fs.rename(clientNotifSocket, notifSocket);

				if ((await Promise.race([licenseClient, abortPromise])) !== false) {
					runnerLog(`Unity License Client has stopped!`);
				}

				await fs.rename(mainSocket, clientMainSocket);
				await fs.rename(notifSocket, clientNotifSocket);
				await fs.rm(clientMainSocket);
				await fs.rm(clientNotifSocket);
			};

			const licenseClientRunner = (async () => {
				while (await pollFor(() => exists(requestFile), unityExited.signal)) {
					await fs.rm(requestFile);
					runnerLog(`Unity License Client has requested to start`);
					await runLicenseClient();
				}
			})();

			await unityTester;
			await new Promise((resolve) => setTimeout(resolve, 1000));
			unityExited.abort();
			await licenseClientRunner;
		});
	} catch (error) {
		if (error instanceof Error) core.setFailed(error);
		else throw error;
	} finally {
		try {
			await core.group("Removing created containers", async () => {
				await exec("docker", [
					"container",
					"stop",
					"--timeout=30",
					unityCiContainer,
					licenceClientContainer,
				]);
				await exec("docker", [
					"container",
					"inspect",
					"--format={{.State.Status}}",
					licenceClientContainer,
				]);
				await exec("docker", [
					"container",
					"inspect",
					"--format={{.State.Status}}",
					unityCiContainer,
				]);
				await exec("docker", [
					"container",
					"rm",
					"--force",
					unityCiContainer,
					licenceClientContainer,
				]);
				console.log("Docker container stopped");
			});
		} catch (error) {
			if (error instanceof Error) core.setFailed(error);
			else console.error(`Error removing created containers: ${error}`);
		}
	}

	process.exit(process.exitCode);
}

async function findUnityPath(container: string) {
	const { exitCode, stdout } = await getExecOutput(
		"docker",
		["container", "exec", container, "printenv", "UNITY_PATH"],
		{ ignoreReturnCode: true },
	);
	if (exitCode !== 0)
		throw new Error("install: modules requires UNITY_PATH set in baseImage");
	return stdout.trim();
}

async function loadUnityVersion(projectPath: string) {
	const projectVersionFile = path.join(
		projectPath,
		"ProjectSettings",
		"ProjectVersion.txt",
	);
	let projectVersionTxt: string;
	try {
		projectVersionTxt = await fs.readFile(projectVersionFile, "latin1");
	} catch (e) {
		throw new Error(
			`Failed to load project settings file at "${projectPath}". Have you correctly set the projectPath?`,
		);
	}
	const versionRegex = /m_EditorVersion: (\d+\.\d+\.\d+[A-Za-z]?\d+)/;

	const matches = projectVersionTxt.match(versionRegex);

	if (!matches || matches.length < 2) {
		throw new Error(`Failed to extract version from "${projectVersionTxt}".`);
	}

	return matches[1];
}

function exists(path: string) {
	return fs.stat(path).then(
		() => true,
		() => false,
	);
}

async function pollFor(
	cond: () => boolean | Promise<boolean>,
	signal?: AbortSignal,
) {
	while (!(await cond())) {
		await new Promise((resolve) => setTimeout(resolve, 1000));
		if (signal?.aborted) return false;
	}
	return true;
}

await run();
