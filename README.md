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
