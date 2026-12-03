/**
 * Snapshot Composer — /api/composer
 * Private tool for preparing a Street-Level Equity Snapshot by hand:
 * import the comps you exported from the board system (or type them), see the range and a live
 * preview, send the branded email through Resend, and log it all to Follow Up Boss.
 *
 * Gated by the same key as the diagnostic: env DIAG_KEY (or TOOL_KEY if you set one later).
 * First visit:  https://YOUR-SITE/api/composer?key=YOURWORD
 * After that this browser remembers the key, so the "Compose it" links in Follow Up Boss
 * (which carry the client's name, email and address but never the key) open straight in.
 */

import { computeRange, renderEmailHTML, renderEmailText, sendEmail, fubNote, money, geocode, activesNear } from "./_lib/snapshot.js";

function authed(env, url, body) {
  const k = env.TOOL_KEY || env.DIAG_KEY;
  return k && (url.searchParams.get("key") === k || (body && body.key === k));
}
const page = (html) => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const given = url.searchParams.get("key");
  // No key in the link (e.g. opened from Follow Up Boss): let this browser supply the one it saved.
  if (given == null) return page(UNLOCK.replace("{{BAD}}", "0"));
  if (!authed(env, url)) {
    if (url.searchParams.get("via") === "unlock") return page(UNLOCK.replace("{{BAD}}", "1"));
    return new Response("Not found", { status: 404 });
  }
  return page(PAGE.replace("{{KEY}}", () => given.replace(/[^\w.~-]/g, "")));
}

export async function onRequestPost({ request, env }) {
  const url = new URL(request.url);
  let body; try { body = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (!authed(env, url, body)) return new Response("Not found", { status: 404 });

  // "Look up competition": active listings within 2 km of the address, from the live feed.
  if (body.lookupActives) {
    try {
      const geo = await geocode(env, String(body.address || "").trim());
      if (!geo) return json({ error: "That address could not be located. Check the spelling, or enter the competition by hand." }, 400);
      const a = await activesNear(env, geo, 2);
      return json({ ok: true, count: a.count, medianList: a.medianList, matched: geo.display });
    } catch (e) { return json({ error: "Competition lookup failed (" + String(e.message || e) + "). Enter it by hand." }, 502); }
  }

  const lead = {
    id: "manual-" + Date.now(),
    firstName: String(body.firstName || "").trim(),
    email: String(body.email || "").trim().toLowerCase(),
    address: String(body.address || "").trim(),
    areaName: "", timeline: ""
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return json({ error: "Valid client email required" }, 400);
  if (lead.address.length < 6) return json({ error: "Property address required" }, 400);

  const comps = { list: (body.comps || []).map(c => ({
      price: num(c.price), dom: num(c.dom), beds: num(c.beds),
      type: String(c.type || "home"), street: String(c.street || ""), city: "",
      distKm: num(c.distKm)
    })).filter(c => c.price > 0),
    radiusKm: num(body.radiusKm) || 2, months: num(body.months) || 6 };
  if (comps.list.length < 3) return json({ error: "At least 3 comps with prices" }, 400);

  const actives = (num(body.activeCount) != null) ? { count: num(body.activeCount), medianList: num(body.activeMedian) } : null;
  const range = computeRange(comps.list);

  // Per-send display override (falls back to the site-wide COMP_DISPLAY setting)
  const envForRender = Object.create(env);
  if (body.compDisplay) envForRender.COMP_DISPLAY = String(body.compDisplay);

  const html = renderEmailHTML(envForRender, lead, {}, comps, actives, range);
  const text = renderEmailText(lead, comps, actives, range);

  if (body.previewOnly) return json({ ok: true, preview: html, range });

  const subject = `Your Street-Level Equity Snapshot — ${lead.address.split(",")[0].trim()}`;
  const sent = await sendEmail(env, lead, subject, html, text);
  if (!sent.ok) return json({ error: sent.note || "Email failed" }, 502);

  const compLines = comps.list.slice(0, 10).map(c => `  ${c.street || (c.distKm != null ? c.distKm + " km away" : "nearby")} — ${money(c.price)}${c.dom != null ? ", " + c.dom + " DOM" : ""}`).join("\n");
  await fubNote(env, lead, ["Snapshot-Sent", "Snapshot-Composed"],
    `Snapshot prepared MANUALLY via composer and emailed.\nRange: ${money(range.low)}–${money(range.high)} (midpoint ${money(range.mid)})\nBased on ${comps.list.length} comps within ${comps.radiusKm} km over ${comps.months} months.` +
    (actives ? `\nActive competition noted: ${actives.count}${actives.medianList ? ", median ask " + money(actives.medianList) : ""}.` : "") +
    `\n\nComps used (internal):\n${compLines}`);

  return json({ ok: true, range });
}

function json(o, s = 200) { return new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } }); }
function num(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }

/* ------------------------------------------------------------------ */
/* Shown when the link has no key. Holds nothing private: it only hands this browser's saved key back. */
const UNLOCK = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Ironclad</title><link rel="stylesheet" href="/assets/css/site.css?v=1.1">
</head><body><div style="max-width:420px;margin:80px auto;padding:0 24px">
<form id="f" hidden><div class="field"><label for="k">Tool key</label><input id="k" type="password" autocomplete="off" autofocus></div>
<p id="bad" hidden style="margin-top:10px;color:var(--red)">That key was not accepted.</p>
<p style="margin-top:14px"><button class="btn btn-primary" type="submit">Open</button></p></form></div>
<script>
(function(){
  var bad = "{{BAD}}" === "1", k = null;
  try { if (bad) localStorage.removeItem('ironcladToolKey'); else k = localStorage.getItem('ironcladToolKey'); } catch (e) {}
  function go(key){ var u = new URL(location.href); u.searchParams.set('key', key); u.searchParams.set('via', 'unlock'); location.replace(u.toString()); }
  if (k) { go(k); return; }
  var f = document.getElementById('f'); f.hidden = false; if (bad) document.getElementById('bad').hidden = false;
  f.addEventListener('submit', function(e){ e.preventDefault(); var v = document.getElementById('k').value.trim(); if (v) go(v); });
})();
</script></body></html>`;

/* ------------------------------------------------------------------ */
const PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Snapshot Composer — Ironclad</title>
<link rel="icon" href="/assets/img/shield-red.png"><link rel="stylesheet" href="/assets/css/site.css?v=1.1">
<style>
  .composer { max-width: 1200px; margin: 0 auto; padding: 32px var(--gutter) 80px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; align-items: start; }
  @media (max-width: 980px) { .cols { grid-template-columns: 1fr; } }
  .comp-row, .comp-head { display: grid; grid-template-columns: 1.25fr .85fr .45fr 1.25fr .5fr 42px; gap: 8px; }
  .comp-row { margin-bottom: 8px; }
  .comp-row input { min-height: 42px; padding: 8px 10px; border: 2px solid var(--ink); background: var(--white); border-radius: 0; width: 100%; min-width: 0; }
  .comp-head { font-weight: 600; font-size: .6875rem; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; }
  .del { border: 2px solid var(--ink); background: none; width: 42px; cursor: pointer; font-size: 18px; }
  .del:hover { background: var(--ink); color: #fff; }
  .rangebox { border-top: 3px solid var(--ink); padding-top: 14px; margin-top: 22px; }
  .rangebox .num { font-size: 1.9rem; }
  iframe { width: 100%; height: 720px; border: 1px solid var(--line); background: #fff; }
  .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .msg { display:none; padding: 12px 14px; border-left: 3px solid var(--red); background: #fff; margin-top: 12px; font-size: .875rem; white-space: pre-line; }
  .msg.show { display:block; } .msg.ok { border-left-color: var(--ink); }
  .importbox { border: 2px solid var(--ink); background: var(--white); padding: 16px; }
  .importbox textarea { width: 100%; min-height: 96px; border: 1px solid var(--line); padding: 10px; font-size: .8125rem; font-family: ui-monospace, Menlo, Consolas, monospace; resize: vertical; }
  .importbox .acts { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 10px; }
  .note { color: var(--muted); font-size: .8125rem; }
</style></head><body>
<header class="site-header"><div class="wrap">
  <a class="brand" href="/"><img src="/assets/img/lockup-charcoal.png" alt="Ironclad Realty Group" style="height:34px;width:auto"></a>
  <span class="label red">Snapshot Composer — internal</span>
</div></header>
<div class="composer">
<div class="cols">
  <div>
    <h1 class="h2">Compose a snapshot.</h1>
    <p style="color:var(--muted);margin-top:8px">Import your Matrix report, check the comps, preview, then send. Everything logs to Follow Up Boss.</p>

    <h3 class="label" style="margin:22px 0 10px">1 · Client &amp; property</h3>
    <div class="row2">
      <div class="field"><label for="cFirst">First name</label><input id="cFirst" placeholder="Sarah"></div>
      <div class="field"><label for="cEmail">Email</label><input id="cEmail" type="email" placeholder="client@example.com"></div>
    </div>
    <div class="field" style="margin-top:12px"><label for="cAddress">Property address</label><input id="cAddress" placeholder="380 Main St, Sussex"></div>

    <h3 class="label" style="margin:22px 0 10px">2 · Import comps from Matrix</h3>
    <div class="importbox">
      <p class="note" style="margin:0 0 10px">In Matrix, tick your sold comps, open the <strong>client full report</strong> (the member full report works too), and print it to one PDF. Choose that PDF here and each sold listing becomes a row. The report is read inside this browser and never uploaded; only the comp rows you see below are used.</p>
      <div class="acts" style="margin-top:0">
        <input type="file" id="cFile" accept=".pdf,application/pdf,.csv,.tsv,.txt,text/csv">
      </div>
      <details style="margin-top:12px"><summary class="note" style="cursor:pointer">Or paste text instead (a table with a Sold Price column, or the text of a full report)</summary>
        <textarea id="cPaste" style="margin-top:8px" placeholder="Paste here"></textarea>
        <div class="acts"><button class="btn btn-secondary" type="button" onclick="importPaste()">Import pasted text</button></div>
      </details>
      <div class="msg" id="impMsg"></div>
    </div>

    <h3 class="label" style="margin:22px 0 10px">3 · Comparable sales (3 or more)</h3>
    <div class="comp-head"><span>Street (internal)</span><span>Sold price</span><span>Beds</span><span>Type</span><span>DOM</span><span></span></div>
    <div id="rows"></div>
    <datalist id="types"><option>Bungalow</option><option>Two-storey</option><option>Split-level</option><option>Ranch</option><option>Townhouse</option><option>Condo</option><option>Mini home</option><option>Home</option></datalist>
    <button class="btn btn-secondary" type="button" onclick="addRow();calc()">+ Add comp</button>

    <h3 class="label" style="margin:22px 0 10px">4 · Context</h3>
    <div class="row2">
      <div class="field"><label for="cRadius">Search radius used (km)</label><input id="cRadius" type="number" value="2" step="0.5"></div>
      <div class="field"><label for="cMonths">Months of sales</label><input id="cMonths" type="number" value="6"></div>
      <div class="field"><label for="cActN">Homes for sale within 2 km</label><input id="cActN" type="number" placeholder="7"></div>
      <div class="field"><label for="cActM">Their median asking price</label><input id="cActM" type="number" placeholder="499900"></div>
    </div>
    <div class="acts" style="display:flex;gap:10px;align-items:center;margin-top:10px">
      <button class="btn btn-secondary" type="button" id="lookBtn" onclick="lookup()">Look up competition</button>
      <span class="note">Fills the two boxes above from the live listing feed. Leave them empty to leave competition out.</span>
    </div>
    <div class="field" style="margin-top:14px"><label for="cMode">What the client email shows</label>
      <select id="cMode"><option value="">Site default (COMP_DISPLAY)</option><option value="none">Range only — no comps</option><option value="anonymized">Comps without addresses</option><option value="full">Comps with street names</option></select>
    </div>

    <div class="rangebox"><div class="label muted">Evidence-based range (live)</div><div class="num" id="liveRange">—</div><div style="font-size:.8125rem;color:var(--muted)" id="liveNote"></div></div>

    <div style="display:flex;gap:10px;margin-top:18px">
      <button class="btn btn-secondary" type="button" onclick="preview()">Preview</button>
      <button class="btn btn-primary" type="button" id="sendBtn" onclick="send()">Send snapshot</button>
    </div>
    <div class="msg" id="msg"></div>
  </div>
  <div>
    <h3 class="label" style="margin:0 0 10px">Client sees</h3>
    <iframe id="pv" title="Email preview"></iframe>
  </div>
</div></div>
<script>
var KEY = "{{KEY}}";
try { localStorage.setItem('ironcladToolKey', KEY); } catch (e) {}
function $id(id){ return document.getElementById(id); }
function v(id){ return $id(id).value; }

/* ---------- comp rows ---------- */
function addRow(c){
  c = c || {};
  var d = document.createElement('div'); d.className = 'comp-row';
  d.innerHTML = '<input placeholder="12 Oak St" aria-label="Street"><input type="number" placeholder="472000" aria-label="Sold price"><input type="number" placeholder="3" aria-label="Beds"><input list="types" placeholder="Bungalow" aria-label="Type"><input type="number" placeholder="14" aria-label="Days on market"><button class="del" type="button" title="Remove this comp">×</button>';
  var f = d.querySelectorAll('input');
  f[0].value = c.street || ''; f[1].value = c.price || ''; f[2].value = c.beds || ''; f[3].value = c.type || ''; f[4].value = (c.dom == null ? '' : c.dom);
  [].forEach.call(f, function(i){ i.addEventListener('input', calc); });
  d.querySelector('.del').addEventListener('click', function(){ d.remove(); calc(); });
  $id('rows').appendChild(d);
}
function comps(){
  return [].map.call(document.querySelectorAll('.comp-row'), function(r){
    var f = r.querySelectorAll('input');
    return { street: f[0].value, price: f[1].value, beds: f[2].value, type: f[3].value || 'home', dom: f[4].value };
  }).filter(function(c){ return parseFloat(c.price) > 0; });
}
function q5(x){ return Math.round(x / 5000) * 5000; }
function calc(){
  var p = comps().map(function(c){ return parseFloat(c.price); }).sort(function(a,b){ return a - b; });
  var el = $id('liveRange'), n = $id('liveNote');
  if (p.length < 3) { el.textContent = '—'; n.textContent = 'Need at least 3 comps'; return; }
  function qu(s,f){ var pos = (s.length-1)*f, lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi]-s[lo])*(pos-lo); }
  var lo = p.length >= 5 ? qu(p,.25) : p[0], hi = p.length >= 5 ? qu(p,.75) : p[p.length-1];
  var m = p.length % 2 ? p[(p.length-1)/2] : (p[p.length/2-1] + p[p.length/2]) / 2;
  el.textContent = '$' + q5(lo).toLocaleString() + ' – $' + q5(hi).toLocaleString();
  n.textContent = 'Midpoint $' + q5(m).toLocaleString() + ' · ' + p.length + ' comps' + (p.length >= 5 ? ' · range is the middle half of the sales' : ' · range is lowest to highest sale');
}

/* ---------- Matrix import ---------- */
function parseTable(text){
  text = String(text || '').replace(/^﻿/, '');
  var first = text.split(/\r?\n/)[0] || '';
  var d = (first.split('\t').length > first.split(',').length) ? '\t' : ',';
  var rows = [], row = [], cur = '', inq = false;
  function endRow(){ row.push(cur); cur = ''; if (row.some(function(x){ return x.trim() !== ''; })) rows.push(row); row = []; }
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (inq) { if (ch === '"') { if (text[i+1] === '"') { cur += '"'; i++; } else inq = false; } else cur += ch; }
    else if (ch === '"') inq = true;
    else if (ch === d) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i+1] === '\n') i++; endRow(); }
    else cur += ch;
  }
  if (cur !== '' || row.length) endRow();
  return rows;
}
function nh(h){ return String(h || '').toLowerCase().replace(/[^a-z0-9#$]+/g, ' ').trim(); }
function findCol(heads, tests){
  for (var t = 0; t < tests.length; t++) for (var i = 0; i < heads.length; i++) if (tests[t](heads[i].n, heads[i].raw)) return i;
  return -1;
}
function mapColumns(headerRow){
  var H = headerRow.map(function(h){ return { n: nh(h), raw: String(h || '').toLowerCase() }; });
  var junk = /(list|per|ratio|sq|%|\/|orig|assess|tax)/;
  var m = {};
  m.price = findCol(H, [
    function(n){ return /^(sold price|sale price|selling price|sold \$|sp|close price|closed price|closing price)$/.test(n); },
    function(n, raw){ return /price/.test(n) && /(sold|sale|sell|clos)/.test(n) && !junk.test(raw); }
  ]);
  m.listPrice = findCol(H, [ function(n){ return /^(list price|lp|asking price|current price)$/.test(n); }, function(n){ return /list/.test(n) && /price/.test(n); } ]);
  m.street = findCol(H, [
    function(n){ return /^(address|full address|street address|property address|civic address|unparsed address)$/.test(n); },
    function(n){ return /address/.test(n) && !/(email|office|agent|web|owner|mail)/.test(n); }
  ]);
  m.stNum = findCol(H, [ function(n){ return /^(street|civic|house|st) (number|#|num|no)$/.test(n) || n === 'street #'; } ]);
  m.stName = findCol(H, [ function(n){ return /^(street name|st name)$/.test(n); } ]);
  m.stSuffix = findCol(H, [ function(n){ return /^(street suffix|street type|st suffix)$/.test(n); } ]);
  m.beds = findCol(H, [
    function(n){ return /bed/.test(n) && /total/.test(n); },
    function(n){ return /^(beds|bedrooms|bedroom|br|bd|bds|# bedrooms|bedrooms #|# beds)$/.test(n); },
    function(n){ return /bed/.test(n) && !/(bath|above|below|basement|lower|upper)/.test(n); },
    function(n){ return /bed/.test(n); }
  ]);
  m.type = findCol(H, [
    function(n){ return n === 'style'; },
    function(n){ return /style/.test(n); },
    function(n){ return /sub ?type/.test(n); },
    function(n){ return /^(type|property type|building type|dwelling type)$/.test(n); }
  ]);
  m.dom = findCol(H, [
    function(n){ return n === 'dom'; },
    function(n){ return /days on market/.test(n) && !/cumul/.test(n); },
    function(n){ return n === 'cdom' || /days on market/.test(n); },
    function(n){ return /\bdom\b/.test(n); }
  ]);
  m.soldDate = findCol(H, [ function(n){ return /date/.test(n) && /(sold|clos|sale)/.test(n); } ]);
  m.status = findCol(H, [ function(n){ return n === 'status' || n === 'st' || n === 'listing status'; }, function(n){ return /status/.test(n) && !/date/.test(n); } ]);
  return m;
}
function cleanNum(x){ var n = parseFloat(String(x == null ? '' : x).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? null : n; }
function impMsg(t, ok){ var m = $id('impMsg'); m.textContent = t; m.className = 'msg show' + (ok ? ' ok' : ''); }

function importText(text){
  var rows = parseTable(text);
  if (rows.length < 2) { impMsg('Nothing to import yet. Paste the exported rows with the header row on top.', false); return; }
  var head = rows[0], m = mapColumns(head), data = rows.slice(1);
  if (m.price < 0) {
    impMsg('No sold price column found, so nothing was imported.' + (m.listPrice >= 0 ? ' There is a list price column (“' + head[m.listPrice] + '”), but a snapshot is built from sold prices.' : '') +
      '\nColumns seen: ' + head.join(', ') + '\nAdd the Sold Price column to your Matrix export and try again, or type the comps below.', false);
    return;
  }
  var soldRe = /^(s|sld|sold|c|cls|closed)$/i, notSold = 0, noPrice = 0, oldest = null, out = [];
  var useStatus = m.status >= 0 && data.some(function(r){ return soldRe.test(String(r[m.status] || '').trim()); });
  data.forEach(function(r){
    if (useStatus && !soldRe.test(String(r[m.status] || '').trim())) { notSold++; return; }
    var price = cleanNum(r[m.price]);
    if (!(price > 0)) { noPrice++; return; }
    var street = m.street >= 0 ? String(r[m.street] || '').trim()
      : [m.stNum, m.stName, m.stSuffix].map(function(i){ return i >= 0 ? String(r[i] || '').trim() : ''; }).filter(Boolean).join(' ');
    var beds = m.beds >= 0 ? cleanNum(r[m.beds]) : null, dom = m.dom >= 0 ? cleanNum(r[m.dom]) : null;
    if (m.soldDate >= 0) { var t = Date.parse(String(r[m.soldDate] || '').trim()); if (!isNaN(t) && (oldest == null || t < oldest)) oldest = t; }
    out.push({ street: street, price: Math.round(price), beds: beds == null ? '' : beds, type: m.type >= 0 ? String(r[m.type] || '').trim() : '', dom: dom });
  });
  if (!out.length) { impMsg('The file was read, but no row had a sold price above zero. Nothing was imported.', false); return; }
  fillRows(out);
  var used = [['price', 'sold price'], ['street', 'street'], ['beds', 'beds'], ['type', 'type'], ['dom', 'days on market']]
    .map(function(p){ return m[p[0]] >= 0 ? '“' + head[m[p[0]]] + '” as ' + p[1] : null; }).filter(Boolean);
  if (m.street < 0 && m.stName >= 0) used.push('street number and name as street');
  var missing = [['beds', 'beds'], ['type', 'type'], ['dom', 'days on market']].filter(function(p){ return m[p[0]] < 0; }).map(function(p){ return p[1]; });
  if (m.street < 0 && m.stName < 0) missing.unshift('street');
  var lines = ['Imported ' + out.length + ' sold comp' + (out.length === 1 ? '' : 's') + '. Read ' + used.join(', ') + '.'];
  if (missing.length) lines.push('Not found in the export (left blank): ' + missing.join(', ') + '.');
  if (notSold) lines.push('Skipped ' + notSold + ' row' + (notSold === 1 ? '' : 's') + ' that ' + (notSold === 1 ? 'was' : 'were') + ' not marked sold.');
  if (noPrice) lines.push('Skipped ' + noPrice + ' row' + (noPrice === 1 ? '' : 's') + ' with no sold price.');
  monthsNote(oldest, lines);
  lines.push('Check the rows and the search radius before you send.');
  impMsg(lines.join('\n'), true);
}
function fillRows(out){ $id('rows').innerHTML = ''; out.forEach(addRow); calc(); }
function monthsNote(oldest, lines){
  if (oldest == null) return;
  var months = Math.max(1, Math.ceil((Date.now() - oldest) / (30.44 * 86400000)));
  if (months <= 36) { $id('cMonths').value = months; lines.push('Oldest sale is about ' + months + ' month' + (months === 1 ? '' : 's') + ' back, so “Months of sales” is set to ' + months + '.'); }
}

/* ---------- Matrix member full report (PDF, or its pasted text) ---------- */
var MON = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
function reportDate(str){ var m = /(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(str || ''); if (!m || MON[m[2].toLowerCase()] == null) return null; return new Date(+m[3], MON[m[2].toLowerCase()], +m[1]).getTime(); }
function field(chunk, label){
  // value of "Label: value" up to the end of that line, or to the next label sharing the line
  var m = new RegExp(label + ':[ \\t]*([^\\n]*)').exec(chunk); if (!m) return '';
  return m[1].replace(NEXT_LABEL, '').trim();
}
// Labels that sit in the report's right-hand column, on the same printed line as the value we want.
var NEXT_LABEL = /(?:^|\s+)(?:Foundation|Basement|Exterior Features|Exterior|Roof|Sewer|Services|Garage Type|Garage Details|Garage|Land Features|Status|MLS®? ?#|Year Built\/Desc|Sale Type|County|Sub-District|Total Finish SQFTG|Zoning|Possession|Exp Date|CDOM|Bathrooms|Waterfront Features|Waterfront YN|PCDS|Sign|Phone|Company):.*$/;
function looksLikeReport(text){ return /Sale Price:/i.test(text) && /MLS®?\s*#:/i.test(text) && /Days On Market:/i.test(text); }
function parseReport(text){
  text = String(text || '').replace(/\r/g, '').replace(/\u00a0/g, ' ');
  // One chunk per listing: each listing's first page opens with a "List Price ... MLS® #" line.
  var starts = [], re = /List Price:[^\n]*MLS®?\s*#:/gi, m;
  while ((m = re.exec(text))) starts.push(m.index);
  if (!starts.length) { re = /MLS®?\s*#:\s*[A-Z]{0,3}\d+/gi; while ((m = re.exec(text))) starts.push(m.index); }
  var out = [], notSold = 0, oldest = null, gaps = [];
  starts.forEach(function(at, i){
    var chunk = text.slice(at, i + 1 < starts.length ? starts[i + 1] : text.length);
    var status = field(chunk, 'Status');
    var pm = /Sale Price:\s*\$?\s*([\d,]+(?:\.\d+)?)/i.exec(chunk);
    var price = pm ? cleanNum(pm[1]) : null;
    if (!(price > 0) || (status && !/sold|closed/i.test(status))) { notSold++; return; }
    var street = field(chunk, 'Address');
    var city = field(chunk, 'Municipality').split(',')[0].trim();
    var bm = /Bedrooms:\s*(\d+)\s*(?:\\\s*(\d+))?/.exec(chunk);
    var beds = bm ? (+bm[1]) + (bm[2] ? +bm[2] : 0) : null;
    var dm = /Days On Market:\s*(\d+)/i.exec(chunk);
    var arch = field(chunk, 'Architectural Style'), level = field(chunk, 'Level Type');
    var type = arch || (/^1 level$/i.test(level) ? 'One-level home' : (level ? level + ' home' : ''));
    // Date the sale went firm. The member report prints it; the client report does not, but there
    // list date plus days on market lands on the same day. Closing date is the last resort.
    var closed = reportDate((/Firm \(Pending Sold\) Date\s*([^\n]*)/.exec(chunk) || [])[1]);
    if (closed == null && dm) { var listed = reportDate(field(chunk, 'List Date')); if (listed != null) closed = listed + (+dm[1]) * 86400000; }
    if (closed == null) closed = reportDate(field(chunk, 'Closed Date'));
    if (closed != null && (oldest == null || closed < oldest)) oldest = closed;
    var label = street || ((/MLS®?\s*#:\s*(\S+)/.exec(chunk) || [])[1] || 'a listing');
    var miss = []; if (!street) miss.push('address'); if (beds == null) miss.push('beds'); if (!dm) miss.push('days on market'); if (!type) miss.push('type');
    if (miss.length) gaps.push(label + ' (no ' + miss.join(', ') + ')');
    out.push({ street: street + (street && city ? ', ' + city : ''), price: Math.round(price), beds: beds == null ? '' : beds, type: type, dom: dm ? +dm[1] : null });
  });
  return { rows: out, notSold: notSold, oldest: oldest, gaps: gaps, found: starts.length };
}
function importReport(text, pages){
  var r = parseReport(text);
  if (!r.found) { impMsg('This does not look like a Matrix client or member full report: no “List Price … MLS® #” lines were found. Print the client full report to PDF and choose that file.', false); return; }
  if (!r.rows.length) { impMsg('Found ' + r.found + ' listing' + (r.found === 1 ? '' : 's') + ' in the report, but none had a sale price. Nothing was imported. Use sold listings for a snapshot.', false); return; }
  fillRows(r.rows);
  var lines = ['Imported ' + r.rows.length + ' sold comp' + (r.rows.length === 1 ? '' : 's') + ' from the report' + (pages ? ' (' + pages + ' pages)' : '') + '.'];
  if (r.notSold) lines.push('Skipped ' + r.notSold + ' listing' + (r.notSold === 1 ? '' : 's') + ' with no sale price.');
  if (r.gaps.length) lines.push('Left blank because the report did not show it: ' + r.gaps.join('; ') + '.');
  monthsNote(r.oldest, lines);
  lines.push('Check the rows and the search radius before you send.');
  impMsg(lines.join('\n'), true);
}
function pageText(items){
  // Rebuild reading order: group text by its height on the page, then left to right.
  var rows = [];
  items.forEach(function(it){
    if (!it.str || !it.str.trim()) return;
    var x = it.transform[4], y = it.transform[5], row = null;
    for (var i = 0; i < rows.length; i++) if (Math.abs(rows[i].y - y) <= 2.5) { row = rows[i]; break; }
    if (!row) { row = { y: y, parts: [] }; rows.push(row); }
    row.parts.push({ x: x, s: it.str });
  });
  rows.sort(function(a, b){ return b.y - a.y; });
  return rows.map(function(r){ r.parts.sort(function(a, b){ return a.x - b.x; }); return r.parts.map(function(p){ return p.s; }).join(' ').replace(/\s+/g, ' ').trim(); }).join('\n');
}
function importPdf(file){
  impMsg('Reading ' + file.name + '…', true);
  var lib;
  import('/assets/vendor/pdfjs/pdf.min.js').then(function(mod){
    lib = mod; lib.GlobalWorkerOptions.workerSrc = '/assets/vendor/pdfjs/pdf.worker.min.js';
    return file.arrayBuffer();
  }).then(function(buf){ return lib.getDocument({ data: buf }).promise; }).then(function(doc){
    var chain = Promise.resolve(), texts = [];
    for (var n = 1; n <= doc.numPages; n++) (function(n){
      chain = chain.then(function(){ return doc.getPage(n); }).then(function(pg){ return pg.getTextContent(); }).then(function(tc){ texts.push(pageText(tc.items)); });
    })(n);
    return chain.then(function(){ return { text: texts.join('\n'), pages: doc.numPages }; });
  }).then(function(r){
    if (r.text.replace(/\s/g, '').length < 40) { impMsg('This PDF has no readable text (it may have been saved as pictures). In Matrix, use Print and choose “Save as PDF” as the printer, then try again.', false); return; }
    importReport(r.text, r.pages);
  }).catch(function(e){ impMsg('That PDF could not be read (' + (e && e.message ? e.message : e) + '). You can still type the comps into the rows below.', false); });
}
function importPaste(){ var t = v('cPaste'); if (looksLikeReport(t)) importReport(t, 0); else importText(t); }
$id('cFile').addEventListener('change', function(){
  var f = this.files && this.files[0]; if (!f) return;
  if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') { importPdf(f); return; }
  if (/\.(xlsx?|xlsm)$/i.test(f.name)) { impMsg('That is an Excel workbook. In Excel choose File → Save As → CSV, then choose that file.', false); this.value = ''; return; }
  var r = new FileReader();
  r.onload = function(){ var t = String(r.result || ''); if (looksLikeReport(t)) importReport(t, 0); else importText(t); };
  r.onerror = function(){ impMsg('That file could not be read. Try copying the rows and pasting them instead.', false); };
  r.readAsText(f);
});

/* ---------- server calls ---------- */
function api(body){
  return fetch(location.pathname + '?key=' + encodeURIComponent(KEY), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function(r){ return r.text().then(function(t){ try { return JSON.parse(t); } catch (e) { return { error: r.status === 404 ? 'The tool key was not accepted. Reopen the composer with your key.' : 'Unexpected reply from the server (' + r.status + ').' }; } }); });
}
function payload(previewOnly){ return { key: KEY, previewOnly: previewOnly, firstName: v('cFirst'), email: v('cEmail'), address: v('cAddress'), radiusKm: v('cRadius'), months: v('cMonths'), activeCount: v('cActN'), activeMedian: v('cActM'), compDisplay: v('cMode'), comps: comps() }; }
function showMsg(t, ok){ var m = $id('msg'); m.textContent = t; m.className = 'msg show' + (ok ? ' ok' : ''); }
function preview(){
  api(payload(true)).then(function(j){
    if (j.error) { showMsg(j.error, false); return; }
    $id('pv').srcdoc = j.preview; showMsg('Preview updated. Range: $' + j.range.low.toLocaleString() + ' – $' + j.range.high.toLocaleString(), true);
  }).catch(function(e){ showMsg(String(e), false); });
}
function send(){
  if (!confirm('Send this snapshot to ' + v('cEmail') + '?')) return;
  var b = $id('sendBtn'); b.disabled = true;
  api(payload(false)).then(function(j){
    b.disabled = false;
    if (j.error) { showMsg(j.error, false); return; }
    showMsg('Sent to ' + v('cEmail') + ' and logged to Follow Up Boss.', true);
  }).catch(function(e){ b.disabled = false; showMsg(String(e), false); });
}
function lookup(){
  if (v('cAddress').trim().length < 6) { showMsg('Enter the property address first.', false); return; }
  var b = $id('lookBtn'); b.disabled = true; b.textContent = 'Looking…';
  api({ key: KEY, lookupActives: true, address: v('cAddress') }).then(function(j){
    b.disabled = false; b.textContent = 'Look up competition';
    if (j.error) { showMsg(j.error, false); return; }
    $id('cActN').value = j.count; $id('cActM').value = j.medianList ? Math.round(j.medianList) : '';
    showMsg('Competition filled in: ' + j.count + ' for sale within 2 km' + (j.medianList ? ', median asking $' + Math.round(j.medianList).toLocaleString() : '') + '.\nAddress matched on the map as: ' + j.matched + '\nIf that is the wrong place, clear the two boxes or correct them.', true);
  }).catch(function(e){ b.disabled = false; b.textContent = 'Look up competition'; showMsg(String(e), false); });
}

/* ---------- start-up: three empty rows, then anything the link carried ---------- */
for (var i = 0; i < 3; i++) addRow();
(function(){
  var p = new URLSearchParams(location.search), map = { first: 'cFirst', email: 'cEmail', address: 'cAddress' };
  Object.keys(map).forEach(function(k){ if (p.get(k)) $id(map[k]).value = p.get(k); });
  try { p.delete('key'); p.delete('via'); history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p.toString() : '')); } catch (e) {}
})();
calc();
</script></body></html>`;
