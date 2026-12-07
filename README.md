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
- Job role bar (v2): pick one of your assigned roles, see its details, and copy its Naukri search
  string to paste into Naukri yourself. The extension never runs a search or clicks anything there.
- Screening (v2): screen the profile on screen against the chosen role and get a tier, a JD match
  score and the reasons. A verdict belongs to one page and one role, never changes the form, never
  blocks Save, and can be added to Remarks by hand.
- Copilot (v2): a chat about the chosen role, with the screened profile attached as context when
  there is one. Transcripts stay in the panel's memory only.
- On a server without the v2 endpoints, the role bar, screening and Copilot stay hidden and v1
  works as before.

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
client, and the v2 rules: role parsing, the screening body whitelist and redaction, verdict parsing,
and Copilot messages.

```bash
npm run e2e
```

Loads the built extension in Chromium and walks the whole flow against a local stand-in for the
API (`e2e/run.cjs`). It also serves the two pages in `tests/fixtures/resdex` at the real Resdex
address and reads them through the panel. The stand-in also serves the v2 endpoints (job roles,
screen, Copilot chat and clear), so the run covers picking a role, copying its search string,
screening, a verdict clearing on a page or role change, adding a verdict to Remarks, a Copilot reply,
429 and 502 on screen, and an older server where the v2 features stay hidden. Needs Playwright and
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
| `src/shared/roles.ts` | Reads job roles from the server's answers, today's first. |
| `src/shared/screening.ts` | Builds the screening request (whitelist, redaction, PDF or text) and reads the verdict. |
| `src/sidepanel/screen.ts` | The screening box and verdict card on the capture screen. |
| `src/shared/copilot.ts` | Copilot reply and usage, and the message with personal details left out. |
| `src/sidepanel/copilot.ts` | The Copilot tab. |
| `src/sidepanel/roles.ts` | The role bar: picker, stored role, role card and search string. |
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

## Job role (v2)

- **Role bar.** Under the header: the role the recruiter is working on. **Choose role** or **Change** opens a search over the roles assigned to them (title, job code or client; 300 ms after typing stops, older searches cancelled). Today's roles come first with a Today tag. No roles: "No roles assigned to you yet."
- **Stored.** The chosen role (id, title, job code only) is kept in `chrome.storage.local`, so it stays through page changes and restarts. If Uhire answers 404 for it (closed or no longer assigned), it is cleared without a message and the bar says "Pick a role".
- **Role card.** Folds open under the bar: client, band, locations, must-have skills and green signals as chips, and the Naukri search string with **Copy** ("Copied" for 2 seconds). The panel never pastes it or runs a search on Naukri. A role without one says "No search string on this role yet."
- **Older server.** If `GET /ext/job-roles` answers 404 without the JSON envelope, the server has no v2 yet: the role bar stays hidden and capture works as before.
- **Limits** (list size 30, at most 50) are in `fields.ts`; timings (300 ms, 2 s) in `config.ts`.

## Screening (v2)

- **Screen for this role.** In the capture screen, under the CV. Enabled once a role is chosen and there is something to screen: skills in the form, page text, or an attached CV. Otherwise a short hint says what is missing. Screening only reads the form: it never changes a field and never blocks Save.
- **What is sent** (`POST /ext/screen`, `shared/screening.ts`): the role id, platform, the short profile link, and `profile` built from `SCREEN_PROFILE_KEYS` in `fields.ts` (the contract's list exactly) through the same per field check as a save. A value that would fail that check is left out. The attached PDF goes when the body stays under 9.8 MB; otherwise the page text goes as `resumeText` (up to 30000 characters).
- **Personal details never go.** Name, email, mobile, date of birth, gender and PAN are not in the whitelist. The page text has them blanked out before it is sent: the candidate's name parts as whole words, every email, every phone-like number, their date of birth however it is written, any PAN, and lines labelled Date of Birth, Gender, PAN, Marital status, Mobile or Email. A unit test fills every field and checks none of it reaches the body. **The attached PDF goes as it is**: it cannot be redacted reliably in the browser, so Uhire's backend has to keep personal details out of what it sends to the AI.
- **The verdict** shows the tier, "JD match 82 / 100" as a small bar (never a headline number), the summary, strengths, gaps, missing must-haves, and "Based on 5 interviewed profiles" or "Based on the job description only", with the fixed line "A verdict means open and read. It never rejects anyone." REJECT is styled neutral.
- **One page, one role.** A verdict is kept in that page's draft under the role id. It shows only while the form is on that page and that role is chosen. A screening still running when the page or role changes is cancelled, and a late answer is dropped.
- **Add verdict to remarks** adds one line ("Screened for PO-7F3K2M: STRONG SHORTLIST, 82") when Remarks has room, marked typed. It is not added twice. This is the only way a verdict reaches a save; the capture body itself is unchanged.
- **Screen again** appears once the screened fields, page text or CV change. **Screen for another role** opens the role picker.
- **States**: a loading skeleton with "Screening…"; 429 shows the server's message and counts down `retryAfter` before the button comes back; 400 and 502 show the server's message with Try again; offline says so; 404 means the role is gone, so the role bar is cleared.

## Copilot (v2)

- **Two tabs, Capture and Copilot.** Switching only hides one and shows the other, so the form, its draft and anything typed stay as they were. Ctrl+Enter does not save while Copilot is open; Alt+Shift+C brings the Capture tab back. On a server without v2 there are no tabs.
- **About the chosen role.** Without a role, Copilot asks for one. Each message sends the role id, the message, and the screening on the capture screen when one is showing for this page and role. A "This profile" chip shows when it is attached; × detaches it, "Attach this profile" brings it back.
- **No personal details.** The candidate's name, email, phone numbers, date of birth and PAN (from the form) are blanked out of the recruiter's message before it is sent, and the message says so underneath.
- **Plain text.** Messages and replies are shown as text with their line breaks. Nothing from the server is ever inserted as HTML.
- **Usage** ("4 of 40 this hour") from the last reply, **Clear chat** (clears the role's conversation on the server), Enter sends, Shift+Enter adds a line, the box is disabled while waiting. 429 counts down before Send comes back; 400 and 502 show the server's message and put the unanswered message back in the box; 404 clears the role.
- **Memory only.** The transcript is kept per role for this panel session. Nothing from the chat is written to storage.

## Page reading (Naukri and Resdex)

- **Hosts.** The extension may read `*.naukri.com` and `*.resdex.com` pages only after the recruiter allows it once. These are optional permissions. On naukri.com hosts other than `resdex.*`, a page is readable only when its path contains `resdex` or `recruit`.
- **Reading on open.** If reading is already allowed, the panel reads a profile once when it opens and fills only empty fields. "Read again" reads it again. On a page that is not a profile, the automatic read says nothing; a click shows what the panel saw.
- **Frames and readers.** Every frame of the tab is captured, and the frame holding the profile is picked. Two readers run on it:
  - the structure reader (`pageread/resdex.ts`) reads `main#cv-main-content`;
  - the text reader (`pageread/text.ts`) reads that container's visible text.
  The structure reader wins on every field it gives; the text reader only fills the gaps.
- **What the text reader sees.** Where the container exists, only its text is read. The rest of the page holds the recruiter's header and other candidates.
- **Candidate text for screening.** Each read also keeps the candidate's own text: their block of the page (from their name to where the similar profiles start) and the attached CV text, up to 30000 characters (`SCREEN_TEXT_MAX`). It stays in the panel's memory for screening, is never written to drafts, and is cleared when the page changes. If the reader cannot tell where the candidate starts, no page text is kept, so the recruiter's own header is never passed on.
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
