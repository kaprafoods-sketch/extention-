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
      const pdfText = Buffer.from(body.resumePdfBase64, "base64").toString("latin1");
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
  const notPdf = path.join(os.tmpdir(), "cv.txt"); fs.writeFileSync(notPdf, Buffer.alloc(2000, "x"));
  await page.setInputFiles('input[type="file"]', notPdf);
  await page.waitForSelector(".cv .error");
  check("non PDF rejected before upload", (await page.textContent(".cv .error")).includes("not a PDF") && !state.calls.includes("POST /api/v1/ext/parse-cv"));
  const pdf = path.join(os.tmpdir(), "Rahul_Sharma.pdf"); fs.writeFileSync(pdf, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(40000, "a")]));
  const word = path.join(os.tmpdir(), "Rahul_Sharma.docx"); fs.writeFileSync(word, Buffer.alloc(3000, "w"));
  await page.setInputFiles('input[type="file"]', word);
  await page.waitForSelector(".cv .error");
  check("Word CV gets a clear PDF-only message, nothing sent", (await page.textContent(".cv .error")).includes("Save As > PDF") && !state.calls.includes("POST /api/v1/ext/parse-cv"));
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

  // 9. Reading a Resdex profile (sanitised copies of real pages, served at the real host)
  const FIX = path.resolve("tests/fixtures/resdex");
  // The original CV file, as Resdex's Download CV would fetch it. Big enough to pass the size check.
  const ORIGINAL_PDF = Buffer.from(`%PDF-1.4\n% ANANYA KULKARNI ORIGINAL CV\n${"% filler line for the test file\n".repeat(30)}%%EOF\n`, "latin1");
  const ORIGINAL_DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(900, 1)]);
  // dl=…: wires Resdex's Download CV button the way a site might hand over the file.
  const DL_SCRIPTS = {
    blob: `fetch("/cvfile/a.pdf").then((r) => r.blob()).then((b) => { const u = URL.createObjectURL(b); const a = document.createElement("a"); a.href = u; a.download = "Ananya_Kulkarni_Resume.pdf"; a.click(); URL.revokeObjectURL(u); });`,
    open: `window.open("/cvfile/a.pdf?token=1");`,
    word: `fetch("/cvfile/a.docx").then((r) => r.blob()).then((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "Ananya.docx"; a.click(); });`,
    html: `fetch("/cvfile/quota").then((r) => r.blob()).then((b) => { const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "cv.pdf"; a.click(); });`,
  };
  await ctx.route("https://resdex.naukri.com/**", (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.pathname === "/cvfile/a.pdf") return route.fulfill({ status: 200, contentType: "application/pdf", headers: { "content-disposition": 'attachment; filename="Ananya_Kulkarni_Resume.pdf"' }, body: ORIGINAL_PDF });
    if (reqUrl.pathname === "/cvfile/a.docx") return route.fulfill({ status: 200, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", body: ORIGINAL_DOCX });
    if (reqUrl.pathname === "/cvfile/quota") return route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Your CV download limit is over.</body></html>" });
    const f = reqUrl.searchParams.get("f");
    const file = path.join(FIX, `${f}.html`);
    let body = /^[a-z]+$/.test(f || "") && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "<html><body><h1>Search resumes</h1></body></html>";
    // cv=late: Resdex lazy loads the CV frame; fill its srcdoc only after a few seconds.
    if (new URL(route.request().url()).searchParams.get("cv") === "late") {
      body = body.replace(/(<iframe id="cv-iframe"[^>]*?) srcdoc="([^"]*)"/, (_m, open, doc) =>
        `${open}></iframe><script>setTimeout(() => { document.getElementById("cv-iframe").srcdoc = ${JSON.stringify(doc.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))}; }, 3000)</script><iframe hidden`);
    }
    const dl = DL_SCRIPTS[reqUrl.searchParams.get("dl")];
    if (dl) body = body.replace("</body>", `<script>document.querySelector(".LS1P2").addEventListener("click", () => { ${dl} });</script></body>`);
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
  // The attached CV (text in iframe#cv-iframe) is turned into a PDF and read straight away.
  await page.waitForFunction(() => /from the CV|Nothing new to fill from this CV/.test(document.querySelector(".cv > .ok")?.textContent || ""));
  check("attached CV read from the Resdex frame and scanned with no click", (await page.textContent(".cv-name")).includes("ananya-kulkarni-generated-from-resdex-profile.pdf")
    && state.calls.includes("POST /api/v1/ext/parse-cv"), await page.textContent(".cv"));
  check("CV fills what the page lacks (mobile, UG degree)", (await val("primaryMobile")) === "9812345678" && (await field("primaryMobile").textContent()).includes("from CV")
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
  check("each call note shown once", (await page.locator(".page-notes > .notice").allTextContents()).every((t, i, all) => all.indexOf(t) === i));
  const skillsText = await val("skills");
  check("key skills only: not 'May also know', not other candidates", skillsText.includes("sql") && skillsText.includes("advanced excel")
    && !/Statistics|Java/.test(skillsText), skillsText);
  check("page values marked as from page", (await field("lastName").textContent()).includes("from page") && (await field("lastName").getAttribute("class")).includes("prefilled"));
  check("page's unreadable degree reported, not guessed (the CV then gave BBA)", (await page.textContent(".page-notes")).includes("B.B.A. / B.M.S.") && (await field("ugDegree").textContent()).includes("from CV"));
  await page.waitForFunction(() => document.querySelector('.field[data-key="email"] .slot')?.textContent.includes("New to Uhire"));
  check("duplicate check runs on the email read from the page", true);
  check("call notes: CTC split shown; phone note gone because the CV gave the mobile", /fixed/i.test(await page.textContent(".page-notes")) && !/Phone not revealed/.test(await page.textContent(".page-notes")));
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("text=Download as Markdown")]);
  const mdText = fs.readFileSync(await dl.path(), "utf8");
  check("Markdown export of the candidate", /^ananya-kulkarni-\d{4}-\d{2}-\d{2}\.md$/.test(dl.suggestedFilename()) && mdText.includes("Northwind Analytics")
    && mdText.includes("To confirm on the call"), dl.suggestedFilename());
  await page.locator(".page-notes summary").click();
  await shot("08-resdex-read");
  const cvNotesText = await page.locator(".cv-notes").textContent();
  await save.click();
  await page.waitForSelector(".saved");
  const fromPage = state.captures.at(-1);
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
  check("stored link keeps no search session and no fragment", fromPage.profileUrl === "https://resdex.naukri.com/v3/preview", fromPage.profileUrl);
  await page.click(".saved .btn.secondary");
  await page.waitForSelector(".page-read:not([hidden]) .btn");

  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=previous");
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("f=previous"));
  await page.waitForSelector(".page-read > .ok, .page-read > .error");
  await input("expectedCTC").fill("9");
  await page.click("text=Get attached CV");
  await page.waitForSelector(".page-read > .error");
  check("no CV on the page: Get attached CV says so", (await page.textContent(".page-read > .error")).includes("has not loaded"));
  await page.click(".page-read .btn");
  await page.waitForFunction(() => /Nothing new|Filled/.test(document.querySelector(".page-read > .ok")?.textContent || ""));
  const notes2 = await page.textContent(".page-notes");
  check("between jobs: past employer and ₹ 0 left empty and explained", (await val("currentCompany")) === "" && (await val("currentCTC")) === ""
    && /past job/.test(notes2) && /₹ 0/.test(notes2) && (await val("firstName")) === "Meera" && (await val("ugDegree")) === "BA", notes2.slice(0, 120));
  check("typed values are never overwritten by a page read", (await val("expectedCTC")) === "9" && (await field("expectedCTC").textContent()).includes("from page") === false);
  // The CV is the primary source: it replaces page values (listed, with a way back), never typed ones.
  await page.setInputFiles('input[type="file"]', pdf);
  await page.waitForSelector(".cv > .ok");
  const replacedText = await page.textContent(".conflict-box");
  check("CV replaces page values and lists them", (await val("firstName")) === "Rahul" && (await field("firstName").textContent()).includes("from CV")
    && /First name/.test(replacedText) && /Meera/.test(replacedText), replacedText.slice(0, 120));
  check("CV never replaces a typed value", (await val("expectedCTC")) === "9");
  check("a CV with a different name or DOB is flagged as possibly the wrong person", (await page.textContent(".cv-notes .notice.bad")).includes("right candidate's CV"));
  await page.locator(".conflict-box li", { hasText: "First name" }).locator(".btn.link").click();
  check("page value can be put back", (await val("firstName")) === "Meera" && (await field("firstName").textContent()).includes("from page"));
  await shot("09-cv-primary");

  // Resdex lazy loads the CV frame: the panel looks again for a few seconds.
  // The form holds typed work, so the panel asks; the read button itself captures the new page
  // (it used to stop at "Go back to the page this form is for").
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=employed&cv=late");
  await page.waitForFunction(() => { const b = document.querySelector(".capture > .notice.warn"); return b && !b.hidden; });
  check("with typed work, moving page asks and the button says Capture this page", (await page.textContent(".page-read .btn")) === "Capture this page");
  await page.click(".page-read .btn");
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("cv=late"));
  check("the read button captures the page the tab is on, no dead end", !(await page.textContent(".page-read")).includes("Go back"));
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Ananya");
  check("CV not loaded yet at first read", (await page.locator(".cv-name").count()) === 0);
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("generated-from-resdex-profile.pdf"), null, { timeout: 12000 }).catch(() => {});
  check("lazy loaded CV picked up once it appears", (await page.locator(".cv-name").count()) === 1);
  await page.waitForSelector(".cv > .ok");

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

  // Original CV: Resdex's own Download CV is clicked and the file caught before Chrome saves it.
  const downloads = [];
  rdx.on("download", (d) => downloads.push(d.suggestedFilename()));
  // Each step opens a different candidate than the last, as on Resdex (the same person at a new
  // address reads as "the profile has not swapped yet").
  const parseCount = () => state.calls.filter((c) => c === "POST /api/v1/ext/parse-cv").length;
  const openProfile = async (dl, f) => {
    const before = parseCount();
    await rdx.goto(`https://resdex.naukri.com/v3/preview?tabKey=profile&f=${f}&dl=${dl}`);
    await page.waitForFunction((d) => document.querySelector(".page-url")?.title.includes(`dl=${d}`), dl, { timeout: 10000 });
    // On Meera's page the test's original file is Ananya's, so the CV may replace the name (with a warning).
    await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") !== "", null, { timeout: 12000 });
    await page.waitForFunction(() => !document.querySelector(".page-read")?.textContent.includes("Getting original CV"), null, { timeout: 20000 });
    return before;
  };
  const cvName = async () => (await page.locator(".cv-name").count()) ? await page.textContent(".cv-name") : "";
  await rdx.goto("https://resdex.naukri.com/v3/preview?tabKey=profile&f=previous&n=orig");
  await page.waitForFunction(() => (document.querySelector('.field[data-key="firstName"] input')?.value || "") === "Meera", null, { timeout: 12000 });

  let before = await openProfile("blob", "employed");
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("Ananya_Kulkarni_Resume.pdf"), null, { timeout: 8000 }).catch(() => {});
  await page.waitForSelector(".cv > .ok");
  check("original CV fetched on its own when the profile opens, and scanned once", (await cvName()).includes("Ananya_Kulkarni_Resume.pdf")
    && parseCount() === before + 1 && (await page.textContent(".page-read")).includes("Original CV from Resdex attached"), `${parseCount()} vs ${before} ${await cvName()}`);
  check("nothing saved to the Downloads folder", downloads.length === 0, downloads.join(","));
  check("page hooks put back after the click", await rdx.evaluate(() => !("__uhireGrabbing" in window) && !String(window.fetch).includes("seen.push")));
  check("Get original CV hidden once the original is attached", (await page.locator("text=Get original CV").count()) === 0);
  await page.click(".page-read .btn");
  await page.waitForTimeout(1500);
  check("the original CV is fetched once per page, not on every read", parseCount() === before + 1, `${parseCount()} vs ${before}`);

  await openProfile("open", "previous");
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("Ananya_Kulkarni_Resume.pdf"), null, { timeout: 8000 }).catch(() => {});
  check("original CV caught when Resdex opens a download address", (await cvName()).includes("Ananya_Kulkarni_Resume.pdf") && downloads.length === 0);
  check("a CV file for someone else than the page shows is flagged", (await page.textContent(".cv-notes")).includes("Check this is the right candidate's CV"));

  await openProfile("word", "employed");
  await page.waitForFunction(() => document.querySelector(".cv-name")?.textContent.includes("generated-from-resdex-profile.pdf"), null, { timeout: 12000 }).catch(() => {});
  check("a Word original falls back to the generated CV, and says why", (await cvName()).includes("generated-from-resdex-profile.pdf")
    && (await page.textContent(".page-read details.diag")).includes("Word file (Ananya.docx)"));

  await openProfile("html", "previous");
  check("when no CV file arrives on its own, the reason is kept quietly", (await page.locator(".page-read > .error").count()) === 0
    && (await page.textContent(".page-read details.diag")).includes("did not hand over a CV file"));
  await page.click("text=Get original CV");
  await page.waitForFunction(() => !document.querySelector(".page-read")?.textContent.includes("Getting original CV"), null, { timeout: 25000 });
  await page.locator(".page-read details.diag summary").click();
  check("on a click, the panel says so and shows what it saw", (await page.textContent(".page-read > .error")).includes("did not hand over a CV file")
    && (await page.textContent(".page-read details.diag")).includes("fetch /cvfile/quota"), await page.textContent(".page-read"));

  await rdx.goto("https://resdex.naukri.com/v3/search?f=none");
  await page.waitForFunction(() => document.querySelector(".page-url")?.title.includes("search"));
  await page.waitForTimeout(500);
  check("reading on open stays quiet on a page that is not a profile", (await page.locator(".page-read > .error").count()) === 0);
  await page.click(".page-read .btn");
  await page.waitForSelector(".page-read > .error");
  check("a Resdex page that is not a profile says so, with what was seen", (await page.textContent(".page-read > .error")).includes("not look like a Resdex candidate profile")
    && (await page.locator(".page-read details.diag li").count()) > 0, await page.textContent(".page-read > .error"));
  await rdx.close();
  await page.bringToFront();

  // 10. Revoked pairing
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
