import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertEntryExists, existingSpelling } from "./path-spelling.ts";

test("a name typed with plain characters finds the entry spelled with special ones", async () => {
  // arrange
  const directory = await fixture();
  const screenshot = "Screenshot at 9.41.00\u202FAM.png";
  const capture = "Capture d\u2019écran.png";
  await writeFile(join(directory, screenshot), "");
  await writeFile(join(directory, capture), "");

  try {
    // act
    const foundScreenshot = await existingSpelling("Screenshot at 9.41.00 AM.png", directory);
    const foundCapture = await existingSpelling("Capture d'écran.png", directory);

    // assert
    assert.equal(foundScreenshot, screenshot);
    assert.equal(foundCapture, capture);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a name typed with a Unicode space finds the entry spelled with a plain one", async () => {
  // arrange
  const directory = await fixture();
  const name = "meeting notes.md";
  await writeFile(join(directory, name), "");

  try {
    // act
    const found = await existingSpelling("meeting\u3000notes.md", directory);

    // assert
    assert.equal(found, name);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an entry named as written wins over another spelling, also when it is a dangling link", async () => {
  // arrange
  const directory = await fixture();
  const written = "it's.txt";
  await symlink(join(directory, "missing"), join(directory, written));
  await writeFile(join(directory, "it\u2019s.txt"), "");

  try {
    // act
    const found = await existingSpelling(written, directory);

    // assert
    assert.equal(found, written);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a path that names nothing stays as written and is rejected", async () => {
  // arrange
  const directory = await fixture();
  const written = "it's missing.txt";

  try {
    // act
    const found = await existingSpelling(written, directory);

    // assert
    assert.equal(found, written);
    await assert.rejects(assertEntryExists(join(directory, found)), /Path not found/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture(): Promise<string> {
  return await realpath(await mkdtemp(join(tmpdir(), "pi-path-spelling-")));
}
