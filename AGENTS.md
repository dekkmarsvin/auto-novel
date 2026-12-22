# Auto-Novel Fork — Agent Context

This repository is a **fork** of [auto-novel/auto-novel](https://github.com/auto-novel/auto-novel).

## Critical Rules

### 1. ThemeGlossary Must Be Preserved

**ThemeGlossary (共用主題術語表) is the core reason this fork exists.**

The upstream has removed this feature entirely. When merging upstream updates, you MUST:

- **Never delete** ThemeGlossary-related files
- **Never remove** `themeGlossaryId` fields from models or DTOs
- **Never remove** `themeGlossaryRepo` dependencies from translate APIs
- **Restore** any ThemeGlossary code that upstream deletes during merge

#### ThemeGlossary Files (exhaustive list)

**Backend (Kotlin):**

- `server/src/main/kotlin/api/RouteThemeGlossary.kt` — API routes & service
- `server/src/main/kotlin/infra/common/ThemeGlossary.kt` — data model
- `server/src/main/kotlin/infra/common/ThemeGlossaryRepository.kt` — MongoDB repository
- `server/src/main/kotlin/infra/common/EffectiveTranslationGlossary.kt` — merged terms and content-based translation version
- `server/src/main/kotlin/Application.kt` — DI registration (`ThemeGlossaryRepository`, `ThemeGlossaryApi`, `routeThemeGlossary()`)
- `server/src/main/kotlin/api/RouteWebNovel.kt` — `themeGlossaryId` in DTO, `themeGlossaryRepo` in TranslateV2Api, glossary merging logic
- `server/src/main/kotlin/api/RouteWenkuNovel.kt` — same pattern as RouteWebNovel
- `server/src/main/kotlin/infra/web/WebNovel.kt` — `themeGlossaryId` field
- `server/src/main/kotlin/infra/wenku/WenkuNovel.kt` — `themeGlossaryId` field
- `server/src/main/kotlin/infra/MongoClient.kt` — `THEME_GLOSSARY` collection constant

**Frontend (TypeScript/Vue):**

- `web/src/api/novel/ThemeGlossaryApi.ts` — API client
- `web/src/model/ThemeGlossary.ts` — TypeScript model
- `web/src/components/themeGlossarySelection.ts` — non-empty selector value for an unbound glossary
- `web/src/components/GlossaryButton.vue` — glossary selector with theme glossary support
- `web/src/pages/workspace/components/ToolboxItemThemeGlossary.vue` — workspace management UI
- `web/src/pages/novel/components/TranslateOptions.vue` — passes themeGlossaryId prop
- `web/src/pages/novel/components/WebNovelWide.vue` — binds themeGlossaryId
- `web/src/pages/novel/components/WebNovelNarrow.vue` — binds themeGlossaryId
- `web/src/pages/novel/components/WebTranslate.vue` — passes themeGlossaryId prop
- `web/src/pages/novel/WenkuNovel.vue` — binds themeGlossaryId into TranslateOptions
- `web/src/api/WebNovelApi.ts` — canonical `themeGlossaryId` in updateGlossary
- `web/src/api/WenkuNovelApi.ts` — canonical `themeGlossaryId` in updateGlossary
- `web/src/api/novel/WebNovelApi.ts` — compatibility re-export; keep this file
- `web/src/api/novel/WenkuNovelApi.ts` — compatibility re-export; keep this file
- `web/src/model/WebNovel.ts` — `themeGlossaryId` field
- `web/src/model/WenkuNovel.ts` — `themeGlossaryId` field

#### ThemeGlossary merge invariants

When resolving upstream merge conflicts, verify the following are still true:

- `Application.kt` still registers `ThemeGlossaryRepository`, `ThemeGlossaryApi`, and `routeThemeGlossary()`
- `MongoClient.kt` still defines `MongoCollectionNames.THEME_GLOSSARY`
- Web and Wenku backend models still contain `themeGlossaryId`
- Web and Wenku API update-glossary bodies still accept `themeGlossaryId`
- WebNovelTranslateV2Api and WenkuNovelTranslateV2Api still inject `themeGlossaryRepo`
- Translation task creation still merges theme glossary terms before novel-specific glossary terms:
  `themeGlossary.glossary + novel.glossary`
- Web and Wenku frontend DTOs still contain `themeGlossaryId`
- GlossaryButton still lists ThemeGlossary choices and sends `themeGlossaryId` to web/wenku updateGlossary APIs

### 2. Domain Configuration

This fork uses `books.kotoban.top` as its production domain.
The upstream uses `n.novelia.cc`.

When merging upstream, replace all hardcoded `n.novelia.cc` references with `books.kotoban.top` in:

- `web/vite.config.ts` — `apiUrl` default and `/files-extra` proxy target
- `web/src/components/markdown/markdown.ts` — novel-link host fallback
- `web/src/config.ts` and `web/src/webKit.ts` — auth service must remain `auth.kotoban.top`; the old auth-api wrapper is retired

Exception: `monitor.novelia.cc` is an upstream external service URL — do NOT replace it.

After merging upstream, run:

```powershell
.\scripts\check-fork-invariants.ps1
```

This script must pass before treating the merge as complete.

### 3. Docker Image Owner

This fork uses `dekkmarsvin` (not `auto-novel`) as the Docker image owner.
CI/CD workflows use `${{ github.repository_owner }}` to stay portable.

### 4. Dev Compose File

`docker-compose.dev.yml` is maintained in this fork for local development builds.
The upstream has deleted this file — do not delete it during merges.

### 5. Generated Frontend Declarations

The frontend auto-generated declaration files are ignored and should not be restored during upstream merges:

- `web/src/auto-imports.d.ts`
- `web/src/components.d.ts`

They are regenerated by the web build when needed.

### 6. Container Build Test

Use `docker compose -f docker-compose.dev.yml build web api` to verify local container builds.
The web image build runs the workspace build from the repository root, so `packages/crawler` and `packages/translator` are built before `web`.

### 7. GitHub Actions Status After Push

When an agent pushes commits to GitHub, it MUST check GitHub Actions status before reporting the push as complete.

Use GitHub CLI when available:

```powershell
$branch = git branch --show-current
$sha = git rev-parse HEAD
gh run list --repo dekkmarsvin/auto-novel --branch $branch --limit 10
```

If the pushed `HEAD` has queued or running workflow runs, wait for them and fail the task if CI fails:

```powershell
gh run watch <run-id> --repo dekkmarsvin/auto-novel --exit-status
```

If a pull request exists for the branch, prefer the PR-level check view:

```powershell
gh pr checks --repo dekkmarsvin/auto-novel --watch
```

If GitHub Actions cannot be read because `gh` is unavailable, unauthenticated, or the network/API is unavailable, report that explicitly in the final response instead of claiming CI passed.

### 8. Upstream Sync Manifest Before Push

Before pushing any upstream-derived changes, run:

```powershell
.\scripts\check-selective-feature-sync.ps1 -BaseRef origin/main -HeadRef HEAD
```

If the push range contains upstream cherry-picks (`git cherry-pick -x`) or fork-adapted upstream sync work, the same push range MUST add or update a `docs/sync/*.md` manifest.

Fork-adapted upstream sync commits that are not direct `git cherry-pick -x` commits MUST include a commit-message trailer:

```text
Sync-Manifest: docs/sync/YYYY-MM-DD-*.md
```

The manifest must record:

- the upstream range evaluated
- the upstream SHA evaluated through
- the next upstream sync starting SHA
- accepted upstream commits or accepted groups
- rejected upstream removals and fork adaptations
- validation results

### 9. Approved Community Retirement and Web-Kit Integration

The maintainer approved retiring the unused built-in forum/comments on 2026-10-14.

- Follow upstream removal of legacy Article/Comment routes, repositories, DTOs,
  forum pages, and the local username blacklist. Do not recreate those APIs.
- Preserve existing MongoDB collections and backups. Removing code does not
  authorize dropping collections or migrating data to an external forum.
- Keep upstream community components behind one deployment setting, disabled
  by default. Disabled community must not mount comment queries, create external
  clients, or expose forum links/settings. User `hideComment` is only a preference.
- There is no default external forum URL. Never direct this installation to
  `forum.novelia.cc` or send its auth token there.
- Use upstream web-kit for login/layout/theme; pin the SDK revision selected by
  Auto-Novel upstream. Record the Auto-Novel, SDK, and Auth revisions separately.
- Preserve local/native API mode and remote auth proxy behavior. Development
  credentials must never reach production auth or external services.
- Keep the web-kit instance outside the application entry module to avoid
  API/store/App initialization cycles. Retain one-time storage compatibility,
  new-key precedence, and logout protection against restoring old sessions.
- ThemeGlossary remains mandatory. Adapt its identity checks to web-kit while
  preserving binding, merge order, dirty drafts, and route-navigation guards.
- Retain administrator-only full-index synchronization and its JWT route tests.

### 10. Approved Upstream Convergence (2026-10-22)

The maintainer approved reducing long-term fork maintenance. Follow upstream's
Pipeline, Web Kit, Markdown, UI and retirement direction, with permanent
differences limited to ThemeGlossary, NAILAIN and necessary deployment/security
adaptations. This approval supersedes the deferred old GPT and Interactive
retirements recorded in the 2026-10-20 sync manifest.

- Preserve NAILAIN's Kotlin/browser providers, public content access,
  administrator-only password settings, environment fallback and offline tests.
- Retire the old GPT workspace after a bounded browser-side migration of its
  endpoint/model/API-key worker settings into Pipeline. Existing Pipeline
  settings take precedence; repeated startup must not duplicate or overwrite
  workers. Preserve original browser data and the shared GPT job queue.
- Retire Interactive and its otherwise-unused legacy adapter. Do not create a
  replacement arbitrary-text translation UI or a permanent old history UI.
  Preserve old job/history data for recovery; no collection/cache deletion is
  authorized. Follow upstream's timing for the still-existing old Sakura page.
- Adopt Auto-Novel's selected Web Kit revision and a compatible independent
  Auth revision. Keep the SDK implementation unchanged; adapt installation
  domains, return URLs, CORS, Turnstile and local/native boundaries outside it.
- Prepare and verify Auto-Novel Web, Auth Web and Auth API as one compatible
  release set. Registration/reset deep links, return URLs, OTP actions, login,
  refresh/logout, existing sessions and administrator mode must work together.
  Document coordinated switch/rollback; do not keep two login architectures as
  a permanent fork feature. Production deployment remains a separate action.
- Keep required safety fixes and focused behavioral regressions. Prefer shared
  upstream fixes and remove redundant local patches after upstream adoption.
- New compatibility code must have a documented purpose and exit condition;
  it must not expand into a second translation/authentication framework.

### 11. Approved November Integration (2026-11-03)

- The maintainer approved implementing and deploying the reviewed range
  `aead47d1..65f40dc0` together with compatible Auth changes through `cdc91ef1`.
  Keep the translation library, Web task lifecycle, workspace runtime and new
  isolated segment cache as one integration group.
- Auto-Novel consumes the unmodified independent Web Kit `9c479ae7`; Auth Admin
  follows its own upstream-selected `b6277d5`. Their authentication wire contract
  is unchanged. Do not force both consumers to the same incompatible UI exports.
- Preserve the scoped GPT Pipeline Web Lock, conflict baseline, worker importer,
  original browser data and confirmed-save UI behavior when moving to the new
  workspace components. The new IndexedDB transaction is not a settings lock.
- Keep the old Sakura route archived for this evaluated snapshot; do not delete
  its data or cache. Do not mount the new arbitrary-text trial dialog or restore
  the retired Interactive feature.
- Keep ThemeGlossary management reachable from the relocated process/toolbox
  page, and keep NAILAIN on the shared provider/task path. Do not add a second
  translation or SDK framework for these capabilities.
- Adapt deployment links and admin navigation outside the SDK, including the
  Kotoban Addon release link. Never mount upstream-only forum/admin destinations.
- Verify the source, CI and image revisions separately; preserve rollback images
  and production mounts before replacing application containers on the NAS.

### 12. Approved November Follow-up (2026-11-07)

- Integrate the reviewed upstream range `65f40dc0..0aa0d238`, including bounded
  prefetch, initialization/source-preparation timeouts and retry, task descriptors,
  bookshelf/history improvements and Web Kit consumer adaptations.
- Auto-Novel Web/Admin follows unmodified Web Kit `7af98d68`. Auth remains at
  fork `4aa104ef` / upstream `cdc91ef1` with its selected SDK `b6277d5`; verify
  compatibility without changing or redeploying Auth.
- Follow upstream retirement of the old Sakura page and legacy adapters. Keep
  `workspace-sakura` and all original workers/jobs/history/cache data intact;
  Pipeline already consumes the shared Sakura store. Redirect old URLs.
- Preserve ThemeGlossary bindings/merge order/toolbox/drafts/navigation guards,
  NAILAIN and scoped GPT Pipeline importer/Web Lock/conflict/confirmed-save
  protections. Include pending new-term inputs in unsaved-change protection.
- Adapt every host-owned Toast consumer to the SDK rejection contract, including
  fork-only glossary management. Use SDK community dialogs behind the existing
  disabled-community boundary; never enable Trial or upstream destinations.
- Merge and deploy after full local checks, exact-head CI and image provenance
  verification. Back up runtime identities/data/mounts and retain rollback images;
  replace only changed Auto-Novel application containers with `--no-deps`.

### 13. Approved November Feature Sync (2026-11-09)

- Integrate the reviewed range `0aa0d238..9d0013f7`, including Pixiv completion/
  timestamp fixes, readable Sakura/retry errors, guarded touch navigation,
  Web Kit HTML bootstrap, build/proxy adaptation and Admin updates.
- Auto-Novel follows unmodified Web Kit `b413db75`. Auth remains at fork
  `4aa104ef` / upstream `cdc91ef1` with SDK `b6277d5`; do not change or redeploy it.
- Keep legacy storage migration before SDK theme/first paint, local/native/
  remote credential and proxy boundaries, exact Kotoban origins, remote account
  deep links/assets, fork build provenance and existing browser build target.
  Removing a plugin export does not authorize removing these host protections.
- Preserve ThemeGlossary, NAILAIN, P2 settings/importer/Web Lock, original
  browser data and disabled-community/Trial boundaries. Swipe navigation must
  pass through the existing glossary unsaved-change guard.
- Adopt the one-hour public Banner HTTP cache with accurate cache-delay wording;
  retain Admin's guarded tab changes, upload/save exclusions and race tests.
- Keep Sakura Share's HTTPS API endpoint. Its health/models/CORS were reachable
  during review while monitor destinations failed; do not substitute an
  unverified endpoint or add a new provider/fallback service.
- Merge and update changed NAS application services only after tests, exact-head
  CI and published-image verification. Preserve data/Auth containers, mounts,
  secrets and rollback images; inspect separately deployed crawler consumers.

### 14. Approved November UI Sync (2026-11-15)

- Integrate `9d0013f7..3cad838a`: shared/native/Nuxt UI controls, lazy AI
  dependencies, safe initial query-cache access and Amazon cover normalization.
- Auto-Novel follows unmodified Web Kit `0b63d938`. Auth stays at fork
  `4aa104ef` / upstream `cdc91ef1`, SDK `b6277d5`; validate its wire compatibility
  without changing or redeploying Auth.
- Adapt fork-only ThemeGlossary controls to the shared UI direction, preserving
  bindings, merge order, drafts, pending inputs and navigation guards. Preserve
  NAILAIN, Pipeline importer/Web Lock/conflict/confirmed-save and original data.
- Preserve host bootstrap/migration ordering, local/native/remote credential
  boundaries, Kotoban origins, browser target and build provenance. Reuse SDK
  drafts only behind the disabled-community boundary; keep original stored
  drafts recoverable. Never mount Trial or upstream-only destinations.
- Verify actual built-browser startup and core flows as well as unit/build/CI
  checks. Inspect crawler consumers before rollout; update only changed NAS
  application containers with verified published images and recoverable backup.

### 15. Approved Post-sync P2 Repairs (2026-11-15)

- Fix the four reviewed P2 issues: real Nuxt ThemeGlossary unbinding, stale GPT
  modal drafts overwriting another tab, shared-term edits not expiring translated
  chapters, and NAILAIN missing from homepage favorites.
- Use real select/form components and competing-editor regressions. Keep the
  scoped storage lock/importer/confirmed-save protections; reject stale drafts
  without discarding the user's inputs or overwriting another worker's changes.
- Invalidate translations against effective shared glossary content for both
  Web and Wenku, preserving novel-specific term precedence. Do not bulk rewrite
  production records, delete caches or introduce a second translation framework.
- Keep Auth and the unmodified SDK pins unchanged. After local/CI/image checks,
  merge and update only changed NAS application services with rollback images,
  private runtime/data snapshots and retained-container/mount verification.

### 16. December selective sync (2026-12-01)

- The sync through `54bad223` uses unmodified Auto-Novel Web Kit `6931266c`
  in Web and Admin. Track companion Auth independently. See
  [the sync manifest](docs/sync/2026-12-01-upstream-54bad223.md) for revisions.
- ThemeGlossary now opens from translation options in a drawer. Verify Web and
  Wenku binding, saved counts, pending input, drawer close and route guards.
- Keep the worker editor mounted across row renames, and scope asynchronous
  save results to the editor that initiated them. Keep the workspace lock and
  confirmed persistence tests.
- Use the Vite+ workspace scripts. Local/native modes keep loopback boundaries.
  Retain offline daemon coverage in both root test commands and CI.

### 17. December favorites and account permissions (2026-12-09)

- Follow upstream through `42dd7995` for single-folder and bulk favorites export
  and banned-account permissions. Keep upstream's route-level checks and the
  fork's existing ThemeGlossary and administrator guards. Community stays
  behind its deployment setting.
- Run `api.FavoredExportTest` and `api.AuthenticationTest` in the fork's
  backend workflow. See the [sync manifest](docs/sync/2026-12-09-upstream-42dd7995.md).

### 18. December workspace sync and Sakura outage wait (2026-12-22)

- Upstream is synced through `fd968c98`. See the
  [sync manifest](docs/sync/2026-12-22-upstream-fd968c98.md).
- GPT storage keeps the fork's importer, Web Lock, conflict baseline and
  confirmed save; never run upstream's `migrateGptWorkspace`. The wenku chapter
  API stays disabled by default: do not set `VOLUME_STORAGE_PATH` before the
  manifest's "Before enabling it" list is done.
- The Sakura wait for available nodes is enabled only in the workspace. Keep its
  regression test for the gateway's `text/plain` error body.

## Upstream Merge Checklist

Use this checklist whenever syncing from upstream:

1. Before evaluating upstream changes, note whether fork-only files are present:
   - `docker-compose.dev.yml`
   - ThemeGlossary files listed above
   - domain overrides using `books.kotoban.top`
2. Evaluate upstream on cherry-picks or a disposable staging branch. Do not merge an upstream merge commit into `main`.
3. If upstream deletes ThemeGlossary code, restore the fork implementation and adapt it to any upstream API/model changes.
4. Replace upstream `n.novelia.cc` references with `books.kotoban.top`, except `monitor.novelia.cc`.
5. Do not restore generated frontend declarations:
   - `web/src/auto-imports.d.ts`
   - `web/src/components.d.ts`
6. Add or update the `docs/sync/*.md` manifest for this upstream sync.
7. Run `.\scripts\check-fork-invariants.ps1`.
8. Run `.\scripts\check-selective-feature-sync.ps1 -BaseRef origin/main -HeadRef HEAD`.
9. Run the full workspace build before treating the sync as ready.
10. Run the normal verification for the touched area. For container changes, run:
    `docker compose -f docker-compose.dev.yml build web api`.

## Architecture Overview

- **web/** — Vue 3 + Vite 8 frontend (Caddy serves static + reverse proxy to API)
- **apps/admin/** — Vue administration UI served at `/admin/`
- **apps/api/** — Go banner/admin API with PostgreSQL and R2
- **server/** — Ktor (Kotlin) backend API
- **packages/crawler/** — Web novel crawler library (rslib)
- **packages/translator/** — Translation pipeline library (rslib)
- **daemon/** — Background tasks (Node.js)
