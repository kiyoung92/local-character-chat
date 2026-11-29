# CLAUDE.md

Agent-facing instructions for this repository. This is a **public** repository: everything committed, and every issue or PR body, is world-readable.

## Public repository rules

- Never commit or post secrets, `.env` files, keys/certificates, real conversation content, or personal data (names, login IDs, emails, home paths, machine-specific details).
- Every new port or setting is controlled by an environment variable and documented in `.env.example`.
- Example and fixture values must look like examples: `example_user` / `example_password`, `example-*` secrets, `*.example` / `*.invalid` domains, IPs only from 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24. See ADR-020 in `docs/DECISIONS.md` and `docs/TESTING.md`.
- The same rules apply to issue and PR bodies, logs, and screenshots attached to them.

## Language

- Docs under `docs/`, code comments, commit messages, issue bodies, and PR titles/bodies are written in Korean.
- This file is in English. Identifiers, commands, paths, and quoted errors stay verbatim.

## Branches and merging

| Branch | Purpose |
|---|---|
| `main` | Released state. Updated only by a PR from `develop`. |
| `develop` | Integration branch and **GitHub default branch**. Updated only by PRs from `feature/*`. |
| `feature/<short-title>` | One branch per issue, created from the latest `develop`. Use lowercase kebab-case English, e.g. `feature/character-crud`. |

- `feature/*` → `develop`: **Squash and merge**. With the repository setting below, the PR title becomes the commit subject on `develop`, so write it as a Korean summary of the change.
- `develop` → `main`: **Create a merge commit**, using the release template (`.github/PULL_REQUEST_TEMPLATE/release.md`).
- Never commit directly to `main` or `develop`.
- Merging is the owner's decision. Claude merges a PR **only when the user explicitly asks** to merge that specific PR in the current conversation; otherwise the owner merges on GitHub. Claude never bypasses branch rulesets or uses `--admin`.

## Repository settings (owner, on GitHub)

These are GitHub settings, not files. Before the repository goes public, the owner should:

- Settings → General → Default branch: **`develop`**. Closing keywords (`Closes #N`) only work in PRs that target the default branch, and issue/PR templates are only used from the default branch. `main` stays the released state.
- Settings → General → Pull Requests: allow only **Squash merging** (default commit message: "Pull request title and description") and **Merge commits**; disable rebase merging. Enable "Automatically delete head branches".
- Repository Settings → sidebar "Security and quality" (older UI: "Security") → **Advanced Security** → "Private vulnerability reporting" → **Enable**. Only available once the repository is public. This is required by `SECURITY.md` (without it reporters have no private channel).
- Branch protection (rulesets) for `main` and `develop`: require a pull request, block force pushes and deletion. In the pull request rule, set allowed merge methods per branch: `develop` = **Squash** only, `main` = **Merge** only.

When Claude notices one of these is not in effect (for example a closing keyword did not link the issue), it reports it to the user instead of working around it.

## Issue and PR workflow (drafts first, publish only on request)

Any action that writes to GitHub or another remote is outward-facing and public: `git push` (any branch or tag), and every `gh` write — creating or editing issues and PRs, comments, reviews, labels, milestones, releases, repository settings, and `gh api` calls that modify state. Claude **prepares drafts** and performs such an action **only when the user explicitly asks** for it in the current conversation. Approval for one action does not carry over to the next. Read-only `gh` commands (`gh issue view`, `gh pr view`, `gh pr checks`) are fine.

Drafts live only in `<repo root>/.drafts/` (gitignored, never committed). Always build the path from the repository root, e.g. `"$(git rev-parse --show-toplevel)/.drafts/issue-<short-title>.md"`, never relative to a package directory: `.drafts/` below the root is not ignored.

Before any `gh ... --body-file`, re-read the draft and check it against the public repository rules above (no secrets, `.env` values, `DATABASE_URL`, home paths, personal data, or real conversation content). Show the user the full draft text, not only its path.

1. **Issue draft.** After requirements and the plan are known, write `.drafts/issue-<short-title>.md` using the matching template in `.github/ISSUE_TEMPLATE/` (`feature.md`, `bug.md`, or `task.md`). Keep every heading in order, fill each section, and write `없음` for sections that do not apply. Drop the template's YAML front matter and HTML comments from the body. Show the user the title and the full draft.
2. **Register the issue (on request).** `gh issue create --title "<Korean title>" --body-file .drafts/issue-<short-title>.md [--label enhancement|bug]`. Report the issue number and URL.
3. **Branch.** `git switch develop && git pull --ff-only origin develop` (skip the pull while no remote exists), then `git switch -c feature/<short-title>`.
4. **Implement, verify, and commit** on the feature branch following the delivery workflow in the global instructions. Commit messages are short Korean summaries; append `(#<issue>)` when the issue number is known.
5. **PR draft.** Write `.drafts/pr-<short-title>.md` from `.github/pull_request_template.md`. The `관련 이슈` section must contain `Closes #<issue>` with the real number (if the issue is not registered yet, leave `Closes #` and say so). Keep every heading, write `없음` where a section does not apply, and drop the template's HTML comments (with the squash setting the PR body becomes the commit body on `develop`). Fill the verification table only with results that actually ran, including each reviewer verdict.
6. **Push and open the PR (on request).** `git push -u origin feature/<short-title>`, then `gh pr create --base develop --head feature/<short-title> --title "<Korean title>" --body-file .drafts/pr-<short-title>.md`. Report the PR URL.
7. **Merge (owner, or Claude on explicit request).** When asked, first confirm `gh pr view <number> --json state,mergeable,mergeStateStatus,headRefOid` shows `OPEN`, `MERGEABLE`, `CLEAN`, and `headRefOid` equals `git rev-parse <head branch>` (`feature/<short-title>`, or `develop` for a release). Then merge with the method the target branch allows: `gh pr merge <number> --squash` into `develop`, `gh pr merge <number> --merge` into `main`. Report the merge commit and whether the linked issue closed. If any check fails, report it instead of merging.
8. **After the merge**, sync (Claude does this right after its own merge, or when the user asks after an owner merge):
   ```sh
   git fetch --prune origin
   git switch develop && git pull --ff-only origin develop
   git switch main && git pull --ff-only origin main
   git switch develop
   ```
   Squash merges leave the local feature branch looking unmerged, so `git branch -d` refuses it. Delete it with `git branch -D feature/<short-title>` **only after** `gh pr view <number> --json state,headRefOid` shows `MERGED` and `headRefOid` equals `git rev-parse feature/<short-title>` (no unpushed local commits). Otherwise report and keep the branch. Then delete the matching draft files in `.drafts/`.
9. Start the next task from the updated `develop`.

### Release (`develop` → `main`)

- Only when the user asks. Draft `.drafts/release-<name>.md` from `.github/PULL_REQUEST_TEMPLATE/release.md`, listing every feature PR included since the last release. Keep every heading and drop the template's HTML comments.
- On request: `gh pr create --base main --head develop --title "<Korean title>" --body-file .drafts/release-<name>.md`.
- Merge with a merge commit as in step 7 (owner, or Claude on explicit request), then run only the sync commands of step 8 (there is no feature branch to delete). `develop` is then one merge commit behind `main`; this is expected and needs no action (the next release merges cleanly). Do not push to `develop` directly.

## Docs

- `docs/PROJECT_CONTEXT.md`: stack, commands, conventions
- `docs/PROJECT_STATUS.md`: current milestone and next work
- `docs/DECISIONS.md`: ADRs
- `docs/features/`: per-task feature records
- `SECURITY.md`: vulnerability reporting (private advisories only)
