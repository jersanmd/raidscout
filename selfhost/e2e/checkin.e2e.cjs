// End-to-end check of a fresh instance: officer sets up a clan with DKP (new members start solo,
// ×0.5; the officer sets two of them to ×1), records a kill with attendance, a player claims a
// character that stays solo (×0.5), and the player
// checks in with the officer's code and a screenshot. Points and DKP come out at half. Then the
// same for a siege that runs every 2 weeks, and the officer takes the player off it again. The
// player fills in their character, the officer builds a constant party with a leader and ranks the
// clan by strength. Last, a second officer joins with the leader's invite code.
//
//   BASE_URL=http://127.0.0.1:5173 node selfhost/e2e/checkin.e2e.cjs
//
// Needs Playwright (require('playwright')). It signs up officer+<run>@clan.test,
// player+<run>@clan.test and officer2+<run>@clan.test, so it can be re-run. A clan can be
// created only while the site has none, so run it with check.cmd: that allows the test one clan
// of its own and hides it afterwards.
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://127.0.0.1:5173";
const RUN = process.env.E2E_RUN || Date.now().toString(36);
const PASS = "Test12345!";
const officerEmail = `officer+${RUN}@clan.test`;
const playerEmail = `player+${RUN}@clan.test`;
const officer2Email = `officer2+${RUN}@clan.test`;
const SERVER = `E2E Clan ${RUN}`;

function step(msg) { console.log(`• ${msg}`); }

// a 1×1 PNG, enough for a screenshot upload
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// a member's row on the Members page
function memberRow(page, name) {
  return page.getByRole("link", { name, exact: true })
    .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' group ')][1]");
}

async function setMultiplier(page, name, value) {
  await page.goto(BASE + "/members", { waitUntil: "networkidle" });
  const row = memberRow(page, name);
  await row.getByLabel("Points multiplier").selectOption(String(value));
  await page.waitForTimeout(1500);
  const now = await row.getByLabel("Points multiplier").inputValue();
  if (now !== String(value)) throw new Error(`${name} multiplier is ${now}, expected ${value}`);
}

async function leaderboardRow(page, name) {
  await page.goto(BASE + "/leaderboard", { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  return page.locator(`text=${name}`).first().locator("xpath=ancestor::div[1]").innerText();
}

async function signUp(page, email) {
  await page.goto(BASE + "/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign Up", exact: true }).click();
  await page.locator("input[type=email]").first().fill(email);
  const pw = page.locator("input[type=password]");
  for (let i = 0; i < (await pw.count()); i++) await pw.nth(i).fill(PASS);
  // The SaaS landing page asks to accept its terms; the self-hosted sign-in page has no checkbox.
  const terms = page.locator("input[type=checkbox]");
  if (await terms.count()) await terms.first().check();
  await page.locator("form button[type=submit]").first().click();
  // the first user of a new site may create the clan; everyone else claims a character in it
  await page.getByText("Claim your existing profile").or(page.getByText("Custom (no seed)")).first().waitFor({ timeout: 15000 });
}

async function scrollToCards(page) {
  await page.mouse.move(700, 600);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 600);
}

(async () => {
  const browser = await chromium.launch();
  const officer = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const player = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const officer2 = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  try {
    step(`officer signs up (${officerEmail}) and creates "${SERVER}"`);
    await signUp(officer, officerEmail);
    await officer.getByText("Custom (no seed)").click();
    await officer.getByPlaceholder("Server name...").fill(SERVER);
    await officer.getByPlaceholder("Default guild name (required)...").fill("MyClan");
    await officer.getByRole("button", { name: "Create Server" }).click();
    await officer.getByText("Bosses / Activities").first().waitFor({ timeout: 15000 });

    step("officer turns DKP on");
    await officer.goto(BASE + "/server-settings?tab=dkp", { waitUntil: "networkidle" });
    await officer.locator("section", { hasText: "Enable DKP" }).locator("input[type=checkbox]").first().check({ force: true });
    await officer.getByRole("button", { name: "Save DKP Settings" }).click();
    await officer.waitForTimeout(1500);

    step("officer adds members Archer, Tank, Nuker");
    await officer.goto(BASE + "/members", { waitUntil: "networkidle" });
    await officer.getByRole("button", { name: "Bulk" }).click();
    await officer.locator("textarea").first().fill("Archer\nTank\nNuker");
    await officer.getByRole("button", { name: "Add 3 Members" }).click();
    await officer.getByText("3 members added").waitFor({ timeout: 10000 });

    step("new members start solo (×0.5); officer sets Archer and Tank to ×1 by hand");
    await officer.goto(BASE + "/members", { waitUntil: "networkidle" });
    for (const name of ["Archer", "Tank", "Nuker"]) {
      const m = await memberRow(officer, name).getByLabel("Points multiplier").inputValue();
      if (m !== "0.5") throw new Error(`new member ${name} starts at ×${m}, expected ×0.5`);
    }
    await setMultiplier(officer, "Archer", 1);
    await setMultiplier(officer, "Tank", 1);

    step("officer adds boss Queen Ant (50 points): «Fixed Schedule» shows the repeat choice at once, a 0 h respawn is refused");
    await officer.goto(BASE + "/", { waitUntil: "networkidle" });
    await officer.getByRole("button", { name: "Add Boss" }).click();
    const spawnType = officer.locator("label", { hasText: "Spawn Type" }).locator("xpath=following::select[1]");
    await spawnType.selectOption("fixed_schedule");
    await officer.getByLabel("Repeat").waitFor({ timeout: 5000 });
    await spawnType.selectOption("fixed_hours");
    await officer.locator("label", { hasText: "Name *" }).locator("xpath=following::input[1]").fill("Queen Ant");
    await officer.getByRole("button", { name: "Add Boss" }).last().click();
    await officer.getByText("Set a respawn time longer than 0.").waitFor({ timeout: 5000 });
    await officer.locator("label", { hasText: "Respawn Time" }).locator("xpath=following::select[1]").selectOption({ index: 24 });
    await officer.locator("label", { hasText: "Points" }).locator("xpath=following::input[1]").fill("50");
    await officer.getByRole("button", { name: "Add Boss" }).last().click();
    await officer.waitForTimeout(2500);

    // codes are unique among open check-ins on the whole site, and an earlier run's may still be open;
    // 10 characters, so the player's field must take more than the 6 of a random code
    const ownCode = `Q${RUN.slice(-9)}`.toUpperCase();
    step(`officer marks the kill: own code ${ownCode.toLowerCase().replace(/^q/, "q-")}, 30 min, screenshot required; the code opens at once`);
    await officer.reload({ waitUntil: "networkidle" });
    await officer.waitForTimeout(1500);
    await scrollToCards(officer);
    await officer.getByText("Mark Dead", { exact: true }).first().click();
    if (!(await officer.getByLabel("Require a screenshot").isChecked())) throw new Error("screenshot should be required by default");
    const codeField = officer.getByLabel("Code", { exact: true });
    await codeField.fill(ownCode.toLowerCase().replace(/^q/, "q-"));
    if ((await codeField.inputValue()) !== ownCode) throw new Error(`code field shows ${await codeField.inputValue()}`);
    await officer.getByLabel("Time to enter the code").selectOption("30");
    await officer.getByRole("button", { name: "Confirm Death & Open Check-in" }).click();
    await officer.getByText("screenshot required").waitFor({ timeout: 15000 });
    const code = (await officer.getByTestId("checkin-code").innerText()).trim();
    if (code !== ownCode) throw new Error(`the code is ${code}, not ${ownCode}`);
    const left = await officer.getByText(/^Closes in/).innerText();
    if (!/(29|30):\d\d/.test(left)) throw new Error(`a 30-minute code shows ${left}`);

    step("officer adds Archer and Tank by hand from the code window (Tank with a slow double click)");
    await officer.getByRole("button", { name: "Add manually" }).click();
    await officer.getByRole("checkbox", { name: "Archer", exact: true }).click();
    await officer.getByRole("checkbox", { name: "Archer", exact: true, checked: true }).waitFor({ timeout: 10000 });
    // a slow double click (the second click after the first has saved) must add once, not add and remove
    const tank = officer.locator("label").filter({ hasText: /^Tank$/ });
    await tank.click();
    await officer.getByRole("checkbox", { name: "Tank", exact: true, checked: true }).waitFor({ timeout: 10000 });
    await tank.click();
    await officer.waitForTimeout(1500);
    await officer.getByRole("checkbox", { name: "Tank", exact: true, checked: true }).waitFor({ timeout: 10000 });
    await officer.keyboard.press("Escape");
    await officer.getByText("Attendance · 2").waitFor({ timeout: 10000 });
    await officer.getByText("added by officer").first().waitFor({ timeout: 5000 });
    await officer.getByRole("dialog", { name: "Check-in code" }).getByRole("button", { name: "Close" }).first().click();
    await officer.waitForTimeout(1000);

    step(`player signs up (${playerEmail}) and claims Nuker`);
    await signUp(player, playerEmail);
    // The site has a clan now: the player is offered only to claim a character, not to create one.
    await player.getByText(SERVER).first().waitFor({ timeout: 10000 });
    await player.waitForLoadState("networkidle");
    if (await player.getByText("Custom (no seed)").count()) throw new Error("a player is offered to create a clan");
    const nameInput = player.getByPlaceholder("Your in-game name...");
    // the only clan on the site comes already chosen; with several, pick ours
    if (!(await nameInput.isVisible())) await player.getByRole("button", { name: SERVER, exact: true }).click();
    await nameInput.fill("Nuker");
    await player.getByRole("button", { name: "Submit Claim" }).click();
    await player.getByText(/Claim submitted/).waitFor({ timeout: 10000 });

    step("officer accepts the claim");
    await officer.goto(BASE + "/", { waitUntil: "networkidle" });
    await officer.getByText("Claims", { exact: true }).first().click();
    await officer.getByRole("button", { name: "Accept" }).first().click();
    await officer.waitForTimeout(2000);

    step("Nuker, claimed by the player, is still solo (×0.5)");
    await officer.goto(BASE + "/members", { waitUntil: "networkidle" });
    const nukerMult = await memberRow(officer, "Nuker").getByLabel("Points multiplier").inputValue();
    if (nukerMult !== "0.5") throw new Error(`Nuker multiplier after the claim: ${nukerMult}`);

    step(`officer opens the kill's code window again from the card: ${ownCode} is still open`);
    await officer.goto(BASE + "/", { waitUntil: "networkidle" });
    await officer.waitForTimeout(1500);
    await scrollToCards(officer);
    await officer.getByText("Check-in", { exact: true }).first().click();
    await officer.getByText("screenshot required").waitFor({ timeout: 10000 });
    if ((await officer.getByTestId("checkin-code").innerText()).trim() !== code) throw new Error("the kill's code changed");

    step("player enters a wrong code on the «Check in» page");
    await player.goto(BASE + "/checkin", { waitUntil: "networkidle" });
    await player.waitForTimeout(1500);
    await player.getByLabel("Check-in code").fill("ZZZZZZ");
    await player.getByRole("button", { name: "Check in", exact: true }).click();
    await player.getByText("This code is wrong").waitFor({ timeout: 10000 });

    step("player presses «Check in» on the Queen Ant card: the code without, then with a screenshot");
    await player.goto(BASE + "/", { waitUntil: "networkidle" });
    await player.waitForTimeout(1500);
    await scrollToCards(player);
    const cardCheckin = player.getByRole("button", { name: /^Check in \d+:\d\d/ });
    await cardCheckin.first().click({ timeout: 15000 });
    const killBox = player.getByRole("dialog", { name: "Check in: Queen Ant" });
    await killBox.getByLabel("Check-in code").fill(code);
    await killBox.getByRole("button", { name: "Check in", exact: true }).click();
    await killBox.getByText("This check-in needs a screenshot").waitFor({ timeout: 10000 });
    await killBox.getByLabel("Screenshot", { exact: true }).setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
    await killBox.getByRole("button", { name: "Check in", exact: true }).click();
    await killBox.getByText(/Nuker.*is on the attendance for.*Queen Ant/).waitFor({ timeout: 15000 });
    await killBox.getByText("Credited 25 DKP (multiplier ×0.5).").waitFor({ timeout: 5000 });
    await killBox.getByRole("button", { name: "Close" }).click();
    await player.getByText("You are checked in").first().waitFor({ timeout: 15000 });

    step("officer panel shows Nuker by code, with the screenshot and ×0.5");
    await officer.getByText("by code", { exact: true }).first().waitFor({ timeout: 10000 });
    await officer.getByText("1 with screenshot").waitFor({ timeout: 10000 });
    await officer.getByRole("button", { name: "Open screenshot" }).click();
    await officer.locator("img[alt=Nuker]").waitFor({ timeout: 10000 });
    const shown = await officer.locator("img[alt=Nuker]").evaluate((img) => img.complete && img.naturalWidth > 0);
    if (!shown) throw new Error("officer cannot see the screenshot");
    await officer.keyboard.press("Escape");

    step("officer makes Archer solo after the kill: Archer keeps the full points for it");
    await setMultiplier(officer, "Archer", 0.5);

    step("leaderboard: Nuker 25 points (×0.5), Archer 50");
    const nuker = await leaderboardRow(officer, "Nuker");
    if (!/25pt/.test(nuker)) throw new Error(`leaderboard row for Nuker: ${nuker}`);
    const archer = await leaderboardRow(officer, "Archer");
    if (!/50pt/.test(archer)) throw new Error(`leaderboard row for Archer: ${archer}`);

    step("officer adds activity Castle Siege (20 points), every 2 weeks");
    await officer.goto(BASE + "/", { waitUntil: "networkidle" });
    await officer.getByRole("button", { name: "Add Activity" }).first().click();
    const form = officer.locator("form").filter({ hasText: "New Custom Activity" });
    await form.locator("label", { hasText: "Name *" }).locator("xpath=following::input[1]").fill("Castle Siege");
    await form.locator("label", { hasText: "Schedule Type" }).locator("xpath=following::select[1]").selectOption("fixed_schedule");
    // the first time slot is there as soon as «Fixed Schedule» is chosen
    await form.getByLabel("Repeat").selectOption("2:1");
    await form.locator("label", { hasText: "Points per Participant" }).locator("xpath=following::input[1]").fill("20");
    await officer.getByRole("button", { name: "Add Activity" }).last().click();
    await officer.waitForTimeout(2500);
    await officer.reload({ waitUntil: "networkidle" });
    await officer.waitForTimeout(1500);
    await scrollToCards(officer);
    await officer.getByText(/every 2 wk/).first().waitFor({ timeout: 10000 });

    step("officer opens the siege check-in: it records the siege as held now");
    await officer.locator('button[title="Open a check-in code for this activity"]').first().click();
    await officer.getByText("Opening the check-in records Castle Siege as held now.").waitFor({ timeout: 10000 });
    // the kill's code is still open, so the siege cannot have it too
    await officer.getByLabel("Code", { exact: true }).fill(code);
    await officer.getByRole("button", { name: "Open check-in" }).click();
    await officer.getByText("This code is already used by another open check-in. Choose another one.").waitFor({ timeout: 10000 });
    await officer.getByLabel("Code", { exact: true }).fill("");
    await officer.getByRole("button", { name: "Open check-in" }).click();
    await officer.getByText("screenshot required").waitFor({ timeout: 10000 });
    const siegeCode = (await officer.getByTestId("checkin-code").innerText()).trim();
    step(`siege code is ${siegeCode}`);

    step("player checks in on the siege card: the kill's code is refused there, the siege's gives 10 DKP at ×0.5");
    await player.goto(BASE + "/", { waitUntil: "networkidle" });
    await player.waitForTimeout(1500);
    await scrollToCards(player);
    // Queen Ant shows "You are checked in", so the only «Check in» left is the siege's
    await cardCheckin.first().click({ timeout: 15000 });
    const siegeBox = player.getByRole("dialog", { name: "Check in: Castle Siege" });
    await siegeBox.getByLabel("Check-in code").fill(code);
    await siegeBox.getByRole("button", { name: "Check in", exact: true }).click();
    await siegeBox.getByText("This code is for another check-in: Queen Ant.").waitFor({ timeout: 10000 });
    await siegeBox.getByLabel("Check-in code").fill(siegeCode);
    await siegeBox.getByLabel("Screenshot", { exact: true }).setInputFiles({ name: "siege.png", mimeType: "image/png", buffer: PNG });
    await siegeBox.getByRole("button", { name: "Check in", exact: true }).click();
    await siegeBox.getByText(/Nuker.*is on the attendance for.*Castle Siege/).waitFor({ timeout: 15000 });
    await siegeBox.getByText("Credited 10 DKP (multiplier ×0.5).").waitFor({ timeout: 5000 });
    await officer.getByText("1 with screenshot").waitFor({ timeout: 10000 });
    await officer.keyboard.press("Escape");

    step("leaderboard: Nuker 35 points (25 + siege 10)");
    const withSiege = await leaderboardRow(officer, "Nuker");
    if (!/35pt/.test(withSiege)) throw new Error(`leaderboard row for Nuker after the siege: ${withSiege}`);

    step("officer takes Nuker off the siege: back to 25 points");
    await officer.goto(BASE + "/", { waitUntil: "networkidle" });
    await officer.waitForTimeout(1500);
    await scrollToCards(officer);
    await officer.locator('button[title="Open a check-in code for this activity"]').first().click();
    await officer.getByText("by code", { exact: true }).first().waitFor({ timeout: 10000 });
    officer.once("dialog", (d) => d.accept());
    await officer.getByRole("button", { name: "Remove from attendance" }).first().click();
    await officer.getByText("Nobody yet").waitFor({ timeout: 10000 });
    const afterRemoval = await leaderboardRow(officer, "Nuker");
    if (!/25pt/.test(afterRemoval)) throw new Error(`leaderboard row for Nuker after removal: ${afterRemoval}`);

    step("player fills in «My character» from the user menu: Gladiator 74, subclass Tyrant 61");
    await player.goto(BASE + "/parties", { waitUntil: "networkidle" });
    // the page is loaded once the player's own (empty) character strip offers «Fill in»
    await player.getByRole("button", { name: "Fill in", exact: true }).waitFor({ timeout: 15000 });
    if (await player.getByRole("button", { name: "New party" }).count()) throw new Error("a player sees «New party»");
    await player.getByRole("button", { name: /Nuker/ }).first().click();
    await player.getByRole("button", { name: "My character" }).click();
    const mine = player.getByRole("dialog", { name: "My character" });
    // the profession list holds the 2nd professions only, each with its sign
    await mine.getByLabel("Main class", { exact: true }).click();
    if (await mine.getByRole("option", { name: "Warrior", exact: true }).count()) throw new Error("a 1st profession is offered");
    await mine.getByRole("option", { name: "Gladiator", exact: true }).click();
    await mine.getByLabel("Main class level").fill("74");
    await mine.getByRole("button", { name: "Add subclass" }).click();
    // a new subclass row opens its profession list at once
    await mine.getByRole("option", { name: "Tyrant", exact: true }).click();
    await mine.getByLabel("Subclass 1 level").fill("61");
    await mine.getByRole("button", { name: "Save" }).click();
    await mine.waitFor({ state: "detached", timeout: 10000 });

    step("officer makes «Party 1»: Nuker (its leader) and Archer; sets Archer to Bishop 78, who then ranks first");
    await officer.goto(BASE + "/parties", { waitUntil: "networkidle" });
    await officer.getByRole("button", { name: "New party" }).click();
    const party = officer.getByLabel("Party Party 1");
    await party.waitFor({ timeout: 10000 });
    for (const name of ["Nuker", "Archer"]) {
      await officer.getByLabel("Add to Party 1").fill(name.slice(0, 3));
      await party.getByRole("button", { name: new RegExp(name) }).click();
      await party.getByRole("link", { name, exact: true }).waitFor({ timeout: 10000 });
    }
    const nukerRow = party.locator("div.group", { hasText: "Nuker" });
    await nukerRow.getByTitle("Make party leader").click();
    await nukerRow.getByTitle("Remove as leader").waitFor({ timeout: 10000 });
    const cardText = await party.innerText();
    if (!/2\/12/.test(cardText) || !/Gladiator/.test(cardText)) throw new Error(`party card: ${cardText}`);
    await officer.getByRole("button", { name: "Clan strength" }).click();
    await officer.locator("tr", { hasText: "Archer" }).getByTitle("Edit character").click();
    const archerDlg = officer.getByRole("dialog", { name: "Character: Archer" });
    await archerDlg.getByLabel("Main class", { exact: true }).click();
    await archerDlg.getByRole("option", { name: "Bishop", exact: true }).click();
    await archerDlg.getByLabel("Main class level").fill("78");
    await archerDlg.getByRole("button", { name: "Save" }).click();
    await archerDlg.waitFor({ state: "detached", timeout: 10000 });
    const strength = officer.getByRole("table", { name: "Clan strength" }).locator("tbody tr");
    await strength.first().filter({ hasText: "Bishop" }).waitFor({ timeout: 10000 });
    const ranked = (await strength.allInnerTexts()).map(r => r.replace(/\s+/g, " ").trim());
    if (!/^1 Archer Bishop 78/.test(ranked[0]) || !/^2 Nuker Gladiator 74 Tyrant 61 Party 1/.test(ranked[1])) {
      throw new Error(`strength order: ${ranked.join(" / ")}`);
    }

    step("joining the party made Nuker and Archer ×1 (both were ×0.5 solo); Members shows their party");
    await officer.goto(BASE + "/members", { waitUntil: "networkidle" });
    await officer.getByRole("link", { name: "Party 1" }).first().waitFor({ timeout: 10000 });
    for (const name of ["Nuker", "Archer"]) {
      const m = await memberRow(officer, name).getByLabel("Points multiplier").inputValue();
      if (m !== "1") throw new Error(`${name} multiplier after joining the party: ${m}`);
    }

    step("officer takes Archer out of the party: back to ×0.5 solo; the «Solo» filter shows Archer and Tank");
    await officer.goto(BASE + "/parties", { waitUntil: "networkidle" });
    const party1 = officer.getByLabel("Party Party 1");
    await party1.locator("div.group", { hasText: "Archer" }).getByTitle("Remove from party").click();
    await party1.getByRole("link", { name: "Archer", exact: true }).waitFor({ state: "detached", timeout: 10000 });
    await officer.goto(BASE + "/members", { waitUntil: "networkidle" });
    await officer.getByRole("link", { name: "Party 1" }).first().waitFor({ timeout: 10000 });
    const archerNow = await memberRow(officer, "Archer").getByLabel("Points multiplier").inputValue();
    if (archerNow !== "0.5") throw new Error(`Archer multiplier after leaving the party: ${archerNow}`);
    await officer.getByRole("button", { name: /^Solo/ }).click();
    await officer.getByLabel("Put Tank in a party").waitFor({ timeout: 10000 });
    const soloNames = await officer.locator("a[href^='/members/']").allInnerTexts();
    if (soloNames.join(",") !== "Archer,Tank") throw new Error(`solo filter shows: ${soloNames.join(", ")}`);

    step("leader reads the invite code in settings; a second officer joins with it");
    await officer.goto(BASE + "/server-settings?tab=general", { waitUntil: "networkidle" });
    const invite = officer.locator("section").filter({ has: officer.getByRole("heading", { name: "Invite Code" }) });
    await invite.getByTitle("Show", { exact: true }).click();
    const inviteCode = (await invite.locator("code").innerText()).trim();
    if (!/^[0-9A-F]{8}$/.test(inviteCode)) throw new Error(`invite code looks wrong: "${inviteCode}"`);
    await signUp(officer2, officer2Email);
    await officer2.getByPlaceholder("Invite code...").fill(inviteCode.toLowerCase());
    await officer2.getByRole("button", { name: "Join", exact: true }).click();
    await officer2.getByText("Bosses / Activities").first().waitFor({ timeout: 15000 });
    // the clan's name sits in the collapsed sidebar: present, not necessarily visible
    await officer2.getByText(SERVER).first().waitFor({ state: "attached", timeout: 10000 });

    console.log("\nPASS");
  } catch (e) {
    await officer.screenshot({ path: "e2e-officer-fail.png" }).catch(() => {});
    await player.screenshot({ path: "e2e-player-fail.png" }).catch(() => {});
    await officer2.screenshot({ path: "e2e-officer2-fail.png" }).catch(() => {});
    console.error("\nFAIL:", e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
