---
name: sandbox-profiles
description: Use when creating, extending or debugging a Pi sandbox profile (`~/.pi/agent/sandbox-profiles/<name>.json`), when the user asks to trace what a tool reads, writes or connects to, or when a tool keeps failing in Pi's bash sandbox (repeated `<sandbox_violations>`, denied hosts, TLS or keychain errors) and needs its own permissions.
---

# Sandbox profiles

A profile is `~/.pi/agent/sandbox-profiles/<name>.json`; the file name is the profile name (lowercase letters, digits, dashes). Read the existing profiles there first: extend one when the tool belongs to it, and copy one as the template for a new file.

## 1. Trace the command (macOS)

- Run `sh <skill directory>/scripts/trace.sh '<command>'` through bash with `unsandboxed: true`, from the repository the command normally runs in. It runs the command outside the sandbox under a tracing Seatbelt profile and prints every access the sandbox would deny, as `read`, `write`, `unix-socket` and `mach-lookup` lines, plus the path of the full list.
- The command does its real work unsandboxed, so pick one that is safe to run outside the sandbox, and say so when the user confirms the call.
- Shut down long-lived servers first (`bazel shutdown`, `gradle --stop`). A server started before the trace does the work untraced.
- Trace every kind of run the profile has to cover (build, test, format, first run with an empty cache), one trace each.
- Off macOS there is no tracer: write a first draft from the tool's documentation and rely on step 4. Linux reports denied writes, but a denied read only shows up as "No such file or directory" in the command's output.

## 2. Turn the trace into entries

Filesystem entries are `/` or `~/` paths; `<dir>/**` grants the whole tree.

- Grant the tool's own directory as a tree (`~/Library/Caches/go-build/**`), not the single files it touched.
- Add every write tree to `filesystem.read` as well: a write entry does not grant reads, and `$HOME` is read-denied.
- Skip bare reads of ancestors (`/Users`, `~`, `~/Library`, `~/.config`): those are lookups on the way down. Never grant `/`, `/Users`, `/Volumes`, `~`, `~/Library`, `~/Library/Caches` or `/private/var` as a whole.
- Skip `sh-thd-*` files (here-document temp files of `/bin/bash` inside the trace) and paths the sandbox already reads (`DEFAULT_TOOLCHAIN_READ` in the sandbox extension's `src/settings.ts`, such as `~/.cache`, `~/.cargo`, `~/.npm`, `~/.gitconfig`).
- A secret (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/Library/Keychains`, Pi's credential files) can only go into `filesystem.secretRead`, which grants reads only. Ask the user before adding one, and list the narrowest path (`~/Library/Keychains/login.keychain-db`, not the directory).
- Never add Pi's protected paths (its extensions, skills, `~/.pi/agent/*.json`); ask the user if the tool writes there.
- `mach-lookup com.apple.trustd.agent` means the tool verifies TLS certificates through trustd (Go binaries do): set `network.enableWeakerNetworkIsolation: true`. Inside the sandbox its absence shows up as `x509: OSStatus -26276`.
- Put `unix-socket` paths into `network.allowUnixSockets`, except `/private/var/run/mDNSResponder`: HTTP clients go through the sandbox's proxy and do not need it, so add it only when step 4 fails on name resolution. Never allow the watchman socket: a watchman trigger runs commands outside the sandbox.
- If an entry is machine- or employer-specific (`/private/var/folders/...`, `/Volumes/...`, a work tool), tell the user before committing: such profiles stay out of the shared config.

## 3. Fill in triggers and network

- `triggers.commands`: the program names that should apply the profile (`["go", "gofmt"]`). Use `triggers.patterns` (regexes over the command text) only for commands without a fixed program name. A wrapper script the triggers miss gets the profile through bash's `profiles` parameter instead.
- `network.allowedDomains`: the trace cannot see host names. Start from the hosts in the tool's documentation (registries, module proxies, download mirrors); step 4 prompts for the rest.
- `network.access`: `listed` by default; `local` when the command starts a server and connects to it on loopback (test servers, dev servers); `all` only when the user asks for it.
- `path` stays empty unless the profile ships shims.

## 4. Verify in the sandbox

- Write the profile file; it is a protected path, so the user approves the write. Profile files are re-read on every bash call, no restart needed.
- Rerun the traced commands sandboxed, without `unsandboxed`. The trigger applies the profile after the user approves its activation; pass `profiles: ["<name>"]` when no trigger matches.
- Each denial in `<sandbox_violations>` is a missing entry or one to keep denied: add it to the profile or ask the user. A denied host prompts the user, whose "Add to profile <name>" answer records it in the file.
- Done when every traced command succeeds sandboxed with no violations. Report the entries you skipped on purpose.
