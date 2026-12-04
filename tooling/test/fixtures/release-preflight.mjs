import { appendFileSync } from "node:fs";
import { cleanReleaseGit, installReleaseFixture } from "../release-command-fixture.mjs";

const response = JSON.parse(process.env.DOUGONG_RELEASE_RESPONSE);

installReleaseFixture((name, commandArguments, options, nativeSpawn) => {
  appendFileSync("commands.jsonl", JSON.stringify({ name, commandArguments }) + "\n");
  if (name === "git") {
    return cleanReleaseGit(commandArguments, options);
  }

  if (name === "npm" && commandArguments[0] === "view") {
    if (
      commandArguments.length !== 5 ||
      commandArguments.slice(2).join(" ") !== "version --prefer-online --json"
    ) {
      process.exit(99);
    }
    if (response.missing) return nativeSpawn(name, commandArguments, options);
    if (response.signal) {
      return nativeSpawn(
        process.execPath,
        ["-e", "process.kill(process.pid, " + JSON.stringify(response.signal) + ")"],
        options,
      );
    }
    return {
      status: response.status,
      stdout: response.stdout,
    };
  }

  if (name === "pnpm" && commandArguments.length === 1 && commandArguments[0] === "check") {
    return { status: 1 };
  }
  process.exit(99);
});
