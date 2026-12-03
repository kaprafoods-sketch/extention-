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

Unit tests for validation, the CV normaliser, the Resdex reading rules, error mapping and the API
client.

```bash
npm run e2e
```

Loads the built extension in Chromium and walks the whole flow against a local stand-in for the
API (`e2e/run.cjs`). It also serves the two pages in `tests/fixtures/resdex` at the real Resdex
address and reads them through the panel. Needs Playwright and its Chromium available to Node.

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
| `src/shared/api.ts` | The five API calls and the response envelope. |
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

## Page reading (Naukri and Resdex)

- **Hosts.** The extension may read `*.naukri.com` and `*.resdex.com` pages only after the recruiter allows it once. These are optional permissions. On naukri.com hosts other than `resdex.*`, a page is readable only when its path contains `resdex` or `recruit`.
- **Reading on open.** If reading is already allowed, the panel reads a profile once when it opens and fills only empty fields. "Read again" reads it again. On a page that is not a profile, the automatic read says nothing; a click shows what the panel saw.
- **Frames and readers.** Every frame of the tab is captured, and the frame holding the profile is picked. Two readers run on it:
  - the structure reader (`pageread/resdex.ts`) reads `main#cv-main-content`;
  - the text reader (`pageread/text.ts`) reads that container's visible text.
  The structure reader wins on every field it gives; the text reader only fills the gaps.
- **What the text reader sees.** Where the container exists, only its text is read. The rest of the page holds the recruiter's header and other candidates.
- **Notes.** Things to confirm on the call (phone not revealed, CTC split, serving notice, hidden locations) show as notes. They are not guessed into fields.
- **Attached CV.** "Get attached CV" (or the automatic fetch) makes at most one request, using the recruiter's own Resdex session, in the profile's frame. The file then goes through the same PDF checks as a hand-attached CV. On the saved fixtures, Resdex's "Download CV" is a button with no link, so this can only work where the page shows the CV in a frame, embed or PDF link. That is not yet confirmed on a live page.
- **The CV is the primary source.** A CV is scanned as soon as it is attached, by hand or from Resdex. Its values replace values read from the page, never typed ones. Each replaced page value is listed with "Use page value" to put it back. If the name or date of birth differs, the panel warns that the CV may be another person's. Email is still never filled from the CV; it stays a suggestion.
- **Auto CV from Resdex.** After the panel reads a profile by itself, it also tries to fetch the attached CV, with one request at most. It stays quiet when there is none.
- **Word CVs.** `.doc` and `.docx` files are recognised, but the Uhire API reads and stores PDFs only, so the recruiter is asked to save the file as PDF. Accepting Word files needs the API to accept them (see below).
- **Alt email removed.** The form no longer has it, and no reader fills it.
- **Markdown.** "Download as Markdown" exports the form, the notes and the values that were not used.
- **Not wired yet.** The GitHub and generic readers (`pageread/github.ts`, `generic.ts`) are tested but not used in the panel. Using them needs a decision on extra host permissions.
