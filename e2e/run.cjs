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

const state = { tokenValid: true, captures: [], calls: [] };
const env = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ statusCode: status, success: status < 300, timestamp: new Date().toISOString(), ...body }));
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    state.calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname.startsWith("/profile")) { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<h1>Profile page</h1>"); }
    if (url.pathname === "/api/v1/ext/pair") {
      if (body.code !== "AB12CD") return env(res, 400, { message: "Invalid or expired pairing code. Generate a new one from the portal." });
      state.pairBody = body;
      return env(res, 200, { message: "Extension paired successfully", data: { token: "a".repeat(64), user: { fullName: "Priya Verma", email: "priya@uhire.in" } } });
    }
    if (req.headers.authorization !== `Bearer ${"a".repeat(64)}` || !state.tokenValid)
      return env(res, 401, { message: "Pairing revoked or invalid. Pair the extension again from the portal.", data: { unpaired: true } });
    if (url.pathname === "/api/v1/ext/me") return env(res, 200, { data: { fullName: "Priya Verma", email: "priya@uhire.in" } });
    if (url.pathname === "/api/v1/ext/candidate-exists") {
      const exists = url.searchParams.get("email") === "exists@uhire.in";
      return env(res, 200, { data: exists ? { exists: true, path: "/candidate/view/111" } : { exists: false } });
    }
    if (url.pathname === "/api/v1/ext/parse-cv") {
      if (!Buffer.from(body.resumePdfBase64, "base64").toString("latin1").startsWith("%PDF-")) return env(res, 400, { message: "File is not a PDF" });
      return env(res, 200, { data: { parsedTextChars: 5321, parsed: PARSED } });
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
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const extId = new URL(sw.url()).host;
  const panelUrl = `chrome-extension://${extId}/src/sidepanel/index.html`;
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + ".png"), fullPage: true });
  const field = (k) => page.locator(`.field[data-key="${k}"]`);
  const input = (k) => field(k).locator("input,select,textarea").first();
  const save = page.locator(".footer .btn.primary");

  // 1. Pairing
  await page.goto(panelUrl);
  await page.waitForSelector(".code-input");
  check("unpaired browser shows pairing screen", true);
  await shot("01-pair");
  await page.fill(".code-input", "zz99zz");
  await page.click(".pair .btn.primary");
  await page.waitForFunction(() => document.querySelector(".pair .error")?.textContent);
  check("bad code shows the server message", (await page.textContent(".pair .error")).includes("Invalid or expired"));
  await page.fill(".code-input", "ab 12cd");
  await page.click(".pair .btn.primary");
  await page.waitForSelector(".form");
  check("pairing sends cleaned code + deviceInfo", state.pairBody.code === "AB12CD" && !!state.pairBody.deviceInfo, JSON.stringify(state.pairBody));
  check("header shows paired recruiter", (await page.textContent("#who")).includes("Paired as Priya Verma"));

  // 2. Empty save
  await save.click();
  const errCount = await page.locator(".field.has-error").count();
  check("empty save flags the 5 required fields, no request sent", errCount === 5 && state.captures.length === 0, `flagged ${errCount}`);
  await shot("02-empty-errors");

  // 3. Wrong file, then CV parse
  const notPdf = path.join(os.tmpdir(), "cv.docx"); fs.writeFileSync(notPdf, Buffer.alloc(2000, "PK"));
  await page.setInputFiles('input[type="file"]', notPdf);
  await page.waitForSelector(".cv .error");
  check("non PDF rejected before upload", (await page.textContent(".cv .error")).includes("not a PDF") && !state.calls.includes("POST /api/v1/ext/parse-cv"));
  const pdf = path.join(os.tmpdir(), "Rahul_Sharma.pdf"); fs.writeFileSync(pdf, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(40000, "a")]));
  await page.setInputFiles('input[type="file"]', pdf);
  await page.click(".cv-actions .btn.primary");
  await page.waitForSelector(".cv > .ok");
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
  check("resumeParsedData sent only because CV was parsed in this session", sent.resumeParsedData === undefined);
  const [portal] = await Promise.all([ctx.waitForEvent("page"), page.click(".saved .btn.primary")]);
  check("Open in Uhire goes to the portal path", portal.url().startsWith("https://portal.uhire.in/") && decodeURIComponent(portal.url()).includes("/candidate/view/333"), portal.url());
  await portal.close();
  await page.bringToFront();
  await page.click(".saved .btn.secondary");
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

  // 9. Revoked pairing
  state.tokenValid = false;
  await page.reload();
  await page.waitForSelector(".code-input");
  const stored = await sw.evaluate(() => chrome.storage.local.get(null));
  check("401 clears the token and returns to pairing", !stored.auth && (await page.textContent(".pair .notice")).includes("revoked"));
  check("unsaved draft kept through unpairing", Object.values(stored.drafts || {}).some((d) => d.values.lastName === "Unsaved"));
  await shot("07-revoked");

  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
