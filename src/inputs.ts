import os from "node:os";
import path from "node:path";
import * as core from "@actions/core";

export interface Inputs {
	unityVersion: string | "auto";
	licenseXml: string;
	baseImage: string | "";
	install: "full" | "modules" | "none";
	modules: string[];
	projectPath: string;
	customParameters: string;
	testMode: ("playmode" | "editmode")[];
	coverageOptions: string;
	artifactsPath: string;
	dockerCpuLimit: string;
	dockerMemoryLimit: string;
}

export function loadInputs(): Inputs {
	const unityVersion = core.getInput("unityVersion");
	const licenseXml = core.getInput("licenseXml");
	const baseImage = core.getInput("baseImage");
	const install = core.getInput("install");
	if (install !== "full" && install !== "modules" && install !== "none")
		throw new Error("Input install must be full, modules or none");
	if (install !== "full" && !baseImage)
		throw new Error(`install: ${install} requires baseImage with Unity`);
	const modules = core
		.getInput("modules")
		.split(/[\s,;]+/)
		.filter(Boolean);
	if (install === "none" && modules.length > 0)
		throw new Error("modules cannot be used with install: none");
	const projectPath = path.resolve(core.getInput("projectPath"));
	const customParameters = core.getInput("customParameters");
	const testModeInput = core.getInput("testMode");
	const testMode =
		testModeInput === "all"
			? ["playmode", "editmode"]
			: testModeInput.split(";").map((x) => x.toLowerCase());
	if (!testMode.every((x) => x === "playmode" || x === "editmode")) {
		throw new Error("Input testMode contains invalid value");
	}
	const coverageOptions = core.getInput("coverageOptions");
	const artifactsPath = path.resolve(core.getInput("artifactsPath"));
	const dockerCpuLimit =
		core.getInput("dockerCpuLimit") || os.cpus().length.toString();
	const dockerMemoryLimit =
		core.getInput("dockerMemoryLimit") ||
		`${Math.floor((os.totalmem() / 1024) * 1024 * 0.9)}m`;

	return {
		unityVersion,
		licenseXml,
		baseImage,
		install,
		modules,
		projectPath,
		customParameters,
		testMode,
		coverageOptions,
		artifactsPath,
		dockerCpuLimit,
		dockerMemoryLimit,
	};
}
