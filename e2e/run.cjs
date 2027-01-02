const http = require("http");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { chromium } = require("playwright");
// Drives the built extension in Chromium against a local stand-in for the Uhire API.
// Run with: npm run e2e   (needs Playwright and its Chromium available to Node)

const PORT = 8765;
const EXT = path.resolve("dist-e2e");
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), "uhire-e2e-shots");
fs.mkdirSync(SHOTS, { recursive: true });

const PARSED = {
  firstName: "Rahul", middleName: null, lastName: "Sharma", primaryMobile: "9876543210", dob: "1996-04-12",
  skills: ["SQL", "Power BI", "Python", "Excel"], industryExperience: "BFSI, IT Services, Banking",
  domainExperience: ["Credit Risk"], totalExperienceYears: 5.2, relevantExperienceYears: 4, seniorityLevel: "Mid",
  currentCompany: "Infosys", currentDesignation: "Senior Data Analyst", employmentType: "Full time",
  ugDegree: "B.Tech", ugSpecialization: "Computer Science", ugInstitute: "RV College of Engineering",
  ugYearOfPassing: 2018, pgDegree: null, certifications: ["CFA", "PMP"], currentLocation: "Bengaluru",
  preferredLocations: ["Bengaluru", "Pune"], openToRelocate: "Yes", noticePeriodDays: 60, offerInHand: false,
  currentCTC: 12.5, currentCTCFixed: 11, currentCTCVariable: 1.5, expectedCTC: 16,
  linkedInUrl: "linkedin.com/in/rahul-sharma", remarks: null, resumeText: "Rahul Sharma | rahul.sharma@gmail.com | Bengaluru",
};

// What the fake parser returns for the CV text on the employed Resdex fixture (iframe#cv-iframe).
const PARSED_ANANYA = {
  firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com", primaryMobile: "9812345678", dob: null,
  skills: ["SQL", "Python", "Power BI", "Tableau", "Advanced Excel", "Credit Risk"], totalExperienceYears: 1.5,
  remarks: "AI summary: holds CFA and FRM.",
  currentCompany: "Northwind Analytics", currentDesignation: "Senior Data Analyst",
  ugDegree: "BBA", ugInstitute: "Sample College of Commerce, Pune", ugYearOfPassing: 2019,
  pgDegree: "MBA", pgSpecialization: "Finance", pgInstitute: "Example Institute of Management", pgYearOfPassing: 2021,
  currentLocation: "Noida", resumeText: "ANANYA KULKARNI ananya.k@example.com",
};

// v2 job roles. "gone" answers 404 once picked, as a role closed or unassigned in the meantime.
const ROLES = [
  { id: "r1", jobCode: "PO-7F3K2M", title: "Credit Risk Analyst", clientName: "EXL", bandLevel: "B2, C1 · 4-9 yrs", locations: ["Gurgaon"], today: false,
    mustHaveSkills: ["SAS", "SQL", "Credit risk scorecards"], greenSignals: ["Basel", "Big 4"], naukriSearchString: '("credit risk" OR "risk analytics") AND (SAS OR Python)',
    description: "Builds and monitors retail credit scorecards.\nReports to the risk head." },
  { id: "r2", jobCode: "PO-2A9QX1", title: "Data Engineer", clientName: "Acme Bank", bandLevel: "C1 · 5-8 yrs", locations: ["Pune", "Bengaluru"], today: true,
    mustHaveSkills: ["Spark", "Airflow"], greenSignals: [], naukriSearchString: null, description: "" },
  { id: "gone", jobCode: "PO-GONE01", title: "Closed Role", clientName: "Old Client", bandLevel: "", locations: [], today: false,
    mustHaveSkills: [], greenSignals: [], naukriSearchString: null, description: "" },
];
const ROLES_SEARCH = ROLES[0].naukriSearchString;
const summaryOf = ({ id, jobCode, title, clientName, bandLevel, locations, today }) => ({ id, jobCode, title, clientName, bandLevel, locations, today });

const SCREEN_PROFILE_KEYS = ["firstName", "gender", "reasonForChange", "currentCompany", "currentDesignation", "employmentType", "totalExperienceMonths", "relevantExperienceMonths",
  "relevantExperience", "industryExperience", "domainExperience", "skills", "clientFacingExposure", "teamHandlingExposure", "currentLocation",
  "preferredLocations", "openToRelocate", "shiftPreference", "workModePreference", "currentCTC", "expectedCTC", "noticePeriodDays",
  "noticePeriodServing", "ugDegree", "ugSpecialization", "ugInstitute", "pgDegree", "pgSpecialization", "pgInstitute", "certifications"];

const state = { tokenValid: true, captures: [], views: [], checks: [], calls: [], noV2: false, files: {}, fileCount: 0, byFileId: [], storageDown: false, reused: false, screens: [], screenGone: false, screen429: false, screenFails: false, screenDelay: 0 };
const env = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ statusCode: status, success: status < 300, timestamp: new Date().toISOString(), ...body }));
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    state.calls.push(`${req.method} ${url.pathname}`);
    // Stands in for the storage a CV is uploaded to.
    if (url.pathname.startsWith("/storage/")) {
      if (state.storageDown || req.headers.authorization) { res.writeHead(403); return res.end(); }
      state.files[url.pathname.split("/").pop()] = raw.toString("base64");
      res.writeHead(200); return res.end();
    }
    const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    if (body.resumeFileId) {
      state.byFileId.push(url.pathname);
      if (body.resumePdfBase64) return env(res, 400, { message: "Send the CV once, not twice" });
      body.resumePdfBase64 = state.files[body.resumeFileId] || "";
    }
    if (url.pathname.startsWith("/profile")) { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<h1>Profile page</h1>"); }
    if (url.pathname === "/api/v1/ext/pair") {
      if (body.code !== "AB12CD") return env(res, 400, { message: "Invalid or expired pairing code. Generate a new one from the portal." });
      state.pairBody = body;
      return env(res, 200, { message: "Extension paired successfully", data: { token: "a".repeat(64), user: { fullName: "Priya Verma", email: "priya@uhire.in" } } });
    }
    if (req.headers.authorization !== `Bearer ${"a".repeat(64)}` || !state.tokenValid)
      return env(res, 401, { message: "Pairing revoked or invalid. Pair the extension again from the portal.", data: { unpaired: true } });
    // A server without these routes answers as api.uhire.in does: a 404 inside the usual envelope.
    if (state.noV2 && /^\/api\/v1\/ext\/(job-roles|screen|copilot)/.test(url.pathname)) {
      return env(res, 404, { message: `Endpoint '${req.method} ${url.pathname}' not found`, data: { path: url.pathname, method: req.method } });
    }
    if (url.pathname === "/api/v1/ext/job-roles") return env(res, 200, { data: { jobRoles: ROLES.slice(0, Number(url.searchParams.get("limit"))).map(summaryOf) } });
    if (url.pathname.startsWith("/api/v1/ext/job-roles/")) {
      const id = decodeURIComponent(url.pathname.split("/").pop());
      const role = ROLES.find((r) => r.id === id && id !== "gone");
      if (!role) return env(res, 404, { message: "Job role not found" });
      const { today, ...full } = role;
      return env(res, 200, { data: full });
    }
    if (url.pathname === "/api/v1/ext/screen") {
      state.screens.push(body);
      if (state.screenGone) return env(res, 404, { message: "Endpoint 'POST /api/v1/ext/screen' not found", data: { path: url.pathname } });
      if (state.screenFails) {
        // As the live server does on a long run: status 200 and spaces first, the failure after.
        res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        res.write("   ");
        return setTimeout(() => res.end(JSON.stringify({ statusCode: 422, success: false, message: "Screening could not finish. Try again in a minute." })), 300);
      }
      if (state.screen429) return env(res, 429, { message: "You have used this hour's screenings.", data: { retryAfter: 3 } });
      const verdict = { matchScore: 82, summary: ["Four years of credit risk analytics in BFSI."], strengths: ["SAS and SQL scorecards"],
        gaps: ["No Basel exposure shown"], suggestedQA: [{ question: "Walk me through a scorecard you built.", idealAnswer: "Names the data and the cut-off.", confidence: 0.9 }], reused: state.reused, screenedAt: "2027-01-01T12:10:00.000Z" };
      return setTimeout(() => env(res, 200, { data: verdict }), state.screenDelay);
    }
    if (url.pathname === "/api/v1/ext/me") return env(res, 200, { data: { fullName: "Priya Verma", email: "priya@uhire.in" } });
    if (url.pathname === "/api/v1/ext/profile-views") {
      if (state.noViews) return env(res, 404, { message: "Endpoint 'POST /api/v1/ext/profile-views' not found", data: { path: url.pathname } });
      state.views.push(...body.views);
      return env(res, 200, { data: {} });
    }
    if (url.pathname === "/api/v1/ext/candidate-exists") {
      state.checks.push(Object.fromEntries(url.searchParams));
      const exists = url.searchParams.get("email") === "exists@uhire.in";
      return env(res, 200, { data: exists ? { exists: true, path: "/candidate/view/111" } : { exists: false } });
    }
    if (url.pathname === "/api/v1/ext/cv-upload-url") {
      const fileId = `f${++state.fileCount}`;
      return env(res, 200, { data: { fileId, uploadUrl: `http://127.0.0.1:${PORT}/storage/${fileId}` } });
    }
    if (url.pathname === "/api/v1/ext/parse-cv") {
      if (!Buffer.from(body.resumePdfBase64, "base64").toString("latin1").startsWith("%PDF-")) return env(res, 400, { message: "File is not a PDF" });
      const pdfText = Buffer.from(body.resumePdfBase64, "base64").toString("latin1");
      state.lastPdfText = pdfText;
      return env(res, 200, { data: { parsedTextChars: 5321, parsed: pdfText.includes("ANANYA KULKARNI") ? PARSED_ANANYA : PARSED } });
    }
    if (url.pathname === "/api/v1/ext/capture") {
      state.captures.push(body);
      const c = body.captured;
      if (c.reasonForChange === "trigger400")
        return env(res, 400, { message: "gender: must be one of …", data: { errors: ["gender: must be one of Male, Female, Transgender, Other, Prefer not to say", "expectedCTC: must be a number between 0 and 1000"] } });
      if (c.reasonForChange === "trigger-single") return env(res, 400, { message: "Institute is required" });
      if (c.reasonForChange === "trigger409") return env(res, 409, { message: "This candidate already exists in Uhire — not saved again.", data: { exists: true, path: "/candidate/view/222" } });
      if (c.reasonForChange === "trigger500") return env(res, 500, { message: "Internal server error" });
      return env(res, 201, { message: "Candidate saved with attached CV", data: { userId: "u1", path: "/candidate/view/333", resumeAttached: !!body.resumePdfBase64 } });
    }
    env(res, 404, { message: "Not found" });
  });
});

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  -> " + detail : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "uhire-")), {
    channel: "chromium", headless: true, viewport: { width: 380, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-proxy-server"],
  });
  let sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const extId = new URL(sw.url()).host;
  // "Allow access to file URLs", as the recruiter switches it on once, so downloads can be read.
  const ext = await ctx.newPage();
  await ext.goto("chrome://extensions/");
  await ext.evaluate((id) => new Promise((r) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, fileAccess: true }, r)), extId);
  await ext.close();
  await new Promise((r) => setTimeout(r, 1500)); // the extension restarts with the new setting
  sw = ctx.serviceWorkers().find((w) => w.url().includes(extId)) || (await ctx.waitForEvent("serviceworker"));
  const panelUrl = `chrome-extension://${extId}/src/sidepanel/index.html`;
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + ".png"), fullPage: true });
  const field = (k) => page.locator(`.field[data-key="${k}"]`);
  const input = (k) => field(k).locator("input,select,textarea").first();
  // Sources are silent (no badge): they are kept on the field for hover and checks.
  const src = (k) => field(k).getAttribute("data-source");
  const save = page.locator(".footer .btn.primary");

  // 1. Pairing
  await page.goto(panelUrl);
  await page.waitForSelector(".code-input");
  check("unpaired browser shows pairing screen", true);
  await shot("01-pair");
  check("pairing screen lists the one-time setup", /Read Naukri pages/.test(await page.textContent(".setup")) && /Allow access to file URLs/.test(await page.textContent(".setup")));
  await page.fill(".code-input", "zz99zz");
  await page.waitForFunction(() => document.querySelector(".pair .error")?.textContent);
  check("bad code shows the server message", (await page.textContent(".pair .error")).includes("Invalid or expired"));
  // Pairs by itself on the sixth character, no click.
  await page.fill(".code-input", "ab 12cd");
  await page.waitForSelector(".form");
  check("pairing sends cleaned code + deviceInfo", state.pairBody.code === "AB12CD" && !!state.pairBody.deviceInfo, JSON.stringify(state.pairBody));
  check("after pairing the panel asks to agree to team reports, and counts nothing before that", (await page.textContent(".activity-notice")).includes("does not record your other browsing") && state.views.length === 0);
  await page.click(".activity-notice .btn");
  check("the notice goes once agreed", (await page.locator(".activity-notice").count()) === 0);
  check("header shows paired recruiter", (await page.textContent("#who")).includes("Paired as Priya Verma"));

  // 1b. Job role dropdown
  const roleSelect = page.locator(".role-select");
  const pickRole = (label) => page.evaluate((t) => [...document.querySelectorAll(".role-select option")].find((o) => o.textContent.includes(t)).value, label)
    .then((v) => roleSelect.selectOption(v));
  await page.waitForFunction(() => document.querySelectorAll(".rolebar:not([hidden]) .role-select option").length === 4);
  const groups = await page.locator(".role-select optgroup").evaluateAll((gs) => gs.map((g) => `${g.label}: ${[...g.children].map((o) => o.textContent).join(", ")}`));
  check("dropdown lists the assigned roles, today's first", groups[0] === "Today: Data Engineer · Acme Bank · PO-2A9QX1" && groups[1].startsWith("Other assigned roles: Credit Risk Analyst · EXL · PO-7F3K2M"), groups.join(" | "));
  check("no role chosen to start with", (await roleSelect.inputValue()) === "" && (await page.locator(".role-card").count()) === 0);
  check("no Copilot tab", await page.locator("#tabs").isHidden() && (await page.locator(".copilot").count()) === 0);
  await pickRole("Credit Risk Analyst");
  await page.waitForSelector(".role-card .rs-box");
  check("role card shows must-haves and green signals as chips",
    (await page.locator(".role-card .chip.must").allTextContents()).join("|") === "SAS|SQL|Credit risk scorecards" && (await page.locator(".role-card .chip.green").allTextContents()).join("|") === "Basel|Big 4");
  await page.click(".role-desc > summary");
  check("role card shows the job description with its line breaks", (await page.locator(".jd-box").innerText()) === "Builds and monitors retail credit scorecards.\nReports to the risk head.");
  // Chrome cannot grant clipboard access to an extension origin in a test, so record what is written.
  const recordClipboard = () => page.evaluate(() => { window.__clip = null; navigator.clipboard.writeText = async (t) => { window.__clip = t; }; });
  await recordClipboard();
  await page.click(".copy-search");
  await page.waitForFunction(() => document.querySelector(".copy-search")?.textContent === "Copied");
  const clip = await page.evaluate(() => window.__clip);
  check("Copy puts the search string on the clipboard and says Copied", clip === ROLES_SEARCH, clip);
  await page.waitForFunction(() => document.querySelector(".copy-search")?.textContent === "Copy", null, { timeout: 4000 });
  check("Copied goes back to Copy after 2 seconds", true);
  const storedRole = (await sw.evaluate(() => chrome.storage.local.get("jobRole"))).jobRole;
  check("chosen role stored as id, title and job code", storedRole && Object.keys(storedRole).sort().join() === "id,jobCode,title" && storedRole.id === "r1" && storedRole.title === "Credit Risk Analyst" && storedRole.jobCode === "PO-7F3K2M", JSON.stringify(storedRole));
  await shot("01b-role");
  // A role with nothing filled in says so.
  await pickRole("Data Engineer");
  await page.waitForFunction(() => /No search string on this role yet/.test(document.querySelector(".role-card")?.textContent || ""));
  check("a role without a search string or green signals says so", (await page.textContent(".role-card")).includes("No green signals on this role yet."));
  // A role that is gone is cleared and leaves the dropdown.
  await pickRole("Closed Role");
  await page.waitForFunction(() => /closed or no longer assigned/.test(document.querySelector(".role-msg")?.textContent || ""));
  await page.waitForTimeout(100);
  check("a role that returns 404 is cleared and leaves the dropdown", !(await sw.evaluate(() => chrome.storage.local.get("jobRole"))).jobRole
    && (await roleSelect.inputValue()) === "" && !(await roleSelect.textContent()).includes("Closed Role"));
  await page.click(".role-refresh");
  await page.waitForFunction(() => document.querySelectorAll(".role-select option").length === 4 && document.querySelector(".role-msg").hidden);
  check("Refresh loads the assigned roles again", true);
  await pickRole("Credit Risk Analyst");
  await page.waitForSelector(".role-card .rs-box");
  await page.reload();
  // After a restart the card starts folded.
  await page.waitForSelector(".role-card .rs-box", { state: "attached" });
  check("the chosen role survives a restart", (await roleSelect.inputValue()) === "r1");
  await page.waitForSelector(".form");

  // 2. Empty save
  await save.click();
  const errCount = await page.locator(".field.has-error").count();
  check("empty save flags the 5 required fields, no request sent", errCount === 5 && state.captures.length === 0, `flagged ${errCount}`);
  await shot("02-empty-errors");

  // 3. Wrong file, then CV parse
  const notPdf = path.join(os.tmpdir(), "cv.txt"); fs.writeFileSync(notPdf, Buffer.alloc(2000, "x"));
  await page.setInputFiles('input[type="file"]', notPdf);
  await page.waitForSelector(".cv .error");
  check("non PDF rejected before upload", (await page.textContent(".cv .error")).includes("not a PDF") && !state.calls.includes("POST /api/v1/ext/parse-cv"));
  const pdf = path.join(os.tmpdir(), "Rahul_Sharma.pdf"); fs.writeFileSync(pdf, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(40000, "a")]));
  const pdf2 = path.join(os.tmpdir(), "Rahul_Sharma_2.pdf"); fs.writeFileSync(pdf2, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(41000, "b")]));
  const word = path.join(os.tmpdir(), "Rahul_Sharma.docx"); fs.writeFileSync(word, Buffer.alloc(3000, "w"));
  await page.setInputFiles('input[type="file"]', word);
  await page.waitForSelector(".cv .error");
  check("a broken Word file gets a clear message, nothing sent", /save it as PDF/i.test(await page.textContent(".cv .error")) && !state.calls.includes("POST /api/v1/ext/parse-cv"));
  await page.setInputFiles('input[type="file"]', pdf);
  await page.waitForSelector(".cv > .ok");
  check("CV is scanned as soon as it is attached, no click", state.calls.includes("POST /api/v1/ext/parse-cv"));
  check("parse fills the form", (await input("lastName").inputValue()) === "Sharma" && (await input("ugDegree").inputValue()) === "B.Tech / B.E.", await page.textContent(".cv > .ok"));
  check("years become months", (await field("totalExperienceMonths").locator("input").nth(0).inputValue()) === "5" && (await field("totalExperienceMonths").locator("input").nth(1).inputValue()) === "2");
  check("total CTC worked out and locked", (await input("currentCTC").inputValue()) === "12.5" && (await input("currentCTC").isDisabled()));
  const droppedText = await page.textContent(".cv-notes");
  check("off-list values reported, not guessed", /Banking/.test(droppedText) && /PMP/.test(droppedText) && /Full time/.test(droppedText) && (await input("employmentType").inputValue()) === "", droppedText.slice(0, 60));
  check("errors on fields the CV filled are cleared", (await page.locator(".field.has-error").count()) === 1 && (await field("email").getAttribute("class")).includes("has-error"));
  check("email is not auto filled", (await input("email").inputValue()) === "");
  await page.locator(".cv-notes summary").click();
  await shot("03-after-parse");
  await field("email").locator(".btn.link").click();
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("New to Uhire"));
  check("CV email suggestion used and duplicate check says new", (await input("email").inputValue()) === "rahul.sharma@gmail.com");

  // 4. Duplicate email
  await input("email").fill("exists@uhire.in");
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("Already in Uhire"));
  check("existing email disables Save", await save.isDisabled());
  await page.waitForSelector(".ready .dup.exists");
  check("duplicate banner says Already in Uhire, with Open in Uhire", /Already in Uhire/.test(await page.textContent(".ready .dup")) && (await page.locator(".ready .dup .btn.link").count()) === 1);
  await shot("04-exists");
  await input("email").fill("rahul.sharma@gmail.com");
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("New to Uhire"));
  check("changing the email re-enables Save", !(await save.isDisabled()));

  // 5. Draft survives a reload (PDF does not)
  await page.waitForTimeout(700);
  await page.reload();
  await page.waitForSelector(".form");
  check("draft restored after reload", (await input("lastName").inputValue()) === "Sharma" && (await page.textContent(".cv")).includes("Attach the CV again"));
  await page.setInputFiles('input[type="file"]', pdf);
  await page.waitForSelector(".cv > .ok");
  check("re-scanning the same CV leaves typed values alone", (await input("email").inputValue()) === "rahul.sharma@gmail.com");

  // 6. Server side errors
  await input("reasonForChange").fill("trigger400");
  await save.click();
  await page.waitForSelector('.field[data-key="gender"].has-error');
  check("400 with data.errors highlights each field", (await field("expectedCTC").getAttribute("class")).includes("has-error") && (await field("gender").locator(".error").textContent()).startsWith("must be one of"));
  await shot("05-server-errors");
  await input("reasonForChange").fill("trigger-single");
  await save.click();
  await page.waitForSelector('.field[data-key="ugInstitute"].has-error');
  check("400 single message highlights its field", (await page.textContent(".footer .notice.bad")).includes("Institute is required"));
  await input("reasonForChange").fill("trigger500");
  await save.click();
  await page.waitForFunction(() => document.querySelector(".footer .notice.bad")?.textContent.includes("Something went wrong"));
  check("500 keeps the form", (await input("lastName").inputValue()) === "Sharma");
  await input("reasonForChange").fill("trigger409");
  await save.click();
  await page.waitForFunction(() => document.querySelector(".foot-note")?.textContent.includes("already in Uhire"));
  check("409 disables Save and offers Open in Uhire", (await save.isDisabled()) && (await page.locator(".foot-note .btn.link").count()) === 1);

  // 7. Successful save
  await input("email").fill("rahul.s@gmail.com");
  await input("reasonForChange").fill("");
  await input("gender").selectOption("Male");
  await field("workModePreference").locator(".chip", { hasText: "Hybrid" }).click();
  await input("noticePeriodServing").selectOption("true");
  await input("lastWorkingDay").fill("2026-12-31");
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("New to Uhire"));
  await save.click();
  await page.waitForSelector(".saved");
  await shot("06-saved");
  const sent = state.captures.at(-1);
  const c = sent.captured;
  check("each attached CV is uploaded once (attached twice here), then read and saved by its id", state.byFileId.includes("/api/v1/ext/parse-cv") && state.byFileId.includes("/api/v1/ext/capture")
    && state.fileCount === 2 && state.calls.filter((c) => c.startsWith("PUT /storage/")).length === state.fileCount
    && state.calls.filter((c) => c.endsWith("/parse-cv")).length === state.fileCount, [state.fileCount, ...Object.entries(state.files).map(([k, v]) => `${k}:${v.length}:${v.slice(-12)}`), ...state.calls.filter((c) => /storage|upload|parse|capture/.test(c)), ...state.byFileId].join(" , "));
  // From here storage is down: every later read and save must still work with the file in the request.
  state.storageDown = true;
  state.byFileId = [];
  console.log(JSON.stringify({ ...sent, resumePdfBase64: `<${sent.resumePdfBase64?.length} chars>`, resumeParsedData: sent.resumeParsedData ? "<present>" : undefined }, null, 1));
  check("capture payload types match the document",
    c.totalExperienceMonths === 62 && c.relevantExperienceMonths === 48 && c.currentCTCFixed === 11 && !("currentCTC" in c)
    && c.noticePeriodServing === true && c.lastWorkingDay === "2026-12-31" && c.offerInHand === false
    && Array.isArray(c.industryExperience) && c.industryExperience.join() === "BFSI,IT Services"
    && c.certifications.join() === "CFA" && c.linkedInUrl === "https://www.linkedin.com/in/rahul-sharma"
    && !("seniorityLevel" in c) && !("fullName" in c) && !("employmentType" in c) && !("middleName" in c)
    && c.workModePreference.join() === "Hybrid" && c.ugYearOfPassing === 2018);
  check("fieldSources, platform, URL and CV sent", sent.fieldSources.lastName === "cv" && sent.fieldSources.gender === "typed" && sent.fieldSources.email === "typed"
    && sent.platform === "other" && sent.profileUrl === panelUrl && sent.resumeFilename === "Rahul_Sharma.pdf"
    && Buffer.from(sent.resumePdfBase64, "base64").length === 40009, JSON.stringify(sent.fieldSources).slice(0, 80));
  check("resumeParsedData sent because the CV was scanned in this session", !!sent.resumeParsedData);
  const [portal] = await Promise.all([ctx.waitForEvent("page"), page.click(".saved .btn.primary")]);
  check("Open in Uhire goes to the portal path", portal.url().startsWith("https://portal.uhire.in/") && decodeURIComponent(portal.url()).includes("/candidate/view/333"), portal.url());
  await portal.close();
  await page.bringToFront();
  await page.click(".saved >> text=Capture another");
  await page.waitForSelector(".form");
  check("draft cleared after save", (await input("lastName").inputValue()) === "");

  // 8. Moving to another page with unsaved work
  await input("lastName").fill("Unsaved");
  const other = await ctx.newPage();
  await other.goto(`http://127.0.0.1:${PORT}/profile/9`);
  await page.waitForFunction(() => { const b = document.querySelector(".capture > .notice.warn"); return b && !b.hidden; }, null, { timeout: 5000 }).catch(() => {});
  check("moving to another page keeps typed work and asks", (await input("lastName").inputValue()) === "Unsaved" && (await page.locator(".capture > .notice.warn").isVisible()), await page.locator(".capture > .notice.warn").textContent());
  await other.close();
  await page.bringToFront();

  // 9. Reading a Resdex profile (sanitised copies of real pages, served at the real host)
  const FIX = path.resolve("tests/fixtures/resdex");
  const ORIGINAL_PDF = Buffer.from(`%PDF-1.4\n% ANANYA KULKARNI ORIGINAL CV\n${"% filler line for the test file\n".repeat(30)}%%EOF\n`, "latin1");
  const WORD_DIR = path.resolve("tests/fixtures/word");
  await ctx.route("https://resdex.naukri.com/**", (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.pathname === "/cvfile/Ananya_Kulkarni_Resume.pdf") return route.fulfill({ status: 200, contentType: "application/pdf", headers: { "content-disposition": 'attachment; filename="Ananya_Kulkarni_Resume.pdf"' }, body: ORIGINAL_PDF });
    if (reqUrl.pathname === "/cvfile/rohan.docx") return route.fulfill({ status: 200, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", headers: { "content-disposition": 'attachment; filename="rohan.docx"' }, body: fs.readFileSync(path.join(WORD_DIR, "rohan.docx")) });
    const f = reqUrl.searchParams.get("f");
    const file = path.join(FIX, `${f}.html`);
    let body = /^[a-z]+$/.test(f || "") && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "<html><body><h1>Search resumes</h1></body></html>";
    // cv=late: Resdex lazy loads the CV frame; fill its srcdoc only after a few seconds.
    if (new URL(route.request().url()).searchParams.get("cv") === "late") {
      body = body.replace(/(<iframe id="cv-iframe"[^>]*?) srcdoc="([^"]*)"/, (_m, open, doc) =>
        `${open}></iframe><script>setTimeout(() => { document.getElementById("cv-iframe").srcdoc = ${JSON.stringify(doc.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))}; }, 14000)</script><iframe hidden`);
    }
    // links=1: download links the recruiter clicks themselves (a real, trusted click).
    if (reqUrl.searchParams.get("links")) body = body.replace("</body>", '<a id="dl-pdf" href="/cvfile/Ananya_Kulkarni_Resume.pdf">pdf</a> <a id="dl-docx" href="/cvfile/rohan.docx">docx</a></body>');
    return route.fulfill({ status: 200, contentType: "text/html", body });
  });
  const rdx = await ctx.newPage();
  const tabFetches = [];
  rdx.on("request", (req) => { if (["fetch", "xhr"].includes(req.resourceType())) tabFetches.push(req.url()); });
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=employed");
  await page.waitForFunction(() => { const b = document.querySelector(".capture > .notice.warn"); return b && !b.hidden; });
  await page.click(".capture > .notice.warn .btn.link");
  await page.waitForSelector(".page-read:not([hidden]) .btn");
  check("Resdex profile detected and reading offered", (await page.inputValue(".platform")) === "resdex");
  // Reading is already allowed in this build, so the panel reads the profile without a click.
  await page.waitForSelector(".page-read > .ok, .page-read > .error");
  const readMsg = await page.textContent(".page-read");
  check("an allowed profile page is read on open, once", /Filled \d+ fields/.test(readMsg) && (await page.textContent(".page-read .btn")) === "Read again", readMsg);
  const val = (k) => input(k).inputValue();
  // Step 1 is the recruiter's own Download CV: no PDF is made from the page before that.
  const parseCount = () => state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length;
  const parsesAtRead = parseCount();
  await page.waitForTimeout(1500);
  check("no PDF made from the page before the download; step 1 says to download the CV", (await page.locator(".cv-name").count()) === 0 && parseCount() === parsesAtRead
    && (await page.textContent(".cv-step")).includes("Download the CV on Resdex") && (await page.textContent(".cv-step")).includes("Waiting for your download"));
  await shot("07b-download-step");
  // No CV file on Resdex: the CV text on the page (iframe#cv-iframe) is made into a PDF, on request.
  const useCvText = () => page.click("text=Use the CV text from the page instead");
  await useCvText();
  await page.waitForFunction(() => /from the CV|Nothing new to fill from this CV/.test(document.querySelector(".cv > .ok")?.textContent || ""));
  check("fallback: CV text from the Resdex frame made into a labelled PDF and scanned", (await page.textContent(".cv-name")).includes("ananya-kulkarni-generated-from-resdex-profile.pdf")
    && parseCount() === parsesAtRead + 1 && (await page.textContent(".cv")).includes("Click Download CV on Resdex to replace it"), await page.textContent(".cv"));
  check("CV fills what the page lacks (mobile, UG degree)", (await val("primaryMobile")) === "9812345678" && (await src("primaryMobile")) === "cv"
    && (await val("ugDegree")) === "BBA");
  check("no request sent to Naukri to get the CV", tabFetches.length === 0, tabFetches.join(" "));
  check("page read fills the form", /Filled \d+ fields from this page/.test(readMsg)
    && (await val("firstName")) === "Ananya" && (await val("lastName")) === "Kulkarni"
    && (await val("currentCompany")) === "Northwind Analytics" && (await val("currentDesignation")) === "Senior Data Analyst"
    && (await val("currentCTC")) === "3" && (await val("expectedCTC")) === "6" && (await val("noticePeriodDays")) === "15"
    && (await val("pgDegree")) === "MBA / PGDM" && (await val("pgYearOfPassing")) === "2021" && (await val("dob")) === "1997-03-14"
    && (await val("gender")) === "Female", readMsg);
  check("experience read as years and months", (await field("totalExperienceMonths").locator("input").nth(0).inputValue()) === "4"
    && (await field("totalExperienceMonths").locator("input").nth(1).inputValue()) === "6");
  check("candidate's email, not the recruiter's from the page header", (await val("email")) === "ananya.k@example.com");
  const formText = JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".field input, .field textarea")].map((e) => e.value)));
  check("nothing from other candidates in the sidebar (no alt email, no Rahul)", (await page.locator('.field[data-key="altEmail"]').count()) === 0 && !/fakename|Globex|Kubernetes/i.test(formText), formText.slice(0, 120));
  check("each call note shown once", (await page.locator(".review .ask li").allTextContents()).every((t, i, all) => all.indexOf(t) === i));
  const skillsText = await val("skills");
  check("key skills only: not 'May also know', not other candidates", skillsText.includes("sql") && skillsText.includes("advanced excel")
    && !/Statistics|Java/.test(skillsText), skillsText);
  check("page values marked as from page, without a badge", (await src("lastName")) === "page" && (await field("lastName").getAttribute("class")).includes("prefilled")
    && (await field("lastName").locator(".badge").textContent()) === "");
  check("page's unreadable degree reported, not guessed (the CV then gave BBA)", (await page.textContent(".page-notes")).includes("B.B.A. / B.M.S.") && (await src("ugDegree")) === "cv");
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("New to Uhire"));
  check("duplicate check runs on the email read from the page", true);
  const readyText = await page.textContent(".ready");
  check("summary card and banner: who this is, and checked by email only", readyText.includes("Ananya Kulkarni") && readyText.includes("Senior Data Analyst · Northwind Analytics")
    && /New to Uhire\. No candidate with ananya\.k@example\.com/.test(readyText) && !/phone/i.test(await page.textContent(".ready .dup")), readyText.slice(0, 160));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, "08a-ready-top.png") });
  const stepsText = await page.locator(".steps .step").allTextContents();
  check("steps: page read and CV done", stepsText[0] === "✓ Page read" && stepsText[1] === "✓ CV", stepsText.join(" | "));
  const counts = await page.locator(".section-count").allTextContents();
  check("each section shows how much is filled", counts.length === 6 && counts.every((t) => /\d+ filled/.test(t)), counts.join(" | "));
  check("flagged fields carry the only badge", (await page.locator(".field .badge:not(:empty)").allTextContents()).every((t) => t === "to check")
    && (await page.locator(".field.flag").count()) >= 1);
  check("Ask on call: CTC split listed; phone note gone because the CV gave the mobile", /fixed/i.test(await page.textContent(".review .ask")) && !/Phone not revealed/.test(await page.textContent(".capture")));
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("text=Download as Markdown")]);
  const mdText = fs.readFileSync(await dl.path(), "utf8");
  check("Markdown export of the candidate", /^ananya-kulkarni-\d{4}-\d{2}-\d{2}\.md$/.test(dl.suggestedFilename()) && mdText.includes("Northwind Analytics")
    && mdText.includes("To confirm on the call"), dl.suggestedFilename());
  await page.locator(".page-notes summary").click();
  await shot("08-resdex-read");
  const cvNotesText = await page.locator(".cv-notes").textContent();
  const askItems = await page.locator(".review .ask li").allTextContents();
  check("the Remarks box stays empty until the recruiter types in it", (await val("remarks")) === "");
  // Keyboard first: Ctrl+Enter saves.
  await page.keyboard.press("Control+Enter");
  await page.waitForSelector(".saved");
  const fromPage = state.captures.at(-1);
  check("Ctrl+Enter saves; the call list goes with the candidate in Remarks", String(fromPage.captured.remarks).startsWith("To confirm on the call:")
    && askItems.every((i) => fromPage.captured.remarks.includes(i)) && askItems.length > 0, String(fromPage.captured.remarks).slice(0, 120));
  const savedText = await page.textContent(".saved");
  check("saved screen: name, CV, call items, today's list with timing", savedText.includes("Saved to Uhire") && savedText.includes("Ananya Kulkarni · CV attached")
    && /\d+ call items? saved in Remarks/.test(savedText) && /Copy call list/.test(savedText), savedText.slice(0, 160));
  await page.waitForSelector(".today li");
  await page.screenshot({ path: path.join(SHOTS, "08c-saved.png") });
  check("today's list and header count", (await page.locator(".today li").count()) === 2 && /Average/.test(await page.textContent(".today"))
    && /2 saved today/.test(await page.textContent("#who")), await page.textContent("#who"));
  check("saved with platform resdex and page sources", fromPage.platform === "resdex" && fromPage.profileUrl.startsWith("https://resdex.naukri.com/v3/preview")
    && fromPage.fieldSources.lastName === "page" && fromPage.fieldSources.currentCTC === "page" && fromPage.captured.totalExperienceMonths === 54
    && fromPage.captured.currentCTC === 3 && fromPage.captured.pgDegree === "MBA / PGDM" && !("category" in fromPage.captured)
    && fromPage.fieldSources.primaryMobile === "cv" && fromPage.resumeFilename === "ananya-kulkarni-generated-from-resdex-profile.pdf"
    && Buffer.from(fromPage.resumePdfBase64, "base64").toString("latin1").includes("(ANANYA KULKARNI) Tj"),
    JSON.stringify(fromPage.fieldSources).slice(0, 90));
  check("CV reader's experience estimate does not replace Naukri's, and is offered", fromPage.fieldSources.totalExperienceMonths === "page"
    && cvNotesText.includes("Use CV value") && cvNotesText.includes("kept \"4y 6m\" from the page, the CV reader said \"1y 6m\""));
  check("CV reader's remarks are offered, not saved", !String(fromPage.captured.remarks ?? "").includes("CFA and FRM")
    && cvNotesText.includes("Suggested remarks from the CV reader"));
  {
    const v = state.views.filter((x) => x.profileKey === fromPage.profileKey);
    const sent = JSON.stringify(state.views).toLowerCase();
    check("opening a Resdex profile is counted once, with the chosen role", v.length === 1 && v[0].jobRoleId === "r1" && fromPage.jobRoleId === "r1" && !Number.isNaN(Date.parse(v[0].openedAt)), JSON.stringify(v));
    check("the email check counts on the same profile and role", state.checks.some((c) => c.profileKey === fromPage.profileKey && c.jobRoleId === "r1"));
    check("a counted view carries a hash, a role and a time, nothing personal", state.views.every((x) => Object.keys(x).sort().join() === "jobRoleId,openedAt,profileKey" && /^[a-f0-9]{64}$/.test(x.profileKey))
      && !["ananya", "kulkarni", "naukri", "@"].some((w) => sent.includes(w)));
  }
  check("stored link keeps no search session and no fragment", fromPage.profileUrl === "https://resdex.naukri.com/v3/preview", fromPage.profileUrl);
  // No click: opening the next profile starts its capture.
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=previous");
  await page.waitForSelector(".page-read:not([hidden]) .btn");
  check("after saving, the next profile opened starts a new capture by itself", (await page.locator(".saved").count()) === 0);
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("f=previous"));
  await page.waitForSelector(".page-read > .ok, .page-read > .error");
  await input("expectedCTC").fill("9");
  await page.click("text=Skip CV for now");
  check("Skip CV for now: no CV step, the CV step counts as done", (await page.locator(".cv-step").count()) === 0
    && (await page.textContent(".cv-skipped")).includes("CV skipped") && (await page.locator(".steps .step").nth(1).textContent()) === "✓ CV");
  await page.click("text=Get the CV after all");
  await useCvText();
  await page.waitForSelector(".cv .error");
  check("no CV text on the page: the fallback says so", (await page.textContent(".cv .error")).includes("has not loaded"));
  await page.click(".page-read .btn");
  await page.waitForFunction(() => /Nothing new|Filled/.test(document.querySelector(".page-read > .ok")?.textContent || ""));
  const notes2 = await page.textContent(".page-notes");
  check("between jobs: past employer and ₹ 0 left empty and explained", (await val("currentCompany")) === "" && (await val("currentCTC")) === ""
    && /past job/.test(notes2) && /₹ 0/.test(notes2) && (await val("firstName")) === "Meera" && (await val("ugDegree")) === "BA", notes2.slice(0, 120));
  check("typed values are never overwritten by a page read", (await val("expectedCTC")) === "9" && (await src("expectedCTC")) === "typed");

  // Quick screen needs a CV and never runs by itself.
  await page.waitForSelector(".screen:not([hidden])");
  check("Quick screen waits for the CV and says so", await page.locator(".screen-btn").isDisabled() && (await page.textContent(".screen-hint")).includes("Attach the CV"));
  // The CV is the primary source: it replaces page values (listed, with a way back), never typed ones.
  state.storageDown = false; // Up for this CV, so Quick screen can reuse the upload.
  await page.setInputFiles('input[type="file"]', pdf);
  await page.waitForSelector(".cv > .ok");
  const replacedText = await page.textContent(".conflict-box");
  check("CV replaces page values and lists them", (await val("firstName")) === "Rahul" && (await src("firstName")) === "cv" && (await field("firstName").textContent()).includes("to check")
    && /First name/.test(replacedText) && /Meera/.test(replacedText), replacedText.slice(0, 120));
  check("CV never replaces a typed value", (await val("expectedCTC")) === "9");
  check("a CV with a different name or DOB is flagged as possibly the wrong person", (await page.textContent(".cv-notes .notice.bad")).includes("right candidate's CV"));
  await page.locator(".conflict-box li", { hasText: "First name" }).locator(".btn.link", { hasText: "Use page value" }).click();
  check("page value can be put back, and the field is no longer flagged", (await val("firstName")) === "Meera" && (await src("firstName")) === "page"
    && !(await field("firstName").getAttribute("class")).includes("flag"));
  await shot("09-cv-primary");
  await page.waitForTimeout(500);
  check("attaching a CV never screens by itself", state.screens.length === 0 && (await page.locator(".screen-btn").isEnabled()));

  // The chosen role is Credit Risk Analyst (PO-7F3K2M).
  const remarksBefore = await val("remarks");
  const uploads = state.fileCount;
  await page.click(".screen-btn");
  await page.waitForSelector(".verdict");
  const screened = state.screens.at(-1);
  const verdictText = await page.textContent(".verdict");
  check("the result shows the score, its band, the summary, strengths, gaps and the fixed line", (await page.textContent(".score-num")) === "82 / 100"
    && (await page.textContent(".score-label")) === "Strong match" && ["Four years of credit risk", "SAS and SQL scorecards", "No Basel exposure", "Green signals are not scored", "never blocks Save"].every((t) => verdictText.includes(t)), verdictText.slice(0, 160));
  await page.click(".call-qs > summary");
  check("call questions open with their ideal answers", await page.locator(".call-qs li div").isVisible() && (await page.locator(".call-qs li").innerText()).includes("Walk me through a scorecard"));
  check("Quick screen sends the role, the id of the CV already uploaded, and whitelisted fields only", Object.keys(screened).sort().join() === "jobRoleId,profile,profileKey,resumeFileId,resumeFilename,resumePdfBase64"
    && screened.jobRoleId === "r1" && screened.resumePdfBase64.startsWith("JVBER") && Object.keys(screened.profile).every((k) => SCREEN_PROFILE_KEYS.includes(k))
    && state.fileCount === uploads && !("lastName" in screened.profile) && screened.profile.firstName === "Meera" && screened.profile.expectedCTC === 9, JSON.stringify(screened.profile).slice(0, 200));
  check("the Quick screen names the profile that was counted as opened", state.views.some((v) => v.profileKey === screened.profileKey), screened.profileKey);
  check("screening leaves the form alone", (await val("remarks")) === remarksBefore && (await val("expectedCTC")) === "9");
  const draftVerdicts = await sw.evaluate(() => chrome.storage.local.get("drafts"));
  check("the result is kept in this page's draft under the role", Object.entries(draftVerdicts.drafts || {}).some(([k, d]) => k.includes("f=previous") && d.verdicts?.r1?.verdict.matchScore === 82));
  check("no Screen again while nothing has changed", (await page.locator(".screen-again").count()) === 0);
  const LINE = "Quick screen for PO-7F3K2M: 82/100, Strong match";
  await page.click(".add-verdict");
  check("Add to remarks adds one line, marked typed", (await val("remarks")).endsWith(LINE) && (await src("remarks")) === "typed");
  await page.click(".add-verdict");
  check("the same result is not added twice", (await val("remarks")).split(LINE).length === 2 && /already in Remarks/.test(await page.textContent(".verdict")));
  await shot("08d-verdict");
  check("a new result has no Screened earlier label", (await page.locator(".earlier").count()) === 0);

  // A result belongs to one role: another role hides it, and coming back shows it again.
  await pickRole("Data Engineer");
  await page.waitForFunction(() => !document.querySelector(".verdict") && !!document.querySelector(".screen-btn"));
  check("changing the role clears the result from view", (await page.textContent(".screen-head")).includes("PO-2A9QX1"));
  state.screenGone = true;
  await page.click(".screen-btn");
  await page.waitForSelector(".screen .notice.bad");
  check("a server without the screening endpoint says so and keeps the role", (await page.textContent(".screen .notice.bad")).includes("not available on Uhire yet") && (await roleSelect.inputValue()) === "r2");
  state.screenGone = false;
  state.screenFails = true;
  await page.click(".screen-btn");
  await page.waitForFunction(() => /Screening could not finish/.test(document.querySelector(".screen .notice.bad")?.textContent || ""));
  check("a failure after a 200 status shows the server's message with Try again", (await page.locator(".screen .notice.bad .btn.link").textContent()) === "Try again");
  state.screenFails = false;
  state.reused = true;
  await page.click(".screen .notice.bad .btn.link");
  await page.waitForSelector(".verdict");
  check("Try again screens for the new role", state.screens.at(-1).jobRoleId === "r2");
  check("a saved result says it was screened earlier", /^Screened earlier, \d+ Jan, \d+:\d\d [AP]M$/.test(await page.textContent(".earlier")), await page.textContent(".earlier"));
  state.reused = false;
  await pickRole("Credit Risk Analyst");
  await page.waitForSelector(".verdict");
  check("back on the first role, its own result shows again", (await page.textContent(".screen-head")).includes("PO-7F3K2M") && state.screens.at(-1).jobRoleId === "r2");
  await input("expectedCTC").fill("10");
  await page.waitForTimeout(300);
  check("a form change does not offer a new screening", (await page.locator(".screen-again").count()) === 0);
  state.storageDown = true;
  state.byFileId = [];
  await page.setInputFiles('input[type="file"]', pdf2);
  await page.waitForSelector(".screen-again:not([disabled])");
  check("Screen again is offered once another CV is attached", (await page.textContent(".verdict")).includes("The CV changed since this result."));
  // A screening still running when the recruiter moves on is dropped, not shown on the next page.
  state.screenDelay = 2500;
  const screensBefore = state.screens.length;
  await page.click(".screen-again");
  await page.waitForSelector(".screen-loading");
  check("screening shows a loading state", (await page.textContent(".screen-loading")).includes("Screening the CV…"));

  // Resdex lazy loads the CV frame: the panel looks again for a few seconds.
  // The form holds typed work, so the panel asks; the read button itself captures the new page
  // (it used to stop at "Go back to the page this form is for").
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=employed&cv=late");
  await page.waitForFunction(() => { const b = document.querySelector(".capture > .notice.warn"); return b && !b.hidden; });
  check("with typed work, moving page asks and the button says Capture this page", (await page.textContent(".page-read .btn")) === "Capture this page");
  await page.click(".page-read .btn");
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("cv=late"));
  check("the read button captures the page the tab is on, no dead end", !(await page.textContent(".page-read")).includes("Go back"));
  check("changing page clears the verdict from view", (await page.locator(".verdict, .screen-loading").count()) === 0 && state.screens.length === screensBefore + 1);
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Ananya");
  await page.waitForSelector(".page-read > .ok");
  await page.waitForTimeout(800);
  await useCvText();
  await page.waitForSelector(".cv .error");
  check("CV text not loaded yet: the fallback says to scroll to it", (await page.locator(".cv-name").count()) === 0 && (await page.textContent(".cv .error")).includes("Scroll down"));
  await rdx.waitForFunction(() => !!document.getElementById("cv-iframe")?.srcdoc, null, { timeout: 25000 });
  await useCvText();
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("generated-from-resdex-profile.pdf"), null, { timeout: 12000 }).catch(() => {});
  check("lazy loaded CV text used once it appears", (await page.locator(".cv-name").count()) === 1);
  await page.waitForSelector(".cv > .ok");
  await page.waitForTimeout(1500);
  const lateDrafts = await sw.evaluate(() => chrome.storage.local.get("drafts"));
  check("a verdict that arrives after the page changed is dropped", (await page.locator(".verdict").count()) === 0
    && !Object.entries(lateDrafts.drafts || {}).some(([k, d]) => k.includes("cv=late") && d.verdicts));
  state.screenDelay = 0;
  // 429: the server's message and a countdown; the button waits.
  state.screen429 = true;
  await page.click(".screen-btn");
  await page.waitForSelector(".screen .countdown");
  check("429 shows the server's message and a countdown, and the button waits", (await page.textContent(".screen .notice")).includes("You have used this hour's screenings.")
    && /Try again in 0:0[0-3]/.test(await page.textContent(".countdown")) && await page.locator(".screen-btn").isDisabled());
  state.screen429 = false;
  await page.waitForSelector(".screen-btn:not([disabled])", { timeout: 6000 });
  check("after the countdown the button is back", (await page.locator(".screen .countdown").count()) === 0);

  // Single page app: the address changes before the next candidate's content arrives.
  const mainOf = (f) => /<main[\s\S]*<\/main>/.exec(fs.readFileSync(path.join(FIX, `${f}.html`), "utf8"))[0];
  await rdx.evaluate(() => history.pushState({}, "", "/v3/preview?tabKey=profile&f=spa"));
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("f=spa"));
  check("with only page and CV values, the form follows the tab by itself", await page.locator(".capture > .notice.warn").isHidden());
  const keptDrafts = await sw.evaluate(() => chrome.storage.local.get("drafts"));
  check("the previous candidate's form is kept as a draft for its page", Object.entries(keptDrafts.drafts || {}).some(([k, d]) => k.includes("cv=late") && d.values.firstName === "Ananya"));
  await page.waitForFunction(() => document.querySelector(".page-read > .error")?.textContent.includes("previous candidate"), null, { timeout: 15000 }).catch(() => {});
  check("a page still showing the previous candidate is not read into the new form", (await page.textContent(".page-read")).includes("previous candidate")
    && (await val("firstName")) === "", await page.textContent(".page-read"));
  await rdx.evaluate((html) => { document.querySelector("main").outerHTML = html; }, mainOf("previous"));
  await page.click(".page-read .btn");
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Meera", null, { timeout: 8000 }).catch(() => {});
  check("once the new candidate has loaded, Read again reads them", (await val("firstName")) === "Meera");

  // The page now shows someone else than the form: nothing is merged.
  await rdx.evaluate((html) => { document.querySelector("main").outerHTML = html; }, mainOf("employed"));
  await page.click(".page-read .btn");
  await page.waitForSelector(".page-read .error[role=alert]");
  check("a different candidate on the same page is never merged into this form", (await page.textContent(".page-read")).includes("different candidate (Ananya Kulkarni)")
    && (await val("firstName")) === "Meera" && (await val("lastName")) === "Iyer");
  await page.click("text=Start a new capture for this candidate");
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Ananya", null, { timeout: 8000 }).catch(() => {});
  check("starting over captures the candidate now on screen", (await val("firstName")) === "Ananya" && (await val("expectedCTC")) === "6");

  await rdx.goto("https://resdex.naukri.com/v3/search?f=none");
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("search"));
  await page.waitForTimeout(500);
  check("reading on open stays quiet on a page that is not a profile", (await page.locator(".page-read > .error").count()) === 0);
  await page.click(".page-read .btn");
  await page.waitForSelector(".page-read > .error");
  check("a Resdex page that is not a profile says so, with what was seen", (await page.textContent(".page-read > .error")).includes("not look like a Resdex candidate profile")
    && (await page.locator(".page-read details.diag li").count()) > 0, await page.textContent(".page-read > .error"));
  // Word CVs are sent as PDF.
  if (await page.locator(".cv-actions >> text=Remove").count()) await page.click(".cv-actions >> text=Remove");
  for (const n of ["rohan.docx", "rohan.doc"]) {
    const before = state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length;
    await page.setInputFiles('input[type="file"]', path.join(WORD_DIR, n));
    await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("rohan.pdf"), null, { timeout: 8000 }).catch(() => {});
    check(`${n} converted to PDF, scanned and labelled`, (await page.locator(".cv-name").count()) === 1 && (await page.textContent(".cv-name")).includes("rohan.pdf")
      && state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length === before + 1
      && state.lastPdfText.includes("(ROHAN MEHTA | rohan.m@example.com | +91 98765 43210) Tj") && state.lastPdfText.includes("Converted from the candidate's Word CV \\(" + n + "\\)")
      && (await page.textContent(".cv")).includes("Converted from the Word CV"), await page.textContent(".cv"));
    await page.click(".cv-actions >> text=Remove");
  }

  // The recruiter's own download from Resdex replaces the generated CV, by itself.
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=previous&n=dl");
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Meera", null, { timeout: 12000 });
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=employed&links=1");
  await page.waitForSelector(".cv-step");
  await useCvText();
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("generated-from-resdex-profile.pdf"), null, { timeout: 12000 });
  await page.waitForSelector(".cv > .ok");
  let parses = state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length;
  await rdx.click("#dl-pdf");
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("Ananya_Kulkarni_Resume.pdf"), null, { timeout: 10000 }).catch(() => {});
  await page.waitForSelector(".cv > .ok");
  check("a CV downloaded from Resdex is attached by itself in place of the generated one", (await page.textContent(".cv-name")).includes("Ananya_Kulkarni_Resume.pdf")
    && state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length === parses + 1 && state.lastPdfText.includes("ORIGINAL CV"), await page.textContent(".cv"));
  // A second download does not replace a real CV by itself: it is offered.
  parses = state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length;
  await rdx.click("#dl-docx");
  await page.waitForSelector(".download-offer", { timeout: 10000 }).catch(() => {});
  check("a later download is offered, not swapped in", (await page.locator(".download-offer").count()) === 1 && (await page.textContent(".cv-name")).includes("Ananya_Kulkarni_Resume.pdf")
    && (await page.textContent(".download-offer")).includes("rohan.docx"));
  await page.click(".download-offer >> text=Use this instead");
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("rohan.pdf"), null, { timeout: 10000 }).catch(() => {});
  check("a downloaded Word CV is converted to PDF when used", (await page.textContent(".cv-name")).includes("rohan.pdf")
    && state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length === parses + 1);

  check("with storage down, CVs are still read and saved in the request", state.byFileId.length === 0 && state.calls.filter((c) => c === "POST /api/v1/ext/cv-upload-url").length > 1);
  // 9a. Updated from a version without the notice, on a server without the tracking endpoint.
  {
    await sw.evaluate(() => chrome.storage.local.remove("activityAgreed"));
    state.noViews = true;
    await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=employed");
    await rdx.bringToFront();
    const calls = () => state.calls.filter((c) => c === "POST /api/v1/ext/profile-views").length;
    const before = calls();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.field[data-key="firstName"] input')?.value === "Ananya");
    await page.waitForTimeout(300);
    const queued = () => sw.evaluate(async () => ((await chrome.storage.local.get("profileViews")).profileViews || []).length);
    check("after the update the notice shows, and nothing is counted until it is agreed", await page.locator(".activity-notice").isVisible() && calls() === before && (await queued()) === 0);
    await shot("12-activity-notice");
    await page.click(".activity-notice .btn");
    await page.waitForTimeout(300);
    check("after I agree the profile on screen counts; a server without the endpoint shows no error and the view waits",
      (await page.locator(".activity-notice").count()) === 0 && calls() === before + 1 && (await queued()) === 1 && !/Endpoint/.test(await page.textContent("body")));
    state.noViews = false;
    const had = state.views.length;
    await page.reload();
    await page.waitForSelector(".form");
    await page.waitForTimeout(500);
    check("the waiting view is sent once the server has the endpoint, and the notice stays gone", state.views.length > had && (await queued()) === 0 && (await page.locator(".activity-notice").count()) === 0);
  }
  await rdx.close();
  await page.bringToFront();
  // 9b. A server without the job role endpoints (a chosen role is stored): capture as before.
  state.noV2 = true;
  await page.reload();
  await page.waitForSelector(".form");
  await page.waitForFunction(() => document.querySelector(".rolebar")?.hidden === true, null, { timeout: 5000 }).catch(() => {});
  check("server without job roles: no role bar, no Quick screen, no raw error, capture still there", await page.evaluate(() => document.querySelector(".rolebar")?.hidden === true && document.querySelector(".screen")?.hidden === true && document.querySelector("#tabs")?.hidden === true && !/Endpoint/.test(document.body.innerText)) && (await save.count()) === 1);
  state.noV2 = false;

  // 10. Revoked pairing
  state.tokenValid = false;
  await page.reload();
  await page.waitForSelector(".code-input");
  const stored = await sw.evaluate(() => chrome.storage.local.get(null));
  check("401 clears the token and returns to pairing", !stored.auth && !stored.activityAgreed && !stored.profileViews && (await page.textContent(".pair .notice")).includes("revoked"));
  check("unsaved draft kept through unpairing", Object.values(stored.drafts || {}).some((d) => d.values.lastName === "Unsaved"));
  await shot("07-revoked");

  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
