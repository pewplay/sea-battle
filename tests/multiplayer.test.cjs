// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// sea-battle online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    window.__msgs = [];
    try { const bc = new BroadcastChannel('fakefb'); bc.onmessage = m => { try { window.__msgs.push(JSON.stringify(m.data)); } catch (e) {} }; } catch (e) {}
    try { localStorage.setItem('sea-battle:muted', 'true'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    await p.evaluate(() => { window.SeaBattle.state.speed = 20; });
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  const pages = [host, guest];
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3000);
  const info = async p => p.evaluate(() => {
    const G = window.SeaBattle.state;
    return { phase: G.phase, turn: G.turnIdx, first: G.first, winner: G.winner, busy: G.busy, shotN: G.shotN,
      status: document.getElementById('statusText').textContent,
      panel: !document.getElementById('overlay').classList.contains('hidden'),
      primary: document.getElementById('ov-primary').textContent,
      ovText: document.getElementById('ov-text').textContent };
  });
  const show = async label => console.log(label, 'HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
  await show('join');

  async function fleetCells(p, slot) {
    return p.evaluate(slot => {
      const b = window.SeaBattle.state.boards[slot], cells = [], ships = [];
      b.ships.forEach(s => { const cs = []; for (let i = 0; i < s.len; i++) cs.push(s.dir ? [s.x, s.y + i] : [s.x + i, s.y]); ships.push(cs); cells.push(...cs); });
      return { cells, ships };
    }, slot);
  }
  function waterCells(fleet) {
    const bad = new Set();
    fleet.cells.forEach(([x, y]) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) bad.add((x + dx) + ',' + (y + dy)); });
    const out = [];
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) if (!bad.has(x + ',' + y)) out.push([x, y]);
    return out;
  }
  async function fire(page, x, y) {
    const pt = await page.evaluate(([x, y]) => {
      const v = window.SeaBattle.layout().views.enemy;
      return [v.x + (x + 0.5) * v.c, v.y + (y + 0.5) * v.c];
    }, [x, y]);
    await page.mouse.click(pt[0], pt[1]);
  }
  async function waitFor(fn, label, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(200); }
    console.log('TIMEOUT', label); await show(label);
    return false;
  }

  async function playMatch(label, expectFirst) {
    // placement: guest ready first, then host
    await guest.click('#btnRandom'); await sleep(300);
    await host.click('#btnRandom'); await sleep(300);
    await guest.click('#btnStart'); await sleep(800);
    await host.click('#btnStart');
    const started = await waitFor(async () => (await info(host)).phase === 'battle' && (await info(guest)).phase === 'battle', label + ' battle-start', 8000);
    await show(label + ' start');
    if (!started) return { ok: false };
    const h0 = await info(host);
    if (h0.first !== expectFirst) console.log(label, 'WARN first', h0.first, 'expected', expectFirst);
    // fleets: host board0 known on host page, guest board1 known on guest page
    const hostFleet = await fleetCells(host, 0);
    const guestFleet = await fleetCells(guest, 1);
    const targets = [guestFleet.cells.slice(), hostFleet.cells.slice()]; // cells shooter i must hit
    const waters = [waterCells(guestFleet), waterCells(hostFleet)];
    let shots = 0;
    for (let step = 0; step < 200; step++) {
      const h = await info(host);
      if (h.phase === 'over' || h.winner >= 0) break;
      const shooter = h.turn;
      if (h.busy) { await sleep(200); continue; }
      // alternate hit / deliberate miss so both fire, until final hits
      const wantHit = targets[shooter].length <= 1 || step % 2 === 0;
      const cell = wantHit && targets[shooter].length ? targets[shooter].shift() : waters[shooter].shift();
      if (!cell) { console.log(label, 'no cell for shooter', shooter); return { ok: false }; }
      const beforeN = h.shotN;
      await fire(pages[shooter], cell[0], cell[1]);
      shots++;
      const ok = await waitFor(async () => {
        const hh = await info(host), gg = await info(guest);
        return hh.shotN > beforeN && (!hh.busy || hh.winner >= 0) && gg.shotN >= hh.shotN;
      }, label + ' shot ' + shots, 10000);
      if (!ok) return { ok: false };
    }
    const over = await waitFor(async () => {
      const h = await info(host), g = await info(guest);
      return h.panel && g.panel && /Play again/.test(h.primary) && /Play again/.test(g.primary);
    }, label + ' over-panel', 15000);
    await show(label + ' over');
    const h = await info(host), g = await info(guest);
    console.log(label, 'shots', shots, 'winner', h.winner, 'hostText', JSON.stringify(h.ovText), 'guestText', JSON.stringify(g.ovText));
    return { ok: over && h.winner >= 0 && h.winner === g.winner, winner: h.winner, shots };
  }

  const r1 = await playMatch('match1', 0);
  console.log('match1', JSON.stringify(r1));
  let r2 = { ok: false };
  if (r1.ok) {
    await guest.click('#ov-primary'); await sleep(800);
    await host.click('#ov-primary');
    const placed = await waitFor(async () => (await info(host)).phase === 'place' && (await info(guest)).phase === 'place', 'rematch placement', 10000);
    await show('rematch');
    if (placed) { r2 = await playMatch('match2-rematch', 1); console.log('match2', JSON.stringify(r2)); }
  }
  // privacy audit over captured relay traffic
  const audit = await guest.evaluate(() => {
    let snaps = 0, revealEarly = 0, fleetInSnap = 0, fleetEvents = 0, sunkSeen = 0, lastKeys = null;
    for (const s of window.__msgs) {
      let m; try { m = JSON.parse(s); } catch (e) { continue; }
      const v = m && m.v;
      const str = JSON.stringify(v || {});
      if (str.includes('"k":"fleet"')) fleetEvents++;
      if (v && typeof v === 'object' && 'seq' in v && 'shots' in v) {
        snaps++; lastKeys = Object.keys(v).sort();
        if ('reveal' in v && !(v.winner >= 0)) revealEarly++;
        if ('ships' in v || 'fleet' in v) fleetInSnap++;
        if ('sunk' in v) sunkSeen++;
      }
    }
    return { snaps, revealEarly, fleetInSnap, fleetEvents, sunkSeen, lastKeys };
  });
  console.log('privacy audit', JSON.stringify(audit));
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.slice(0, 15).forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length || !r1.ok || !r2.ok || audit.revealEarly || audit.fleetInSnap ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.slice(0, 15).forEach(l => console.log(l)); process.exit(1); });
