import { expect, it } from "vitest";
import { expectCollected } from "../../../tooling/testing/garbage";
import {
  captureResourceAuthority,
  createResourceAuthority,
  type ResourceAuthority,
} from "../src/contracts/resource";

function releasedClaim(authority: ResourceAuthority) {
  const resource = { [Symbol.dispose]() {} };
  const release = authority.claim(resource);
  release();
  return { release, resource: new WeakRef(resource) };
}

it("detaches the resource from a retained released claim receipt", async () => {
  const { release, resource } = releasedClaim(createResourceAuthority());
  await expectCollected({ resource });
  expect(release).not.toThrow();
});

function capturedClaim() {
  const payload = {};
  const authority = captureResourceAuthority({
    claim() {
      return () => {
        void payload;
      };
    },
    markControlHandle() {},
  });
  const { release } = releasedClaim(authority);
  return { release, payload: new WeakRef(payload) };
}

it("detaches a structural authority's release callback after successful completion", async () => {
  const { release, payload } = capturedClaim();
  await expectCollected({ payload });
  expect(release).not.toThrow();
});
