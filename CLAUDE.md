# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

MDKKUQUIZREAL is the student-facing quiz app (PWA, ver 3.0) for MDKKUQUIZ, a medical exam quiz platform for KKU medical students (batch 52). Remote: github.com/panascha/MDKKUQUIZREAL.

**No build step, no npm, no bundler.** Plain HTML + vanilla JS + CSS served as static files. Open `index.html` directly in a browser or deploy by pushing to GitHub.

This repo is one of three sibling sub-repos in a parent monorepo (`MDKKUQUIZDATABASE` admin dashboard, `MDKKUQUIZBACKEND` GAS backend). See the parent folder's `CLAUDE.md` for cross-repo context, deployment commands, and the `/deploy`, `/issuelist`, `/parse-elearning` slash commands.

## Deployment

```bash
git add <files>
git commit -m "..."
git push origin main
```

The GAS backend URL is hardcoded in `js/config.js` as `window.APPSCRIPT_URL`. Changing backends/URLs requires editing this file; normal backend updates (via `clasp deploy -i`) keep the same URL and need no change here.

## Architecture

Single `index.html` with all HTML/modals inline. CSS is a single `css/styles.css`. JS is split into modules loaded in this exact order via `<script>` tags at the bottom of `index.html` — **order matters**, each file may call functions defined in earlier files:

| File | Role & Key Functions |
|------|----------------------|
| `js/purify.min.js`, `js/safe-html.js` | HTML filter, loaded first. DOMPurify 3.5.2 (vendored, do not edit) + `cleanHtml`, `cleanDeep`, `escHtml`, `escJs`, `safeUrl`, `parseExplain`, `renderMarkdownSafe`. **`safe-html.js`, `purify.min.js`, `tools/check.cjs` and `tools/safe-html-test.cjs` are byte-identical in REAL and DATABASE: change both.** |
| `js/config.js` | Global constants: `window.APPSCRIPT_URL`, `window.APP` state object, `window.OMR_CONFIG` for PDF grading layout |
| `js/db.js` | IndexedDB wrapper — `openDB()` (memoizes `window._dbConnPromise`, only reopens after `onclose`), `getCacheDB()`, `setCacheDB()`, `saveProgressToCache()` — offline caching of questions and session state |
| `js/api.js` | `sendWithRetry()` for POST to GAS with retry logic; `sendActivityLog()` buffers analytics events to `localStorage['activityBuffer']` — `flushActivityLog()` batches them to GAS `action:'batchLog'` when the buffer has ≥5 entries, 60s have elapsed, or the tab has been hidden >15s; `saveReportToGoogleSheet()` |
| `js/search.js` | Full-text search with fuzzy matching and LRU cache (`window.searchDictionary`) |
| `js/quiz-core.js` | `renderIndexPanel()`, `jumpToQuestion()`, `showQuestion()`, `submitQuestion()`, `checkAnswerUI()`, `updateQuestionSet()` — index panel dot-grid, question navigation, and answer submission (split from the old `quiz.js` monolith). Top of the file: hook registry `hookable()`/`addHook()` |
| `js/quiz-render.js` | `renderExplainMediaInQuiz()` — explanation/markdown rendering helpers used inside the quiz view |
| `js/vote.js` | `fetchPendingVotes()`, `submitVoteData()` — community voting on question categories; `activeVoteFetches` Set dedupes concurrent fetch calls |
| `js/report.js` | Report incorrect question modal |
| `js/ui.js` | `displayAnswerContent()`, `getCategoryNameById()`, `renderAccordionUI()`, `renderAttributeFilterUI()`, `viewFullImage()`, `window.renderAnnouncementsUI()` — UI helpers, zoom, image gallery, announcement banner |
| `js/auth-edit.js` | `initiateGoogleLogin()`, `handleCredentialResponse()`, `resumeSessionFromToken()`, `enableEditModeUI()` — Google SSO via `window.EDIT_SESSION`; 30-day GAS-issued `sessionToken` in `localStorage` (`mdkku_session_token`); `logoutEditMode()` calls GAS `deleteSession` to invalidate server-side |
| `js/edit-modal.js` | Edit question modal (admin only) — image upload, AI assist, choice management |
| `js/app.js` | `initApp()`, `populateSubjectSelector()`, `showSubmission()`, `runIncrementalSync()`, `updateProgressHeader()` — core app logic, subject/category selector, question rendering, score tracking |
| `js/pdf-generator.js` | Export exam set to PDF with OMR answer sheet (jsPDF + KaTeX + embedded TH Sarabun font) |
| `js/th-sarabun-font.js` | Embedded base64 TH Sarabun font data consumed by `pdf-generator.js` — data-only, no logic |
| `js/grader.js` | Auto-grader: reads OMR data embedded in exported PDFs via pdf.js |
| `js/meq.js` | MEQ hidden-choices study mode — `applyMeqModeUi()`, `revealMeqChoices()`, `updateMeqModeButtonUI()`; free-recall-first toggle, default OFF in localStorage |
| `js/similar.js` | Client-side similar-questions engine — `buildSimilarIndex()`, `getSimilarQuestions()`, `renderSimilarPanel()`, `openSimilarCompare()` — per-question similar-list panel and category frequency comparison, zero backend |
| `js/verify-ai.js` | Student "ตรวจเฉลยด้วย AI" panel (`#ai-verify-panel`) — `renderAiVerifyPanel()`, `runAiVerify()` (GAS `verifyQuestionStudent`, qid only, polls `pending`), `renderAiVerifyResult()`; post-answer + login gated; image questions allowed (picker filtered client-side to `listModels.verify.student.vision` ids, stored picks never rewritten); per-session memo `_aiVerifyMemo` |
| `js/live-count.js` | People answering per subject. Sends GA event `quiz_answer` with `page_title: 'quiz:<subjectId>'` and nothing else (no email, name, question ID or answer); shows GAS `getLiveCounts` in `#live-count-bar` and the subject picker, blank when it cannot be fetched (last numbers kept up to 5 min, retries back off to 10 min, stops only on `not_configured`). The last result is kept in `sessionStorage` so a page load within 2 min asks nothing; under 3 people shows as `น้อยกว่า 3 คน`; only known subject IDs are sent to GA. Polls only while the bar is on screen or the picker is open. Kill switch `USE_LIVE_COUNT` in `config.js`. Test: `tools/live-count-test.cjs` |
| `js/study-sets.js` | Wrong-answer practice + custom study sets — `ensureWrongHistory()`, `recordAnswerResult()`, `createSetFromClusters()`, `openCustomSet()` — persisted client-side |
| `js/dialogs.js` | Shared behaviour of every window (`.modal-card`, `.study-overlay`, the similar and pending-report overlays): focus in and back, Esc closes the top one, `role="dialog"` + label, `isDialogOpen()`. A new window needs `data-dialog-close` on its close button, and `data-dialog-form` if it holds input other than text (Esc then never discards it) |
| `js/app-feedback.js` | In-app feature/bug reporting modal (distinct from question-content reports) — `openAppFeedbackModal()`, `submitAppFeedback()`, inline base64 image attachments |
| `js/chatbot.js` | IntelSphere AI study-assistant chatbot panel — `loadChatbotModelCatalog()`, `sendChatbotQuery()`, `pickAutoModel()` for auto model routing, per-answer feedback rating |
| `js/glossary.js` | Inline medical-term glossary — `loadGlossary()`, `glossaryLookup()`, text-selection popup (`_glossaryHandleSelection`), `renderGlossaryClusters()` for the glossary panel |
| `js/sync.js` | Cross-device progress sync — `markProgressDirty()`, `flushProgressSync()`, `checkCloudProgress()`, `waitForSyncSession()`; student-tier login gate for sync only |
| `js/version.js` | App-version badge + changelog UI — `getAppVersion()`, `renderVersionBadge()`, `checkForUpdate()`, `openReleaseHistoryModal()`; drives the `js/changelog.js` update prompt |
| `service-worker.js` | PWA: cache-first for static assets; never intercepts GAS or Google API calls |

**Global state** lives on `window.APP` (defined in `config.js`). All JS functions are attached to `window.*` to share scope across script files — there are no ES modules.

**External CDN dependencies**: jQuery 3.7, SweetAlert2, Font Awesome 6, jsPDF 2.5, pdf.js 3.11, KaTeX 0.16, Google Identity Services.

## Data Format

Questions use `///` as a multi-value separator:
- `q.img` — multiple image URLs joined by `///`
- `q.choices` — choice texts joined by `///`
- `q.category` — array of categoryIds

Image URLs from Google Drive are transformed via `window.transformUrl()` to use the direct download format.

## Key Invariants

- **All JS functions must be `window.*`** — no `const`/`let` at module scope for shared functions, or they won't be accessible cross-file.
- **Extend `showQuestion`, `submitQuestion`, `updateQuestionSet` with `window.addHook(name, { before(args), after(args, beforeValue) })`**, never by reassigning them (`tools/hooks-test.cjs` fails if you do). `after` hooks run in script load order, `before` hooks in reverse; a hook that throws is logged and skipped.
- **HTML safety**: everything read from GAS, Supabase or the IndexedDB cache goes through `cleanDeep` (in `api.js`/`db.js`), so stored HTML/SVG can be rendered. A new data source must call it too. `cleanHtml` returns the same string only when every tag is plain formatting HTML; anything else is DOMPurify's output, and a `<` that opens no real tag (`pH <pKa`, `<P10`) becomes `&lt;`. Never go back to "return the original if DOMPurify removed nothing dangerous": its `removed` list is incomplete. `cleanDeep` does not protect attributes: values in `title="..."`, `data-x="..."` need `escHtml()`, values inside an inline handler string (`onclick="f('...')"`) need `escJs()`, URLs need `safeUrl()`/`transformUrl()`.
- **CDN tags** carry a full version, `integrity` and `crossorigin`. When upgrading, recompute the hash (`openssl dgst -sha384 -binary FILE | openssl base64 -A`); a wrong hash blocks the file.
- **Never intercept GAS requests in the service worker** — it explicitly passes through `script.google.com` calls.
- **`///` is the data delimiter** for multi-value fields — never use commas or pipes inside question data.
- **Session token**: 30-day GAS-issued token system. `localStorage['mdkku_session_token']` holds a 64-char token. `window.EDIT_SESSION.sessionToken` holds it in memory. `logoutEditMode()` calls GAS `deleteSession` to revoke it server-side. All edit-modal API calls send `sessionToken`, not `googleIdToken`.
- **Supabase egress** (5 GB/month on the free plan): never add a read that covers all subjects when one is enough. The subject menu uses `loadSubjectsList()`, not `fetchStructure('')`; the question delta asks for ids first and full rows only for the open subject. `node tools/egress-test.cjs --measure` prints the bytes per visit.
- **IndexedDB cache key pattern**: `session_state_<subjectParam>`, `all_subjects_list_v2`, question data keyed by subject.
- **Analytics is batched, not per-event** — `logUserActivity` (old per-event endpoint) no longer exists on the backend; all analytics goes through the `activityBuffer` → `batchLog` path in `js/api.js`.
- **Every user-visible change MUST get a `js/changelog.js` entry** — add a new object at the TOP of `window.CHANGELOG` with `version` (must equal the new `CACHE_NAME` in `service-worker.js` minus the `mdkkuquiz-` prefix, e.g. `'v3.2.1'`), `date`, and Thai-language `new[]`/`fixed[]` bullets, and bump `CACHE_NAME` in the same commit. Internal-only changes still bump `CACHE_NAME` but skip the changelog entry (update prompt then shows the fallback text).

## Checks

`node tools/check.cjs` (syntax, missing files, SRI, `STATIC_ASSETS`, changelog version) needs nothing installed. `node tools/hooks-test.cjs` tests the hook registry. `tools/safe-html-test.cjs` (filter bypasses + fuzz), `tools/page-test.cjs` (real page functions in jsdom) and `tools/egress-test.cjs` (load and sync against a fake Supabase, counts bytes) need jsdom/jquery, see their headers. GitHub Actions (`.github/workflows/check.yml`) runs all of them on every push; it does not block the Pages deploy.

## Known Open Issues (this repo)

- 🟡 `auth-edit.js` `setupGoogleSSO` — if GIS init throws, `resumeSessionFromToken` is silently skipped (unverified, presumed unchanged).
- 🟡 `ui.js:858` — export codes are plain Base64, score tamper possible (unverified, presumed unchanged).

Full cross-repo issue list: parent `Idea/active/code-review-2026-06-14.md` or `/issuelist`.