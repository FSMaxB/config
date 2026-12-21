---
name: long-running-commands
description: Use before running a shell command that is expected to take longer than about a minute or whose duration is unknown (builds, full test suites, installs, downloads, migrations, benchmarks), before starting a dev server, watcher or other process that never exits, before piping a slow command into `tail`, `head` or `grep`, and before sleeping or polling until something shows up in a command's output.
---

# Long-running commands

`longrun` is on `PATH`. It writes a job's output to `$TMPDIR/runs/<name>/log`, which the user can follow from another terminal. `longrun help` lists every flag.

## Choose how to run

| Expected duration | Command |
| --- | --- |
| 1 to 5 minutes | `longrun run <name> -- <command>`: foreground, returns when the job ends |
| Over 5 minutes, unknown, or never exits | `longrun start <name> -- <command>`: detached, returns at once. Then `longrun wait <name>` |

- If the command needs a sandbox profile (bazel), use `longrun run` whatever the duration: a detached job loses the profile's hosts when `start` returns. If the command sits inside `sh -c '...'`, also name the profile in bash's `profiles` parameter, since a profile's command triggers do not look into the quoted string.
- Set no bash `timeout` on `longrun run`: a timeout kills the job.
- On Linux, call `longrun start` with `unsandboxed: true`: the sandbox kills a detached job when the bash call ends.
- On macOS, call `longrun start` with `unsandboxed: true` only if the user says the job has to outlive pi and the job needs the network. A sandboxed job keeps running after pi exits, but without network.
- Wrap shell syntax (pipes, `&&`, variable assignments) in `sh -c '...'` after the `--`.
- Name the run after what it does (`build`, `tests`, `server`).
- Before starting a server or watcher, run `longrun status`. If the same job is still running, use it instead of starting a second one.
- After `longrun start`, repeat its `watch:` line to the user.

## Wait for a signal

- Do not `sleep` and then look. `longrun wait` returns within about a second of its trigger.
- For the end of a job: `longrun wait <name>`.
- For a line in the output: `--for '<regex>'`, always together with `--fail '<regex>'` for the lines that mean the awaited one will never come:

  ```sh
  longrun wait server --for 'Listening on' --fail 'EADDRINUSE|Error|panic'
  ```

- If you do not know the wording of the awaited line, look it up first (the tool's source or documentation, `log.1` of an earlier run). The regexes are case-sensitive, and a wrong guess costs the whole 4 minutes.
- For something the log does not show (a port, a file, a health endpoint): `--check '<command>'`. It is run every second until it exits 0.
- For a signal that repeats (a watcher's "rebuilt"): read the log's byte count from `longrun status <name>` before you trigger it, and pass `--since <bytes>`. Otherwise an earlier occurrence matches.
- For a job that normally prints steadily, add `--idle <seconds>` to catch a hang.

| Exit code | Meaning |
| --- | --- |
| 0 | The signal came, or the job exited cleanly while no signal was awaited |
| 1 | A `--fail` line, a failed job, or the job exited before the signal |
| 2 | Still running after 4 minutes |
| 3 | No output for `--idle` seconds |

- On exit code 2, tell the user in one line where the job stands, then wait again. Repeat until the job is finished; do not hand a running job back to the user.
- Keep the 4-minute default instead of raising `--timeout`: it keeps the prompt cache warm.
- Do work that does not depend on the job between two waits.

## Read the output

- `run`, `wait` and `status <name>` print the state and the last 20 log lines. For more, `grep` or `tail` the log file.
- Do not rerun a command to see another part of its output, and do not print a whole log.
- If the log lags behind the job, the job buffers its output. Start it again with `PYTHONUNBUFFERED=1`, `stdbuf -oL <command>` or the tool's own flag.
- `Operation not permitted` in the log of a detached job is a sandbox denial that raised no prompt. Run the failing step in the foreground once to get the prompt, then start the job again.

## Clean up

- When the task is done, run `longrun stop <name>` for every server and watcher you started, unless the user asked to keep it.
- Name every job you leave running in the final message, with its stop command.
