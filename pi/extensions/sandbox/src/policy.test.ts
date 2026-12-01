import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { exact, glob, tree } from "../../lib/path-permission-rules.ts";
import type { EffectivePolicy } from "../../lib/path-permissions.ts";
import { filesystemConfig, secretPaths } from "./policy.ts";
import type { PolicyOptions } from "./policy.ts";
import { mktempShimDirectory } from "./scratch.ts";
import { vcsWriteRules } from "./vcs-policy.ts";
import type { VcsLayout } from "./vcs-policy.ts";

const HOME = "/Users/max";
const AGENT_DIRECTORY = `${HOME}/.pi/agent`;

test("the repository tree is readable and writable", () => {
  // arrange
  const effective = policy();

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(config.allowRead?.includes(`${HOME}/repo`));
  assert.deepEqual(config.allowWrite, [`${HOME}/repo`]);
});

test("the mktemp shim is readable on macOS but not added on Linux", () => {
  // arrange
  const effective = policy();

  // act
  const darwin = filesystemConfig(effective, options({ platform: "darwin" }));
  const linux = filesystemConfig(effective, options({ platform: "linux" }));

  // assert
  assert.ok(darwin.allowRead?.includes(mktempShimDirectory()));
  assert.ok(!linux.allowRead?.includes(mktempShimDirectory()));
});

test("the home directory and the user roots are unreadable by default", () => {
  // arrange
  const effective = policy();

  // act
  const darwin = filesystemConfig(effective, options({ platform: "darwin" }));
  const linux = filesystemConfig(effective, options({ platform: "linux", homeDirectory: "/home/max" }));

  // assert
  assert.ok(darwin.denyRead.includes(HOME));
  assert.ok(darwin.denyRead.includes("/Users"));
  assert.ok(linux.denyRead.includes("/home/max"));
  assert.ok(linux.denyRead.includes("/home"));
  assert.ok(linux.denyRead.includes("/root"));
  assert.ok(linux.denyRead.includes("/var/home"));
  assert.ok(linux.denyRead.includes("/run/host"));
});

test("secrets stay denied even when a grant allows the whole home directory", () => {
  // arrange
  const effective = policy({ read: { allow: [tree(HOME)] }, write: { allow: [tree(HOME)] } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(config.allowRead?.includes(HOME));
  for (const secret of secretPaths(HOME, AGENT_DIRECTORY)) {
    assert.ok(config.denyRead.includes(secret), `${secret} must be denied for reads`);
    assert.ok(config.denyWrite.includes(secret), `${secret} must be denied for writes`);
  }
});

test("credentials in a moved agent directory and in the default one stay denied", () => {
  // arrange
  const effective = policy({ read: { allow: [tree(HOME), tree("/work")] }, write: { allow: [tree(HOME), tree("/work")] } });
  const expectedSecrets = ["/work/pi-profile/auth.json", `${HOME}/.pi/agent/auth.json`];

  // act
  const config = filesystemConfig(effective, options({ agentDirectory: "/work/pi-profile" }));

  // assert
  for (const secret of expectedSecrets) {
    assert.ok(config.denyRead.includes(secret), `${secret} must be denied for reads`);
    assert.ok(config.denyWrite.includes(secret), `${secret} must be denied for writes`);
  }
});

test("a read grant above the home directory replaces the home and user-root denies it covers", () => {
  // arrange
  const effective = policy({ read: { allow: [tree(`${HOME}/repo`), tree("/Users")] } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(!config.denyRead.includes("/Users"));
  assert.ok(!config.denyRead.includes(HOME));
  assert.ok(config.denyRead.includes("/Volumes"));
  for (const secret of secretPaths(HOME, AGENT_DIRECTORY)) assert.ok(config.denyRead.includes(secret), `${secret} must stay denied for reads`);
});

test("a glob read grant above the home directory keeps the home deny", () => {
  // arrange
  const effective = policy({ read: { allow: [tree(`${HOME}/repo`), glob("/Users", "**")] } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(config.denyRead.includes(HOME));
  assert.ok(config.denyRead.includes("/Users"));
});

test("grants at or under a secret are dropped from the sandbox allows", () => {
  // arrange
  const effective = policy({
    read: { allow: [exact(`${HOME}/.ssh`), tree(`${HOME}/.ssh/keys`), exact(`${HOME}/.netrc`)] },
    write: { allow: [tree(`${HOME}/.ssh`)] },
  });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(!config.allowRead?.includes(`${HOME}/.ssh`));
  assert.ok(!config.allowRead?.includes(`${HOME}/.ssh/keys`));
  assert.ok(!config.allowRead?.includes(`${HOME}/.netrc`));
  assert.ok(!config.allowWrite.includes(`${HOME}/.ssh`));
});

test("a secret read of a whole secret lifts its read deny but keeps its write deny", () => {
  // arrange
  const secret = `${HOME}/.config/gh`;
  const effective = policy({ read: { allow: [tree(secret)] } });

  // act
  const config = filesystemConfig(effective, options({ secretRead: [exact(secret)] }));

  // assert
  assert.deepEqual(config.allowRead?.filter((path) => path.startsWith(secret)), [secret]);
  assert.ok(!config.denyRead.includes(secret));
  assert.ok(config.denyWrite.includes(secret));
});

test("a secret read inside a secret turns its read deny into a glob on macOS only", () => {
  // arrange
  const secret = `${HOME}/Library/Keychains`;
  const liftedPath = `${secret}/login.keychain-db`;
  const lifted = exact(liftedPath);
  const glob = `${secret}/**/*`;

  // act
  const darwin = filesystemConfig(policy(), options({ secretRead: [lifted] }));
  const linux = filesystemConfig(policy(), options({ platform: "linux", secretRead: [lifted] }));

  // assert
  assert.ok(darwin.denyRead.includes(glob));
  assert.ok(!darwin.denyRead.includes(secret));
  assert.ok(darwin.allowRead?.includes(liftedPath));
  assert.ok(linux.denyRead.includes(secret));
  assert.ok(!linux.denyRead.includes(glob));
});

test("glob grants that can reach a secret are dropped", () => {
  // arrange
  const patterns = ["*", ".*", ".s*/*", "*/id_rsa", ".config/*", "**/*.txt"];
  const effective = policy({ read: { allow: patterns.map((pattern) => glob(HOME, pattern)) } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  for (const pattern of patterns) {
    assert.ok(!config.allowRead?.includes(`${HOME}/${pattern}`), `${HOME}/${pattern} must be dropped`);
  }
});

test("grants that cannot reach a secret survive", () => {
  // arrange
  const effective = policy({
    read: { allow: [tree(HOME), glob(HOME, "*.txt"), glob(`${HOME}/notes`, "*.md"), glob(HOME, "Documents/*")] },
  });

  // act
  const config = filesystemConfig(effective, options({ toolchainRead: [`${HOME}/.cargo`] }));

  // assert
  assert.ok(config.allowRead?.includes(HOME));
  assert.ok(config.allowRead?.includes(`${HOME}/*.txt`));
  assert.ok(config.allowRead?.includes(`${HOME}/notes/*.md`));
  assert.ok(config.allowRead?.includes(`${HOME}/Documents/*`));
  assert.ok(config.allowRead?.includes(`${HOME}/.cargo`));
});

test("toolchain paths inside a secret are dropped", () => {
  // arrange
  const effective = policy();

  // act
  const config = filesystemConfig(effective, options({ toolchainRead: [`${HOME}/.ssh`] }));

  // assert
  assert.ok(!config.allowRead?.includes(`${HOME}/.ssh`));
});

test("protected and denied selectors land in denyWrite", () => {
  // arrange
  const effective = policy({ write: { protected: [tree(`${HOME}/repo/pi/extensions`)], deny: [tree(`${HOME}/repo/vendor`)] } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.ok(config.denyWrite.includes(`${HOME}/repo/pi/extensions`));
  assert.ok(config.denyWrite.includes(`${HOME}/repo/vendor`));
});

test("read denies from the rules are passed through", () => {
  // arrange
  const effective = policy({ read: { deny: [tree(`${HOME}/repo/private`)] } });

  // act
  const config = filesystemConfig(effective, options({ extraDenyRead: ["/extra"] }));

  // assert
  assert.ok(config.denyRead.includes(`${HOME}/repo/private`));
  assert.ok(config.denyRead.includes("/extra"));
});

test("a glob write allow is kept on darwin and dropped on linux", () => {
  // arrange
  const effective = policy({ write: { allow: [tree(`${HOME}/repo`), glob(`${HOME}/notes`, "*.md")] } });

  // act
  const darwin = filesystemConfig(effective, options({ platform: "darwin" }));
  const linux = filesystemConfig(effective, options({ platform: "linux" }));

  // assert
  assert.ok(darwin.allowWrite.includes(`${HOME}/notes/*.md`));
  assert.deepEqual(linux.allowWrite, [`${HOME}/repo`]);
});

test("a glob write deny becomes its base directory on linux", () => {
  // arrange
  const effective = policy({ write: { protected: [glob(`${HOME}/.pi/agent`, "*.json")] } });

  // act
  const darwin = filesystemConfig(effective, options({ platform: "darwin" }));
  const linux = filesystemConfig(effective, options({ platform: "linux" }));

  // assert
  assert.ok(darwin.denyWrite.includes(`${HOME}/.pi/agent/*.json`));
  assert.ok(linux.denyWrite.includes(`${HOME}/.pi/agent`));
});

test("a plan-mode policy without the repository allows no repository write", () => {
  // arrange
  const effective = policy({ write: { allow: [tree(`${HOME}/.pi/agent/plans`)] } });

  // act
  const config = filesystemConfig(effective, options());

  // assert
  assert.deepEqual(config.allowWrite, [`${HOME}/.pi/agent/plans`]);
  assert.ok(config.allowRead?.includes(`${HOME}/repo`));
});

test("the sandbox-runtime package stays readable under a denied home directory", () => {
  // arrange
  const effective = policy();

  // act
  const config = filesystemConfig(effective, options({ platform: "linux" }));

  // assert
  const runtimeDirectory = config.allowRead?.find((path) => path.endsWith("/node_modules/@anthropic-ai/sandbox-runtime"));
  assert.ok(runtimeDirectory, "the sandbox-runtime package directory must be read-allowed");
  assert.ok(existsSync(join(runtimeDirectory, "vendor", "seccomp")), `${runtimeDirectory} must contain the vendored seccomp helper`);
});

test("on darwin the repository write allow is replaced by the complement of the VCS directories", () => {
  // arrange
  const vcs = vcsWriteRules(vcsLayout(), "darwin");

  // act
  const config = filesystemConfig(policy(), options({ platform: "darwin", vcs }));

  // assert
  assert.ok(!config.allowWrite.includes(`${HOME}/repo`));
  assert.ok(config.allowWrite.includes(`${HOME}/repo/[-A-Za-z0-9_@,=~#%!&]*`));
  assert.ok(config.allowWrite.includes(`${HOME}/repo/.git/objects`));
  assert.ok(config.allowWrite.includes(`${HOME}/repo/.git/HEAD.lock`));
  assert.ok(config.allowRead?.includes(`${HOME}/repo`));
});

test("an explicit grant of the repository root does not re-open the VCS directories on darwin", () => {
  // arrange
  const vcs = vcsWriteRules(vcsLayout(), "darwin");
  const effective = policy({ write: { allow: [tree(`${HOME}/.pi/agent/plans`), exact(`${HOME}/repo`)] } });

  // act
  const config = filesystemConfig(effective, options({ platform: "darwin", vcs }));

  // assert
  assert.ok(!config.allowWrite.includes(`${HOME}/repo`));
  assert.ok(config.allowWrite.includes(`${HOME}/repo/.git/objects`));
});

test("an ancestor grant keeps the VCS denies in place", () => {
  // arrange
  const vcs = vcsWriteRules(vcsLayout(), "darwin");
  const effective = policy({ write: { allow: [tree(HOME)] } });

  // act
  const config = filesystemConfig(effective, options({ platform: "darwin", vcs }));

  // assert
  assert.ok(config.allowWrite.includes(HOME));
  assert.ok(config.denyWrite.includes(`${HOME}/repo/.git/config`));
  assert.ok(config.denyWrite.includes(`${HOME}/repo/.git/commondir`));
});

test("on linux the repository stays writable and every VCS deny applies", () => {
  // arrange
  const vcs = vcsWriteRules(vcsLayout(), "linux");

  // act
  const config = filesystemConfig(policy(), options({ platform: "linux", homeDirectory: "/home/max", vcs }));

  // assert
  assert.deepEqual(config.allowWrite, [`${HOME}/repo`]);
  assert.ok(config.denyWrite.includes(`${HOME}/repo/.git/config`));
  assert.ok(config.denyWrite.includes(`${HOME}/repo/.git/modules/.sandbox-placeholder`));
  assert.ok(!config.denyWrite.includes(`${HOME}/repo/.git/commondir`));
});

test("the jj lock files of plan mode add no VCS denies", () => {
  // arrange
  const locks = [exact(`${HOME}/repo/.jj/working_copy/working_copy.lock`), exact(`${HOME}/repo/.jj/repo/git_import_export.lock`)];
  const effective = policy({ write: { allow: [tree(`${HOME}/.pi/agent/plans`), ...locks] } });

  // act
  const darwin = filesystemConfig(effective, options({ platform: "darwin", vcs: vcsWriteRules(vcsLayout(), "darwin") }));
  const linux = filesystemConfig(effective, options({ platform: "linux", vcs: vcsWriteRules(vcsLayout(), "linux") }));

  // assert
  assert.ok(!darwin.denyWrite.includes(`${HOME}/repo/.git/config`));
  assert.ok(!linux.denyWrite.includes(`${HOME}/repo/.git/config`));
  assert.ok(darwin.allowWrite.includes(`${HOME}/repo/.jj/working_copy/working_copy.lock`));
});

function options(overrides: Partial<PolicyOptions> = {}): PolicyOptions {
  return { platform: "darwin", homeDirectory: HOME, agentDirectory: AGENT_DIRECTORY, toolchainRead: [`${HOME}/.cargo`], extraDenyRead: [], vcs: undefined, secretRead: [], ...overrides };
}

function policy(overrides: { read?: Partial<EffectivePolicy["read"]>; write?: Partial<EffectivePolicy["write"]> } = {}): EffectivePolicy {
  return {
    read: { allow: [tree(`${HOME}/repo`)], deny: [], protected: [], ...overrides.read },
    write: { allow: [tree(`${HOME}/repo`)], deny: [], protected: [], ...overrides.write },
  };
}

function vcsLayout(): VcsLayout {
  const listings = new Map([
    [`${HOME}/repo/.git`, { path: `${HOME}/repo/.git`, entries: [{ name: "config", directory: false }, { name: "objects", directory: true }] }],
    [`${HOME}/repo/.jj`, { path: `${HOME}/repo/.jj`, entries: [{ name: "working_copy", directory: true }] }],
  ]);
  return { repoRoot: `${HOME}/repo`, listings, gitFile: undefined };
}
