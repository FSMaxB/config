import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FilesystemConfig } from "@anthropic-ai/sandbox-runtime";
import type { EffectivePolicy } from "../../lib/path-permissions.ts";
import { exact } from "../../lib/path-permission-rules.ts";
import type { PathSelector } from "../../lib/path-permission-rules.ts";
import { contains } from "../../lib/repo.ts";
import { hasGlobCharacters } from "./glob-characters.ts";
import { jjShimDirectory } from "./jj-shim.ts";
import { mktempShimDirectory } from "./scratch.ts";
import type { VcsWriteRules } from "./vcs-policy.ts";
import type { Platform } from "./platform.ts";
import { unique } from "./settings-values.ts";

export function filesystemConfig(policy: EffectivePolicy, options: PolicyOptions): FilesystemConfig {
  const { platform, homeDirectory, agentDirectory, toolchainRead, extraDenyRead } = options;
  const secrets = secretPaths(homeDirectory, agentDirectory);
  const keepsSecretsDenied = (selector: PathSelector) => !secrets.some((secret) => mayExposeSecret(selector, secret));
  const writeAllow = replaceRepositoryAllow(policy.write.allow, options.vcs)
    .filter((selector) => platform === "darwin" || selector.kind !== "glob")
    .filter(keepsSecretsDenied);
  const allowRead = unique([
    ...policy.read.allow.filter(keepsSecretsDenied).map(selectorPath),
    ...toolchainRead.filter((path) => keepsSecretsDenied(exact(path))),
    ...options.secretRead.map(selectorPath),
    sandboxRuntimeDirectory(),
    ...(platform === "darwin" ? [mktempShimDirectory()] : []),
    jjShimDirectory(),
  ]);
  return {
    denyRead: unique([...builtInReadDenies(platform, homeDirectory, allowRead), ...secretReadDenies(secrets, options.secretRead, platform), ...extraDenyRead, ...policy.read.deny.map(selectorPath)]),
    allowRead,
    allowWrite: unique(writeAllow.map(selectorPath)),
    denyWrite: unique([...secrets, ...vcsDeny(writeAllow, options.vcs), ...[...policy.write.deny, ...policy.write.protected].map((selector) => writeDenyPath(selector, platform))]),
  };
}

// srt re-applies every literal read deny that lies strictly under a literal read allow after all allows, so a grant
// above the home directory, such as /Users, would deny the whole home again, the repository included. The built-in
// denies only cover what no grant reaches; secrets, extraDenyRead and the user's own denies stay. A glob allow cannot
// be compared with a path reliably, so only literal allows replace a built-in deny.
function builtInReadDenies(platform: Platform, homeDirectory: string, allowRead: readonly string[]): string[] {
  const literalAllows = allowRead.filter((entry) => !hasGlobCharacters(entry));
  return [...userRoots(platform), homeDirectory].filter((deny) => !literalAllows.some((allow) => contains(allow, deny)));
}

// A secret lifted as a whole leaves the read denies (the write denies keep it). On darwin, one lifted only in part
// is denied as the glob <secret>/**/*: srt re-emits a literal deny after every broader literal allow, such as a grant
// of the home directory, where it would beat the lifted path, but carves the allows out of a re-emitted glob deny.
// The glob leaves the secret's own directory listable; <secret>/** would not, but srt turns it back into a literal.
// Linux keeps the literal deny, because a glob read deny there is unverified and dropping it would expose the secret.
function secretReadDenies(secrets: readonly string[], secretRead: readonly PathSelector[], platform: Platform): string[] {
  const roots = secretRead.map(selectorRoot);
  return secrets.flatMap((secret) => {
    if (roots.some((root) => contains(root, secret))) return [];
    if (platform === "darwin" && roots.some((root) => contains(secret, root))) return [`${secret}/**/*`];
    return [secret];
  });
}

// On darwin the repository allow becomes "everything but .git and .jj" plus the paths git and jj write. A
// grant of the repository root, which the violation prompt offers, is the same selector and is replaced
// too, so it cannot re-open the VCS directories.
function replaceRepositoryAllow(allow: readonly PathSelector[], vcs: VcsWriteRules | undefined): PathSelector[] {
  if (!vcs || vcs.repositoryAllow.length === 0) return [...allow];
  const isRepository = (selector: PathSelector) => selector.kind !== "glob" && selector.path === vcs.repositoryRoot;
  return [...allow.filter((selector) => !isRepository(selector)), ...(allow.some(isRepository) ? vcs.repositoryAllow : [])];
}

// srt applies a write deny after every allow, so the denies only matter once some allow reaches into a VCS
// directory. Literal allows inside one, such as the jj lock files in plan mode, do not.
function vcsDeny(writeAllow: readonly PathSelector[], vcs: VcsWriteRules | undefined): string[] {
  if (!vcs) return [];
  const reached = writeAllow.some((selector) => vcs.vcsDirectories.some((directory) => reachesVcsDirectory(selector, directory)));
  return reached ? vcs.deny : [];
}

// Whether an allow can write into the VCS directory beyond its own explicit paths. Not mayExposeSecret: that
// asks whether an allow would override a deeper deny, and says no for a literal allow above the target.
function reachesVcsDirectory(selector: PathSelector, directory: string): boolean {
  if (selector.kind !== "glob") return contains(selector.path, directory);
  if (contains(directory, selector.base)) return true;
  return contains(selector.base, directory) && globMayReach(selector.pattern.split("/"), relative(selector.base, directory).split(sep));
}

// The files in pi's agent directory that hold credentials.
const AGENT_SECRET_FILES = ["auth.json", "models.json", "claude-bridge.json"];

export function secretPaths(homeDirectory: string, agentDirectory: string): string[] {
  const homeRelativePaths = [
    ".ssh", ".aws", ".gnupg", ".netrc", ".npmrc", ".config/gh", ".docker/config.json", ".kube", ".cargo/credentials.toml",
    ".claude/.credentials.json", "Library/Keychains",
  ];
  // The default directory's credentials still exist when --agent-dir or PI_CODING_AGENT_DIR moves the agent directory.
  const agentDirectories = unique([join(homeDirectory, ".pi", "agent"), agentDirectory]);
  return [
    ...homeRelativePaths.map((relativePath) => join(homeDirectory, relativePath)),
    ...agentDirectories.flatMap((directory) => AGENT_SECRET_FILES.map((file) => join(directory, file))),
  ];
}

// srt lets an allow at or under a deny win, and a glob allow beat a literal deny: macOS re-applies a literal
// deny only beneath a literal allow, Linux expands the glob and binds every match back in. Literal allows
// strictly above a secret are safe on both, because the deeper deny is applied after them.
function mayExposeSecret(selector: PathSelector, secret: string): boolean {
  const root = selectorRoot(selector);
  if (contains(secret, root)) return true;
  if (selector.kind !== "glob" || !contains(root, secret)) return false;
  return globMayReach(selector.pattern.split("/"), relative(root, secret).split(sep));
}

// srt's glob semantics: no dotfile exception, `*` and `?` stay within a segment, `**` crosses any number.
// A match that ends above the secret only exposes that directory entry, not the secret beneath it.
function globMayReach(patternSegments: readonly string[], secretSegments: readonly string[]): boolean {
  const segment = secretSegments.at(0);
  const remainingSecret = secretSegments.slice(1);
  const pattern = patternSegments.at(0);
  const remainingPattern = patternSegments.slice(1);
  if (segment === undefined) return true;
  if (pattern === undefined) return false;
  if (pattern.includes("**")) return true;
  return segmentRegex(pattern).test(segment) && globMayReach(remainingPattern, remainingSecret);
}

function segmentRegex(pattern: string): RegExp {
  const source = pattern
    .replace(/[.+^${}()|\\]/g, "\\$&")
    .replaceAll("[!", "[^")
    .replaceAll("*", "[^/]*")
    .replaceAll("?", "[^/]");
  // An unparsable class counts as matching everything, so the grant is dropped rather than trusted.
  try { return new RegExp(`^${source}$`); } catch { return /(?:)/; }
}

// On Linux srt execs its vendored apply-seccomp helper from inside the outer bubblewrap namespace, so the
// package has to stay readable even when it lives under a denied tree such as $HOME.
function sandboxRuntimeDirectory(): string {
  return fileURLToPath(new URL("../node_modules/@anthropic-ai/sandbox-runtime", import.meta.url));
}

// Fedora Atomic keeps the homes in /var/home (/home links to it), and a distrobox or toolbox container on such a host
// sees the host's homes there while its own /home differs. Those containers also mount the host's root filesystem,
// every home directory included, at /run/host.
function userRoots(platform: PolicyOptions["platform"]): string[] {
  return platform === "darwin" ? ["/Users", "/Volumes"] : ["/home", "/root", "/mnt", "/media", "/var/home", "/run/host"];
}

// srt drops write globs on Linux; a dropped deny would widen access, so deny the glob's base tree instead.
function writeDenyPath(selector: PathSelector, platform: PolicyOptions["platform"]): string {
  if (selector.kind === "glob" && platform === "linux") return selector.base;
  return selectorPath(selector);
}

export interface PolicyOptions {
  platform: Platform;
  homeDirectory: string;
  agentDirectory: string;
  toolchainRead: string[];
  extraDenyRead: string[];
  // Without it the repository stays a plain subtree allow.
  vcs: VcsWriteRules | undefined;
  // Read allows that skip the secret filter; only an active profile's filesystem.secretRead provides them.
  secretRead: readonly PathSelector[];
}

function selectorPath(selector: PathSelector): string {
  return selector.kind === "glob" ? `${selector.base}/${selector.pattern}` : selector.path;
}

function selectorRoot(selector: PathSelector): string {
  return selector.kind === "glob" ? selector.base : selector.path;
}
