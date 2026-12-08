# Pausing and continuing plans

A paused plan is marked by an empty commit in the code repository the plan is about:

```text
DO NOT MERGE: paused plan: <H1 title of the plan file>

Plan: <absolute path of the plan file>
Base: <commit ID of @ (git: HEAD) at pause time>
```

Pi only: plan mode and explore mode make `.jj` and `.git` read-only. Run the commands that create the pause commit in one bash call with `unsandboxed: true`, without `--ignore-working-copy`: they rewrite `@`, so jj has to snapshot and update the working copy. Lookups stay sandboxed and keep `--ignore-working-copy`.

## Pausing

1. Write the current state of the plan to its plan file, including open questions and pending decisions, so a later session can continue from the file alone. Pi only: reuse the plan path you already have; call `plan_path` only if no plan file exists yet.
2. Detect the VCS as in the `vcs` skill and create the pause commit with the matching recipe below. Do not submit the plan or open a review.
3. Tell the user the title and change ID (git: commit hash) of the pause commit.

### jj with a `merge` bookmark

Read the `jj-megamerge` skill. Put the pause commit at the head of the local-only lane, following its "Add local-only changes" recipe (including the case without a local-only lane); a pause request counts as the user asking for that recipe. Create the commit directly in the lane as a new empty commit instead of creating it elsewhere and rebasing it. Read `Base` before inserting it, because the insertion rewrites `@`; jj still resolves the old commit ID afterwards.

### jj without a `merge` bookmark

```sh
base=$(jj log -r @ --no-graph -T commit_id) && jj new --no-edit -B @ -m "DO NOT MERGE: paused plan: <title>

Plan: <path>
Base: $base"
```

### git

Ask the user before committing. Then check the index first: if `git diff --cached --stat` lists anything, stop and ask, because `git commit` would include it.

```sh
base=$(git rev-parse HEAD) && git commit --allow-empty -m "DO NOT MERGE: paused plan: <title>" -m "Plan: <path>
Base: $base"
```

## Continuing

1. Pick the plan:
   - If the user names one (a path, a title or part of a title), use it. A plan path needs no pause commit.
   - Otherwise list the paused plans:
     - jj: `jj log -r 'mutable() & subject(glob:"DO NOT MERGE: paused plan: *")' --no-graph -T 'change_id.short(8) ++ "\n" ++ description ++ "\n"'`
     - git: `git log --all --grep='^DO NOT MERGE: paused plan: ' --format='%h%n%B'`
   - One paused plan: continue it. Several: ask with the question tool, one option per plan title. None: say so and ask for the plan path.
2. Read the plan file named in `Plan:`. If it does not exist, say so and stop.
3. List the changes since the pause: `jj diff --from <base> --to @ --stat` (git: `git diff --stat <base>`). If the commit has no `Base:` line or the base does not resolve, skip this step and check every file the plan references in step 4.
4. For every changed file the plan references or that lies in the area the plan changes, read the current code and check the plan against it: paths, line numbers, symbols, signatures, described behaviour, and whether part of the plan is already implemented. When many files changed, delegate this to an explore subagent as in the `exploration` skill, with the plan path and the file list in the brief.
5. Update the plan in place where it is outdated and add yourself to the model list in its header. If a change reopens a decision, ask the user with the question tool before the review.
6. Tell the user in a short list what changed in the plan, or that nothing changed.
7. Open the plan for review and finish as described in `SKILL.md`. Pi only: keep using the existing plan path; do not call `plan_path`.
8. Leave the pause commit in place. Name its change ID (git: commit hash) in your final message so the user can remove it.
