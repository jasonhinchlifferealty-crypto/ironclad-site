/* Ironclad — heat.js
   Metric-selectable heat field over the Pulse map. Colour is drawn only close to an
   actual home for sale: the REACH is a distance from the NEAREST home, so a town with
   fifty listings spreads no further than a single house does. Neighbouring homes merge
   into one smooth shape; inside it, nearby homes blend into a weighted value. The scale
   has four colour stops and the paint gets stronger toward the hot end, so the hottest
   areas are the first thing the eye finds; a lone home reads fainter than a cluster.
   Where nothing is listed, nothing is drawn. Inert unless listingsEnabled. */
(function () {
  "use strict";
  var C = window.IRONCLAD || {};
  var REACH_M = 850;         // colour extends at most this far (metres) from the nearest home…
  var REACH_MIN_PX = 16;     // …but never less than this on screen, so towns still read as patches at the region view
  var REACH_MAX_PX = 110;    // …and never more than this on screen, so the reach tapers as you zoom in past town level
  var BODY = 0.8;            // a lone home fills this fraction of the reach; neighbours close the gaps between them, up to the full reach
  var EDGE_START = 0.5;      // fraction of the reach where the fade-out begins
  var CONF_FULL = 2.2;       // effective listings for full solidity: one home alone reads a little fainter than a cluster
  var ALPHA_COOL = 0.42;     // paint strength at the cool end of the scale, strong enough to see over the base map…
  var ALPHA_HOT = 0.78;      // …and at the hot end, so the hottest areas are the first thing the eye finds
  var METRICS = {
    price: { label: "Price", legend: ["cheaper", "pricier"], v: function (l) { return l.price; },
             fmt: function (x) { return x >= 1e6 ? "$" + (x / 1e6).toFixed(1) + "M" : "$" + Math.round(x / 5000) * 5 + "K"; } },
    // Days listed is blended on a log scale: a handful of listings that have sat for a year would otherwise push everything else to one end.
    dom:   { label: "Days listed", legend: ["slower", "faster"], invert: true, v: function (l) { return l.dom == null ? null : Math.log(l.dom + 3); }, // fast-selling = hot
             fmt: function (x) { var d = Math.max(1, Math.round(Math.exp(x) - 3)); return d + (d === 1 ? " day" : " days"); } },
    count: { label: "Homes", legend: ["sparse", "dense"], v: null } // density itself
  };
  var state = { metric: null, map: null, data: null, canvas: null, raf: null };

  // Colour scale: straw, amber, Ironclad red, deep red
  var STOPS = [[0, 0xf0, 0xcf, 0x66], [0.35, 0xf5, 0x9e, 0x1f], [0.68, 0xEC, 0x30, 0x13], [1, 0x8f, 0x10, 0x05]];
  function ramp(t) {
    t = Math.max(0, Math.min(1, t));
    for (var i = 1; i < STOPS.length; i++) {
      if (t <= STOPS[i][0]) {
        var a = STOPS[i - 1], b = STOPS[i], f = (t - a[0]) / (b[0] - a[0]);
        return [Math.round(a[1] + (b[1] - a[1]) * f), Math.round(a[2] + (b[2] - a[2]) * f), Math.round(a[3] + (b[3] - a[3]) * f)];
      }
    }
    var z = STOPS[STOPS.length - 1]; return [z[1], z[2], z[3]];
  }

  function render() {
    var map = state.map; if (!map || !state.metric || !state.data || !state.canvas) return;
    var M = METRICS[state.metric];
    var size = map.getSize();
    var cv = state.canvas;
    state.tl = map.containerPointToLatLng([0, 0]);
    L.DomUtil.setPosition(cv, map.containerPointToLayerPoint([0, 0]));
    cv.width = size.x; cv.height = size.y;
    var ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, size.x, size.y);

    // How far colour may reach, in screen px at this zoom (a real distance, clamped both ways).
    var mPerPx = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / (256 * Math.pow(2, map.getZoom()));
    var REACH = Math.max(REACH_MIN_PX, Math.min(REACH_MAX_PX, REACH_M / mPerPx));
    var SIGMA = Math.max(10, REACH * 0.5);                    // blending width for the value itself: the same ground distance at every zoom
    var STEP = REACH < 14 ? 2 : REACH < 26 ? 3 : REACH < 90 ? 4 : 6;   // finer sampling when the patches are small
    var PAD = Math.max(REACH * 1.5, SIGMA * 3);               // neighbours that can influence a sample

    // project listings to container px; coarse-bucket for neighbour lookup
    var pts = [];
    state.data.forEach(function (l) {
      if (l.lat == null || l.lng == null || !l.price) return;
      if (l.kind && l.kind !== "home") return;   // land, commercial and multi-family keep their dots but never colour the field
      var v = M.v ? M.v(l) : 1;
      if (M.v && v == null) return;
      var p = map.latLngToContainerPoint([l.lat, l.lng]);
      if (p.x < -PAD || p.y < -PAD || p.x > size.x + PAD || p.y > size.y + PAD) return;
      pts.push({ x: p.x, y: p.y, v: v });
    });
    if (!pts.length) return;
    var CELL = PAD, buckets = {};
    pts.forEach(function (p) {
      var k = Math.floor(p.x / CELL) + ":" + Math.floor(p.y / CELL);
      (buckets[k] || (buckets[k] = [])).push(p);
    });
    function near(x, y) {
      var bx = Math.floor(x / CELL), by = Math.floor(y / CELL), out = [];
      for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
        var b = buckets[(bx + i) + ":" + (by + j)]; if (b) out.push.apply(out, b);
      }
      return out;
    }
    var inv2s2 = 1 / (2 * SIGMA * SIGMA), R2 = PAD * PAD, REACH2 = REACH * REACH, K = REACH * 0.15;
    var cols = Math.ceil(size.x / STEP), rows = Math.ceil(size.y / STEP);
    var val = new Float32Array(cols * rows), conf = new Float32Array(cols * rows), dmin = new Float32Array(cols * rows), dsoft = new Float32Array(cols * rows);
    for (var r = 0; r < rows; r++) {
      var y = r * STEP + STEP / 2;
      for (var c = 0; c < cols; c++) {
        var x = c * STEP + STEP / 2, ws = 0, wv = 0, se = 0, best = Infinity, nb = near(x, y);
        for (var n = 0; n < nb.length; n++) {
          var dx = nb[n].x - x, dy = nb[n].y - y, d2 = dx * dx + dy * dy;
          if (d2 > R2) continue;
          if (d2 < best) best = d2;
          var w = Math.exp(-d2 * inv2s2);
          ws += w; wv += w * nb[n].v;
          se += Math.exp(-Math.sqrt(d2) / K);                 // soft union: nearby homes merge into one smooth shape
        }
        var k2 = r * cols + c;
        dmin[k2] = best;
        dsoft[k2] = se > 0 ? -K * Math.log(se) : Infinity;
        conf[k2] = ws;
        val[k2] = ws > 0 ? wv / ws : 0;
      }
    }
    // normalize: percentile band over the painted samples (density normalizes on conf itself)
    var samples = [];
    var BODY_PX = REACH * BODY;
    for (var i2 = 0; i2 < val.length; i2++) if (dmin[i2] <= REACH2 && dsoft[i2] <= BODY_PX) samples.push(M.v ? val[i2] : conf[i2]);
    if (!samples.length) return;
    samples.sort(function (a, b) { return a - b; });
    var lo = samples[Math.floor(samples.length * 0.05)], hi = samples[Math.floor(samples.length * 0.95)] || samples[samples.length - 1];
    if (hi === lo) hi = lo + 1;
    var off = document.createElement("canvas"); off.width = cols; off.height = rows;
    var octx = off.getContext("2d"), img = octx.createImageData(cols, rows);
    var e0 = REACH * EDGE_START, eSpan = BODY_PX - e0, c0 = REACH * 0.88, cSpan = REACH - c0;
    var closeFade = Math.max(0.7, Math.min(1, 64 / REACH));    // zoomed right in, the patches are large: paint them lighter so street names stay readable
    for (var i3 = 0; i3 < val.length; i3++) {
      if (dmin[i3] > REACH2 || dsoft[i3] > BODY_PX) continue;  // outside the shape, or further than the reach from every home: leave the map bare
      var cf = conf[i3], d = Math.max(0, dsoft[i3]), dn = Math.sqrt(dmin[i3]);
      var t = ((M.v ? val[i3] : cf) - lo) / (hi - lo);
      if (M.invert) t = 1 - t;
      var rgb = ramp(t);
      var u = d <= e0 ? 0 : (d - e0) / eSpan, edge = 1 - u * u * (3 - 2 * u);   // smooth fade toward the edge of the shape
      if (dn > c0) { var u2 = (dn - c0) / cSpan; edge *= 1 - u2 * u2 * (3 - 2 * u2); }   // and a hard stop at the reach itself
      var tc = Math.max(0, Math.min(1, t));
      var a = edge * (0.62 + 0.38 * Math.min(1, cf / CONF_FULL)) * (ALPHA_COOL + (ALPHA_HOT - ALPHA_COOL) * tc) * closeFade;
      img.data[i3 * 4] = rgb[0]; img.data[i3 * 4 + 1] = rgb[1]; img.data[i3 * 4 + 2] = rgb[2];
      img.data[i3 * 4 + 3] = Math.round(a * 255);
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.drawImage(off, 0, 0, size.x, size.y);
    // No polygon stencil: the reach alone shapes the field, so edges follow listings, not drawn boxes.
    var lg = document.getElementById("heatLegend");
    if (lg) {
      // The scale is set by what is on screen, so the legend says what its two ends stand for in this view.
      var coolV = M.invert ? hi : lo, hotV = M.invert ? lo : hi;
      lg.hidden = false;
      document.getElementById("heatLegendLo").textContent = M.legend[0] + (M.fmt ? " " + M.fmt(coolV) : "");
      document.getElementById("heatLegendHi").textContent = (M.fmt ? M.fmt(hotV) + " " : "") + M.legend[1];
    }
    window.__heatDbg = { pts: pts.length, cols: cols, rows: rows, confident: samples.length, reachPx: REACH, mPerPx: mPerPx };
  }
  function scheduleRender() { if (state.raf) cancelAnimationFrame(state.raf); state.raf = requestAnimationFrame(render); }
  function clearField() {
    if (state.canvas) { var ctx = state.canvas.getContext("2d"); ctx.clearRect(0, 0, state.canvas.width, state.canvas.height); }
    var lg = document.getElementById("heatLegend"); if (lg) lg.hidden = true;
  }

  // ---- Always-on listing dots: every cached listing as a small ink square. ----
  var dots = { canvas: null };
  function renderDots() {
    var map = state.map; if (!map || !dots.canvas || !state.data) return;
    var size = map.getSize(), cv = dots.canvas;
    dots.tl = map.containerPointToLatLng([0, 0]);
    L.DomUtil.setPosition(cv, map.containerPointToLayerPoint([0, 0]));
    cv.width = size.x; cv.height = size.y;
    var ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, size.x, size.y);
    var z = map.getZoom();
    var d = z >= 13 ? 9 : z >= 12 ? 7 : z >= 10.5 ? 5 : 4; // dot size grows as you approach
    var n = 0;
    dots.hit = [];
    var K = window.IroncladKinds;
    state.data.forEach(function (l) {
      if (l.lat == null || l.lng == null) return;
      if (K && !K.shows(l)) return;                               // only the kinds switched on in the "Show" chips
      var p = map.latLngToContainerPoint([l.lat, l.lng]);
      if (p.x < -10 || p.y < -10 || p.x > size.x + 10 || p.y > size.y + 10) return;
      var x = Math.round(p.x), y = Math.round(p.y), h = Math.floor(d / 2);
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - h - 1, y - h - 1, d + 2, d + 2);         // white ring — same species as the pins
      ctx.fillStyle = "#EC3013";
      ctx.fillRect(x - h, y - h, d, d);                          // Ironclad red
      if (l.kind && l.kind !== "home") {                          // land, commercial, multi-family: hollow, so a $40K lot never reads as a $40K house
        var inset = d >= 7 ? 2 : 1;
        ctx.fillStyle = "#fff";
        ctx.fillRect(x - h + inset, y - h + inset, d - inset * 2, d - inset * 2);
      }
      dots.hit.push({ x: x, y: y, l: l });
      n++;
    });
    window.__dotsDbg = { drawn: n, size: d };
  }
  window.IroncladHeat = {
    attach: function (map) {
      if (!C.listingsEnabled || !window.L) return;
      state.map = map;
      map.createPane("dotsPane");
      var dp = map.getPane("dotsPane");
      dp.style.zIndex = 450; // above area fills, below markers — dots stay visible everywhere
      dp.style.pointerEvents = "none";
      dots.canvas = document.createElement("canvas");
      dots.canvas.style.position = "absolute";
      dp.appendChild(dots.canvas);
      map.whenReady(function () { ensureData().then(renderDots); });
      map.on("click", function (e) {
        if (!dots.hit || !dots.hit.length) return;
        var p = e.containerPoint, best = null, bd = 14 * 14;
        dots.hit.forEach(function (h) {
          var dx = h.x - p.x, dy = h.y - p.y, dd = dx * dx + dy * dy;
          if (dd < bd) { bd = dd; best = h; }
        });
        if (!best) return;
        var l = best.l;
        if (window.IroncladListings && window.IroncladListings.showCard) {
          window.IroncladListings.showCard(map, l, window.IroncladKinds ? window.IroncladKinds.visible(state.data) : state.data);
          return;
        }
        var img = l.images && l.images.length ? '<img src="' + (C.listingImageBase || "https://cdn.repliers.io/") + l.images[0] + '?class=small" alt="" style="width:100%;height:110px;object-fit:cover;display:block">' : "";
        var addr = l.addressOk && l.street ? l.street + ", " + l.city : (l.type || "Home") + " in " + (l.city || "the Valley") + " — address on request";
        L.popup({ maxWidth: 240 }).setLatLng([l.lat, l.lng]).setContent('<div style="min-width:200px">' + img + '<div style="padding:10px 12px"><div style="font-weight:800;font-size:17px">$' + Math.round(l.price).toLocaleString("en-CA") + '</div><div style="font-weight:600;font-size:13px;margin-top:2px">' + addr + '</div></div></div>').openOn(map);
      });
      map.createPane("heatPane");
      var pane = map.getPane("heatPane");
      pane.style.zIndex = 350;
      pane.style.pointerEvents = "none";
      var cv = document.createElement("canvas");
      cv.style.position = "absolute";
      pane.appendChild(cv);
      state.canvas = cv;
      var ctl = document.createElement("div");
      ctl.className = "heat-ctl";
      ctl.innerHTML = '<span class="heat-ctl-label">Heat</span>' +
        '<button data-hm="" class="on">Off</button>' +
        Object.keys(METRICS).map(function (k) { return '<button data-hm="' + k + '">' + METRICS[k].label + '</button>'; }).join('') +
        '<span class="heat-legend" id="heatLegend" hidden><span id="heatLegendLo"></span><i style="width:72px;background:linear-gradient(to right,' + STOPS.map(function (p) { return 'rgb(' + p[1] + ',' + p[2] + ',' + p[3] + ') ' + Math.round(p[0] * 100) + '%'; }).join(',') + ')"></i><span id="heatLegendHi"></span></span>';
      document.querySelector(".pulse-map").appendChild(ctl);
      // "Show" chips: Homes by default; Multi-family, Land and Commercial add their dots when clicked.
      var kindRow = document.createElement("div");
      kindRow.className = "kind-row";
      ctl.appendChild(kindRow);
      ensureData().then(function () {
        var K = window.IroncladKinds; if (!K) return;
        function drawChips() { kindRow.innerHTML = '<span class="heat-ctl-label">Show</span>' + K.chipsHTML(state.data); }
        drawChips();
        K.onChange(function () { drawChips(); renderDots(); });
        renderDots();
      });
      ctl.addEventListener("click", function (e) {
        var b = e.target.closest("button[data-hm]"); if (!b) return;
        ctl.querySelectorAll("button[data-hm]").forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        var m = b.getAttribute("data-hm");
        state.metric = m || null;
        if (window.IroncladHeatMode) window.IroncladHeatMode(!!state.metric);
        if (!m) { clearField(); return; }
        ensureData().then(scheduleRender);
      });
      // Canvases are positioned in LAYER coordinates at draw time and ride the map pane
      // during pans/zooms exactly like tiles; redraw snaps them at moveend. Repositioning
      // mid-move glued them to the screen and made the map slide under the dots — the bug.
      map.on("moveend zoomend resize", function () { renderDots(); if (state.metric) scheduleRender(); });
      map.on("zoomanim", function (e) {
        if (!map._latLngToNewLayerPoint) return; // older builds: keep snap behaviour
        var scale = map.getZoomScale(e.zoom);
        if (dots.canvas && dots.tl) L.DomUtil.setTransform(dots.canvas, map._latLngToNewLayerPoint(dots.tl, e.zoom, e.center), scale);
        if (state.metric && state.canvas && state.tl) L.DomUtil.setTransform(state.canvas, map._latLngToNewLayerPoint(state.tl, e.zoom, e.center), scale);
      });
    }
  };
  function ensureData() {
    if (state.data && state.rings) return Promise.resolve();
    return Promise.all([
      fetch("/api/listings").then(function (r) { return r.json(); }).catch(function () { return { listings: [] }; }),
      fetch("/data/areas.geojson").then(function (r) { return r.json(); }).catch(function () { return { features: [] }; })
    ]).then(function (res) {
      state.data = res[0].listings || [];
      state.rings = [];
      (res[1].features || []).forEach(function (f) {
        var g = f.geometry; if (!g) return;
        var polys = g.type === "Polygon" ? [g.coordinates] : (g.type === "MultiPolygon" ? g.coordinates : []);
        polys.forEach(function (p) { if (p[0]) state.rings.push(p[0]); });
      });
    });
  }
})();
