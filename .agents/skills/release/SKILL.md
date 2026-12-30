---
name: Musebot Release
description: Use when cutting, bumping, or publishing a Musebot version or CHANGELOG section, creating a GitLab release/tag, or recovering from a bad release. Covers the merge-before-release rule, commit order, version bump, release notes, glab commands, validation, and rollback.
---

# Musebot Release

## Hard rule: merge to `main` AND green main pipeline before any release

Never create a GitLab release or version tag until **both** of these are true:

1. The merge request into the default branch (`main`) is **MERGED**.
2. The `main` pipeline for that merge commit has **finished successfully**
   (all required jobs, including Publish jobs, passed — not just pending,
   running, or created). Verify it with the GitLab API before touching
   releases or tags.

Opening an MR is not enough, and neither is a merged MR alone. If the work
lives on a feature branch, push it, open the MR, wait for the merge, wait for
the `main` pipeline at the merge commit to go green, and only then create the
release at the version-bump commit. Do not retry or create tag pipelines
before `main` is green either — a tag pipeline can publish images/releases.

If a release was created too early: **cancel the related pipelines first**
(see Rollback), then delete the release
(`glab release delete X.Y.Z --yes`). Deleting a release does **not** delete the
remote tag; remove it with `git push origin :refs/tags/X.Y.Z` only after
explicit user approval.

## Release commit order

Work on the release branch (normally a feature branch, or `main` for a
docs-only release) and keep one git command per invocation.

1. Land the code/docs/test commits.
2. Run the validation bar for what changed (see below).
3. Add a new top section to `CHANGELOG.md`, matching the file's existing style:

   ```markdown
   ## [X.Y.Z] — YYYY-MM-DD

   ### Fixed

   - **Short bold summary.** One or two sentences of user-visible detail.
   ```

   Headings in use: `Breaking Changes`, `Added`, `Changed`, `Fixed`,
   `Documentation`. Do not list fixes for never-released features under
   `Fixed`; fold them into `Added` or `Changed` where they were introduced.

4. `git add CHANGELOG.md`
   `git commit -m 'docs(changelog): add X.Y.Z release notes'`
5. `npm version X.Y.Z --no-git-tag-version` — bumps `package.json` and
   `package-lock.json` without committing or tagging.
6. `git add package.json package-lock.json`
   `git commit -m 'X.Y.Z'` — bare version as the whole commit message.
7. Push the branch, open/confirm the MR into `main`, and **wait for merge**.
   Then wait for the **`main` pipeline at the merge commit to finish green**
   (query `projects/xcjs%2Fmusebot/pipelines?ref=main` and confirm the newest
   pipeline's `status` is `success`). Do not create a release while `main` is
   pending or running; if it looks stuck, investigate runners rather than
   releasing early.
8. Only after the merge **and** the green `main` pipeline, extract the
   `## [X.Y.Z]` section from `CHANGELOG.md` into a notes file (slice from
   `## [X.Y.Z]` up to the next `## [`).
   The version-bump commit must be a descendant of the changelog commit.
   Before creating the release, verify the tag target itself contains the
   entry: `git show <version-bump-commit-hash>:CHANGELOG.md | Select-String '^## \[X\.Y\.Z\]'`.
   If the changelog commit landed after the version-bump commit, the tag
   pipeline will fail with `No changelog entry found for version "X.Y.Z"`.
   Move the tag to a commit that contains the entry (see Rollback) only after
   the entry is merged to `main`, then retry the tag pipeline.
9. Create the GitLab release using the **bare** version tag (no `v`), named
   the same, pointing at the version-bump commit:

   ```powershell
   glab release create X.Y.Z --name X.Y.Z --ref <version-bump-commit-hash> --notes-file <notes-file>
   ```

10. Verify: `glab release view X.Y.Z` and
    `git ls-remote --tags origin | Select-String 'refs/tags/X\.Y\.Z'`.
11. `git status -sb` should show the branch clean and synced.

## Validation bar

Run from the repo root and check `$LASTEXITCODE` / `npm run` exit codes:

- Agent/tasks/chat changes: `npx jest src/services/agent src/services/tasks src/services/clients/chat --silent`
- Build: `npm run build`
- Lint: `npm run lint`
- Docs changes: `npm run docs:build`

## Command conventions in this repo

- Use PowerShell one-liners; run **one git command per invocation**.
- Capture long output to a temp log and check `$LASTEXITCODE`, e.g.
  `... 2>&1 | Out-File <log>; $LASTEXITCODE`.
- PowerShell `Out-File` writes UTF-16; parse with
  `Get-Content <log> | Select-String '<pattern>'`.
- `glab` is at `C:\ProgramData\chocolatey\bin\glab.exe`. It may exit non-zero
  because of an update notice on stderr while still succeeding — confirm the
  output says `✓ Release created`.
- Multiline `--description` strings fail in the PowerShell shell scanner for
  `glab mr create`; write the description to a temp file and pass
  `--description-file <file>` (`--yes` to skip prompts).

## Rollback

Rollback **includes cancelling the related pipelines before anything can
publish** — do this before deleting the release, tag, or refixing the commit:

1. Find the tag pipeline and any branch pipeline for the release commit, and
   cancel them so `Publish * Docker Image` / `Release Musebot` jobs cannot run:

   ```powershell
   glab api "projects/xcjs%2Fmusebot/pipelines?per_page=20" 2>$null | ConvertFrom-Json |
     ForEach-Object { "$($_.id) $($_.ref) $($_.sha) $($_.status)" }
   glab api -X POST "projects/xcjs%2Fmusebot/pipelines/<pipeline-id>/cancel"
   ```

   Confirm the pipeline status is `canceled` and its publish/release jobs are
   canceled, not merely pending. A pipeline stuck in `canceling` still needs
   its running job canceled: `glab api -X POST "projects/xcjs%2Fmusebot/jobs/<job-id>/cancel"`.

2. Delete the release: `glab release delete X.Y.Z --yes`.
3. Delete the remote tag (destructive, needs user approval):
   `git push origin :refs/tags/X.Y.Z`.
4. Re-running a canceled pipeline after the mess is cleared:
   `glab api -X POST "projects/xcjs%2Fmusebot/pipelines/<pipeline-id>/retry"`.
5. If commits are wrong, prefer new corrective commits over rewriting shared
   history. For commit-order fixes, unstage and recommit rather than resetting
   pushed commits.
6. If a tag pipeline failed with `No changelog entry found for version "X.Y.Z"`
   because the tag points at a commit before the changelog entry was merged,
   cancel any running pipelines for that tag, confirm the changelog entry is
   on `main`, then (with explicit approval for rewriting a remote tag)
   force-move the tag to a main commit that contains it and retry the tag
   pipeline:
   `git tag -f X.Y.Z <commit-hash>` then
   `git push --force origin refs/tags/X.Y.Z`.
