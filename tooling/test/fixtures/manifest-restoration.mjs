import assert from "node:assert/strict";
import filesystem, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { ReleaseSession } from "../../release/release-session.mjs";
import { installCommandFixture } from "../release-command-fixture.mjs";

const scenario = process.argv[2];
const source = { branch: "main", head: "a".repeat(40) };
const failure = new Error("fixture restoration failure");
let queryFailure = false;
let branch = source.branch;
let queries = 0;
let onQuery;
installCommandFixture((command, args) => {
  assert.equal(command, "git");
  assert.equal(args[0], "rev-parse");
  queries++;
  onQuery?.();
  if (queryFailure) return { status: 1, stderr: failure.message };
  return { status: 0, stdout: args.includes("--abbrev-ref") ? branch : source.head };
});

const entries = ["first", "second"].map((directory) => {
  const manifest = (version) => Buffer.from(JSON.stringify({ name: directory, version }) + "\n");
  const original = manifest("1.0.0");
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), original);
  return { name: directory, directory, original, versioned: manifest("2.0.0") };
});

function verifyFiles(first, second = first) {
  [first, second].forEach((state, index) => {
    const entry = entries[index];
    assert.deepEqual(readFileSync(join(entry.directory, "package.json")), entry[state]);
  });
}

const session = new ReleaseSession();
try {
  session.replaceManifests(entries, source);
  switch (scenario) {
    case "source query fails":
    case "manifest write fails": {
      const write = filesystem.writeFileSync;
      let attempts = 0;
      queryFailure = scenario === "source query fails";
      if (!queryFailure) {
        filesystem.writeFileSync = (path, ...args) => {
          if (basename(path) === "package.json" && basename(dirname(dirname(path))) === "first") {
            attempts++;
            throw failure;
          }
          return write(path, ...args);
        };
        syncBuiltinESMExports();
      }
      const [first] = await Promise.allSettled([session.restoreManifests()]);
      assert.equal(first.status, "rejected");
      assert.match(String(first.reason), /restor/);
      const counts = [queries, attempts];
      queryFailure = false;
      filesystem.writeFileSync = write;
      syncBuiltinESMExports();
      await assert.rejects(session.restoreManifests(), (error) => error === first.reason);
      assert.deepEqual([queries, attempts], counts);
      assert.throws(() => session.relinquishManifestRestoration(), /after restoration has started/);
      verifyFiles("versioned", scenario === "source query fails" ? "versioned" : "original");
      break;
    }
    case "checkout moves": {
      branch = "another-branch";
      assert.equal(await session.restoreManifests(), false);
      const count = queries;
      branch = source.branch;
      assert.equal(await session.restoreManifests(), false);
      assert.equal(queries, count);
      verifyFiles("versioned");
      break;
    }
    case "callers join in-flight restoration": {
      const first = session.restoreManifests();
      const second = session.restoreManifests();
      assert.throws(
        () => session.replaceManifests(entries, source),
        /ownership has already been established/,
      );
      assert.throws(() => session.relinquishManifestRestoration(), /after restoration has started/);
      let returned = false;
      void second.then(() => {
        returned = true;
      });
      await Promise.resolve();
      assert.equal(returned, false);
      assert.deepEqual(await Promise.all([first, second]), [true, true]);
      assert.equal(queries, 2);
      verifyFiles("original");
      assert.equal(await session.restoreManifests(), true);
      assert.equal(queries, 2);
      break;
    }
    case "a running command delays restoration": {
      const started = Promise.withResolvers();
      onQuery = started.resolve;
      const command = session.execute("git", ["rev-parse", "HEAD"]);
      await started.promise;
      await assert.rejects(
        session.restoreManifests(),
        /before the release command is confirmed stopped/,
      );
      await command;
      assert.equal(await session.restoreManifests(), true);
      assert.equal(queries, 3);
      verifyFiles("original");
      break;
    }
    case "another replacement attempts to claim the manifests":
      assert.throws(
        () => session.replaceManifests(entries, { branch: "other", head: "b".repeat(40) }),
        /ownership has already been established/,
      );
      assert.equal(await session.restoreManifests(), true);
      verifyFiles("original");
      break;
    case "Git takes ownership":
      session.relinquishManifestRestoration();
      assert.equal(await session.restoreManifests(), true);
      assert.throws(
        () => session.replaceManifests(entries, source),
        /ownership has already been established/,
      );
      assert.equal(queries, 0);
      verifyFiles("versioned");
      break;
    default:
      throw new Error("Unknown restoration scenario: " + scenario);
  }
  console.log("Manifest restoration verified");
} finally {
  await session.close();
}
