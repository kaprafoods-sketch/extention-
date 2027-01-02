# Uhire Capture

Chrome extension (Manifest V3, side panel) that saves a candidate from any profile page into Uhire.

What works today:

- Pairing with a 6 character code from the portal, and a token check on startup
- The full capture form, with every list field as a dropdown or chips so a wrong value cannot be typed
- Live duplicate check on the email
- On a Resdex profile, **Read this page** fills the empty fields from the profile on screen
- Attach a CV (PDF), have Uhire AI read it, and fill the empty fields for review
- Save, with every API error mapped back to the field it belongs to
- Drafts per page, so nothing typed is lost if the panel closes
- Review by exception (the "Uhire Capture UI and Workflow" design):
  - Steps bar on a profile: Page read, CV, Review, Save, each one scrolls to its part.
  - Summary card (name, role, experience, location, CTC, notice, skills) with the duplicate banner.
  - "Before you capture": page actions such as revealing the phone, with a read again button.
  - Sources are silent. Only fields where the page and the CV differ carry a "to check" badge,
    and typing in a field or picking a side clears it.
  - "Ask on call" list with Copy. On save it is added to Remarks under "To confirm on the call:",
    after the recruiter's own text, unless they untick it. Flags never block a save, only real errors do.
  - Form sections collapse when they have nothing to check, no error and no empty field, and
    show "N filled · N to check".
  - "Skip CV for now" on a profile.
- Keyboard: Ctrl+Enter saves. Alt+Shift+C (changeable at chrome://extensions/shortcuts) opens the
  panel on the profile and reads it again.
- Saved screen: Open in Uhire, Copy call list, today's captures with time taken and the average
  (kept on this computer only), and the next Naukri profile opened starts its own capture.
- Pairing goes through on the sixth character, and the pairing screen shows the one-time setup
  (Naukri pages, downloads, file URL access) with where each one stands.
- Job role: choose one of your assigned roles from a dropdown and see its must-have skills, green
  signals, job description and Naukri search string, with Copy. The extension never runs a search
  or clicks anything on Naukri.
- Quick screen: a button that scores the attached CV against the chosen role, with the same AI
  screening as the portal. It never runs by itself, never changes the form and never blocks Save.
- CVs upload straight to Uhire storage (`POST /ext/cv-upload-url`, then a PUT) and go to CV reading,
  Quick screen and Save as one id. If the upload fails, the file goes in the request as before.
- Team reports: counts the Naukri and Resdex profiles a recruiter opens, Quick screens and saves, by
  job role. See "Team activity" below.
- On a server without the job role endpoints, the role bar and Quick screen stay hidden and capture
  works as before.
- Copilot is built but switched off (`COPILOT_ENABLED` in `config.ts`): the backend has no endpoints for it.

Not built yet: reading Naukri public profiles, LinkedIn and GitHub pages. There the recruiter fills
the form from the CV and by hand.

## Run it

```bash
npm install
```

```bash
npm run build
```

Then in Chrome open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick
the `dist` folder. Click the Uhire icon in the toolbar to open the panel.

To build against another server (staging):

```bash
VITE_API_BASE=https://staging-api.example.com VITE_PORTAL_BASE=https://staging-portal.example.com npm run build
```

The host permission in the manifest follows `VITE_API_BASE`.

## Checks

```bash
npm test
```

Unit tests for validation, the CV normaliser, the Resdex reading rules, error mapping, the API
client, role parsing, the Quick screen request and result, and Copilot messages.

```bash
npm run e2e
```

Loads the built extension in Chromium and walks the whole flow against a local stand-in for the
API (`e2e/run.cjs`). It also serves the two pages in `tests/fixtures/resdex` at the real Resdex
address and reads them through the panel. The run also covers choosing a role, copying its search
string, Quick screen, a result clearing on a page or role change, adding a result to Remarks, 429 and
502, and a server without these endpoints. Needs Playwright and
its Chromium available to Node.

`tests/fixtures/resdex` holds copies of real Resdex profile pages with Resdex's markup kept and every
personal detail replaced with fake values. When Resdex changes its layout, save a fresh profile page,
replace the personal data the same way, and never commit a real candidate's page.

## Layout

| Path | What it holds |
|---|---|
| `src/shared/fields.ts` | The form schema: every field, list and limit from the API document. Change a rule here only. |
| `src/shared/validate.ts` | Client copy of the capture rules. Builds the `captured` object. |
| `src/shared/normalize.ts` | Turns the AI's CV reading into form values. Drops and reports anything the capture API would reject. |
| `src/shared/pageread/` | Reads a Resdex profile: copies strings out of the page, then turns them into form values through the same checks as a CV. |
| `src/shared/api.ts` | The API calls and the response envelope (with `retryAfter` on 429 and `noEnvelope` for an older server). |
| `src/shared/roles.ts` | Reads job roles from the server's answers, today's first, and tells a missing endpoint from a missing role. |
| `src/shared/activity.ts` | Team reports: the notice, the profile key and the queue of opened profiles. |
| `src/shared/screening.ts` | Builds the Quick screen request and reads the result. |
| `src/sidepanel/screen.ts` | The Quick screen box and result card on the capture screen. |
| `src/shared/copilot.ts` | Copilot reply and usage, and the message with personal details left out. |
| `src/sidepanel/copilot.ts` | The Copilot tab (switched off). |
| `src/sidepanel/roles.ts` | The role bar: dropdown, stored role and role card. |
| `src/shared/errors.ts` | Maps 400 responses onto fields. |
| `src/shared/storage.ts` | Token and drafts in `chrome.storage.local`. |
| `src/sidepanel/` | The panel: pairing, capture screen, form renderer, styles. |
| `src/background/index.ts` | Opens the panel from the toolbar and locks storage to extension pages. |

## Decisions worth knowing

- **API calls run in the side panel page, not the service worker.** Chrome can stop an idle worker
  mid request, and CV parsing is slow. The panel is an extension page with the same trust, and no
  content script can read the token.
- **CV values are never guessed.** If the AI returns `B.Tech (Hons)` or an industry that is not on
  the Uhire list, the field stays empty and the recruiter is told. Only exact spellings map
  (`B.Tech` to `B.Tech / B.E.`, `MBA` to `MBA / PGDM`, `CMA` to `ICWA (CMA)`).
- **The CV never fills the email.** The API leaves it out on purpose. If an email is found in the
  CV text it is offered under the field and the recruiter chooses to use it.
- **Page reading stays inside the candidate's profile.** A Resdex page also shows the recruiter's
  own name, email and phone and a list of other candidates. The reader only looks inside
  `main#cv-main-content` and anchors on what Resdex shows to people (icon titles, headings, labels),
  not its generated class names, which change with each Resdex release.
- **Page values are never guessed either.** A past employer is not used as the current company,
  `₹ 0` is not used as a salary, a combined degree like `B.B.A. / B.M.S.` stays empty, and Resdex's
  own UG/PG tag is ignored (it marks MBA as UG). Notice buckets map to the most days they allow
  (`15 Days or less` is 15). Category and marital status are never read.
- **Reading a page needs the recruiter's permission once.** Resdex is an optional host permission,
  asked for the first time **Read this page** is clicked. The page HTML stays in the panel; only the
  checked form values are sent on save.
- **When fixed pay is filled, `currentCTC` is not sent.** The API adds fixed and variable itself.
- **Conditional fields are only sent when they apply.** Last working day needs serving notice.
  Offer details need offer in hand.
- **PDF limit is 6.5 MB, not 7.** Base64 adds a third and the request is capped at 10 MB.
- **Drafts do not keep the PDF.** A restored draft asks for the CV again.
- **The duplicate banner says "checked by email" because that is all the API checks.** The design
  also checks by Naukri ID and phone, shows who added the candidate and their stage, and offers to
  send page changes to the existing record. Those need new API endpoints, so the panel does not
  claim them.

## Job role

- **Dropdown.** Under the header: the active roles assigned to the recruiter (`GET /ext/job-roles`), today's first. **Refresh** loads them again. No roles: "No roles assigned to you yet."
- **Stored.** The chosen role (id, title, job code only) is kept in `chrome.storage.local`, so it stays through page changes and restarts. If Uhire answers 404 for it (closed or no longer assigned), it is cleared and the bar says so.
- **Role card.** Folds open under the dropdown: must-have skills and green signals as chips, the Naukri search string with **Copy**, and the job description as plain text. Anything a role does not have says so.
- **Server without these endpoints.** Uhire answers an unknown address with a 404 inside its usual envelope (`Endpoint 'GET …' not found`). `endpointMissing` tells that from "Job role not found"; the role bar and Quick screen then stay hidden.

## Quick screen

- **Only on a click.** It needs a chosen role and an attached CV, and waits while the CV is being read. Each run is a paid AI call, so nothing screens by itself.
- **What is sent** (`POST /ext/screen`): the role id, the CV as PDF, and `profile`, built from `SCREEN_PROFILE_KEYS` through the same per field check as a save. First name, gender and reason for change are in it for the HR comment the portal drafts; last name, email, mobile, date of birth and PAN are not. **The CV goes as it is**, as in the portal.
- **What comes back.** The portal's own evaluator (`generateApplicationEvaluation`) gives a score out of 100, a summary, strengths, gaps and call questions with ideal answers. The score's name follows its bands (`SCORE_BANDS`). It reads the title, description, must-have skills and locations; green signals are not scored, and the card says so.
- **Paid for once.** The server keeps the result for the same CV file and role (90 days) and returns it free, also to another recruiter. The card then says "Screened earlier, 1 Jan, 5:40 PM". It shows in the portal once the candidate is saved with that CV and added to that role, so the same PDF bytes must go to Quick screen and Save.
- **Late failures.** On a long AI call the status is already 200 when it fails, so `success` in the body decides. The timeout (200 s) covers the whole answer.
- **One page, one role.** A result is kept in that page's draft under the role id and shows only while both match. A run still going when either changes is cancelled.
- **Add to remarks** adds one line ("Quick screen for PO-7F3K2M: 82/100, Strong match"), marked typed. **Screen again** appears only once another CV is attached. Form changes do not start a new screening.
- **States**: loading; 429 counts down `retryAfter`; 400, 409 and 422 show the server's message with Try again; offline says so; 404 means the role is gone.

## Team activity

- **What is counted.** A profile counts as opened once the panel has read it, so the panel must be open and Naukri access allowed. It is sent to `POST /ext/profile-views` as `{ profileKey, jobRoleId, openedAt }`. Quick screens and saves are counted by the server from their own requests, which carry the same `profileKey`.
- **Agreement first.** Nothing here is sent until the recruiter clicks "I agree" under `ACTIVITY_NOTICE`, once per pairing. The Chrome Web Store requires that click inside the extension. Unpairing clears it and any views not sent yet.
- **Profile key.** A SHA-256 of name, company, designation and experience as the page shows them. The page address changes with every search and the email is often hidden. No name, email or address is sent for this. If the page changes one of those values, the profile counts again.
- **Role.** The role chosen when the profile opens. If none is chosen yet, the next one chosen. On the server a Quick screen or a save moves it to the role used there.
- **Never in the way.** Views wait in storage (3 days, 500 at most) until Uhire has them. No error is shown. A server without the endpoint is asked once per panel start.

## Page reading (Naukri and Resdex)

- **Hosts.** The extension may read `*.naukri.com` and `*.resdex.com` pages only after the recruiter allows it once. These are optional permissions. On naukri.com hosts other than `resdex.*`, a page is readable only when its path contains `resdex` or `recruit`.
- **Reading on open.** If reading is already allowed, the panel reads a profile once when it opens and fills only empty fields. "Read again" reads it again. On a page that is not a profile, the automatic read says nothing; a click shows what the panel saw.
- **Frames and readers.** Every frame of the tab is captured, and the frame holding the profile is picked. Two readers run on it:
  - the structure reader (`pageread/resdex.ts`) reads `main#cv-main-content`;
  - the text reader (`pageread/text.ts`) reads that container's visible text.
  The structure reader wins on every field it gives; the text reader only fills the gaps.
- **What the text reader sees.** Where the container exists, only its text is read. The rest of the page holds the recruiter's header and other candidates.
- **Naukri pages outside Resdex are not read.** Only Resdex profiles are read today. Reading another Naukri page needs a saved copy of a real one to build and test against.
- **Notes.** Things to confirm on the call (phone not revealed, CTC split, serving notice, hidden locations) show as notes. They are not guessed into fields.
- **The CV is the primary source.** A CV is scanned as soon as it is attached, by hand or from Resdex. Its values replace values read from the page, never typed ones. Each replaced page value is listed with "Use page value" to put it back. If the name or date of birth differs, the panel warns that the CV may be another person's. Email is still never filled from the CV; it stays a suggestion.
- **Except facts the job site states.** Total experience, CTCs, notice period, serving notice, last working day, date of birth, gender and current location read from the page are kept over a differing CV value (`PAGE_WINS` in `conflicts.ts`), because the CV reader only estimates them. Each is listed with "Use CV value". The CV still fills them when the page had none.
- **CV reader remarks are a suggestion.** The parser's own `remarks` are its summary, not the CV's words, so they are shown under "Suggested remarks from the CV reader" with "Add to Remarks", never filled.
- **Checks before saving** (`checks.ts`): a note when the page and CV totals differ by 6 months or more, and when the years since the latest degree exceed stated experience by 2 years or more (ask on the screening call).
- **Short profile link, ID in its own field.** On Naukri and Resdex `profileUrl` is the page without its query (`https://resdex.naukri.com/v3/preview`). The candidate is identified by **Naukri profile ID**, the `uresid` (or `resId`, `uniqId`) from the address. Resdex's `uresid` is longer than the 60 characters the field holds, so its first 60 are kept. Other sites' links are sent as they are, without the fragment.
- **Remarks are the recruiter's.** Nothing is written into the Remarks box. Text a page offers (Naukri recruiter notes, a GitHub bio) and the Ask on call list are added after the recruiter's own text only when saving, and the panel says so above the form.
- **The attached CV on Resdex.** Resdex shows the CV as text inside a same-origin `<iframe id="cv-iframe" srcdoc=…>`, not as a file. The panel reads that text from the profile frame, so nothing is requested from Naukri. It lays the text out as a PDF (`textpdf.ts`), because the Uhire API reads PDF CVs only, then scans it like any CV: name and contact lines first, bold headings, bullets kept with their text, lines wrapped by printed width. The file is named `<name>-generated-from-resdex-profile.pdf`, its title starts "Generated from Resdex profile", and every page carries a footer saying it is not the candidate's original file. That PDF is what gets saved as the candidate's CV until the original file can be fetched. The frame is lazy loaded, so after an automatic read the panel looks again 4 times, 1.5 s apart, then asks the recruiter to scroll to the CV and click "Get attached CV".
- **Single page app safety.** Resdex swaps candidates without reloading the page. A read is only used once two copies taken 0.6 s apart match. A read that still shows the previous page's candidate is retried and then refused. A read of someone other than the person already in the form is never merged in; the recruiter can start a new capture for them instead (`identity.ts`).
- **Word CVs.** `.doc` and `.docx` files are converted to PDF in the panel (`word.ts`), because the Uhire API reads and stores PDFs only. `.docx` is unzipped and its document and header XML read (paragraphs, tabs, breaks, list bullets, text boxes once); `.doc` is read through its OLE streams and piece table, header first. The text is laid out like a generated CV, and every page says "Converted from the candidate's Word CV (name). Text only, original layout not kept." The file type is decided by its first bytes. Bullets in old `.doc` files are not kept (Word stores them as formatting, not text).
- **Download CV is step 1.** On a Naukri profile the CV box opens with a "1. Download the CV on Resdex" card ("Waiting for your download…", or the one-time file access setting if it is off). No PDF is made from the page until the recruiter asks: "No CV file on Resdex? Use the CV text from the page instead" makes the labelled PDF from the CV text, and a later download replaces it.
- **The recruiter's own downloads.** With the `downloads` permission the panel sees a CV (PDF, DOC or DOCX) downloaded from a Naukri or Resdex page in the last 5 minutes. On a profile page with no CV or only the generated one, it is attached by itself; otherwise it is offered ("Use this instead"). The file is read from disk, which needs Chrome's "Allow access to file URLs" switched on once for the extension (the panel says so and links to the setting; until then the file can be dragged in). Nothing is clicked or fetched on Naukri's page: Naukri flagged a build that did that.
- **Alt email removed.** The form no longer has it, and no reader fills it.
- **Markdown.** "Download as Markdown" exports the form, the notes and the values that were not used.
- **Not wired yet.** The GitHub and generic readers (`pageread/github.ts`, `generic.ts`) are tested but not used in the panel. Using them needs a decision on extra host permissions.
