/**
 * Razor-sharp High-DPI Canvas charting module (zero external bloat).
 * Theme-aware, responsive, interactive hover crosshairs & click-to-drill-down.
 */

function getCss(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function setupCanvas(canvas) {
  const rect = canvas.parentElement.getBoundingClientRect();
  const w = Math.max(200, Math.floor(rect.width));
  const h = Math.max(120, Math.floor(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function niceTicks(min, max, count = 4) {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  const rawStep = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let step;
  if (norm < 1.5) step = 1 * mag;
  else if (norm < 3.5) step = 2 * mag;
  else if (norm < 7.5) step = 5 * mag;
  else step = 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step * 0.001; v += step) ticks.push(Number(v.toFixed(6)));
  return { lo, hi, ticks };
}

function fmtShortDate(iso) {
  const [y, m, d] = iso.split('-');
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return `${mo} ${Number(d)}`;
}

/* ── 1. Multi-Series Daily Time-Series Chart ───────────────────────────────── */
export function createTimeSeriesChart(canvas, { onHover, onLeave, onClick, tooltip }) {
  let state = { rows: [], metric: 'pressure', hoverIdx: -1 };

  const seriesConfig = {
    pressure: {
      unit: 'bar',
      lines: [
        { key: 'tp3_mean', label: 'TP3 Mean', color: () => getCss('--accent'), width: 2.2, area: true },
        { key: 'tp2_mean', label: 'TP2 Mean', color: () => '#6366f1', width: 1.7 },
        { key: 'tp3_min', label: 'TP3 Min', color: () => getCss('--critical'), width: 1.2, dash: [4, 4] },
      ],
      refLine: { y: 7.0, label: 'LPS threshold (7.0 bar)', color: () => getCss('--critical') },
    },
    oil: {
      unit: '°C',
      lines: [
        { key: 'oil_max', label: 'Oil Peak', color: () => getCss('--critical'), width: 1.8, area: true },
        { key: 'oil_mean', label: 'Oil Mean', color: () => getCss('--amber'), width: 2.2 },
      ],
      refLine: { y: 75.0, label: 'Thermal stress (75°C)', color: () => getCss('--amber') },
    },
    dv: {
      unit: 'bar',
      lines: [
        { key: 'dv_mean', label: 'DV Mean', color: () => getCss('--amber'), width: 2.2, area: true },
        { key: 'dv_max', label: 'DV Peak', color: () => getCss('--critical'), width: 1.4, dash: [3, 3] },
      ],
      refLine: { y: 0.5, label: 'Leak signature (0.5 bar)', color: () => getCss('--amber') },
    },
    load: {
      unit: '%',
      lines: [
        { key: 'load_pct', label: 'Load Duty (%)', color: () => getCss('--accent'), width: 2.2, area: true },
      ],
    },
    health: {
      unit: '/100',
      lines: [
        { key: 'health', label: 'Health Score', color: () => getCss('--nominal'), width: 2.3, area: true },
      ],
      refLine: { y: 75, label: 'Nominal floor (75)', color: () => getCss('--nominal') },
    },
  };

  function draw() {
    const { ctx, w, h } = setupCanvas(canvas);
    const { rows, metric, hoverIdx } = state;
    if (!rows.length) return;

    const cfg = seriesConfig[metric];
    const pad = { l: 48, r: 16, t: 16, b: 28 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    // Determine Y domain
    let ymin = Infinity;
    let ymax = -Infinity;
    for (const ln of cfg.lines) {
      for (const r of rows) {
        const v = r[ln.key];
        if (v < ymin) ymin = v;
        if (v > ymax) ymax = v;
      }
    }
    if (cfg.refLine) {
      ymin = Math.min(ymin, cfg.refLine.y);
      ymax = Math.max(ymax, cfg.refLine.y);
    }
    if (metric === 'health') { ymin = 0; ymax = 100; }
    if (metric === 'load') { ymin = 0; ymax = Math.max(100, ymax); }
    const { lo, hi, ticks } = niceTicks(ymin, ymax, 4);
    const xOf = (i) => pad.l + (rows.length === 1 ? pw / 2 : (i / (rows.length - 1)) * pw);
    const yOf = (v) => pad.t + ph - ((v - lo) / (hi - lo)) * ph;

    // Horizontal grid
    ctx.strokeStyle = getCss('--grid-line');
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${getCss('--font-mono')}`;
    ctx.fillStyle = getCss('--ink-3');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of ticks) {
      const y = Math.round(yOf(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(Math.abs(t) >= 10 ? t.toFixed(0) : t.toFixed(1), pad.l - 8, y);
    }

    // Reference threshold line
    if (cfg.refLine) {
      const ry = yOf(cfg.refLine.y);
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = cfg.refLine.color();
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(pad.l, ry);
      ctx.lineTo(w - pad.r, ry);
      ctx.stroke();
      ctx.restore();
      ctx.font = `600 10px ${getCss('--font-mono')}`;
      ctx.fillStyle = cfg.refLine.color();
      ctx.textAlign = 'left';
      ctx.fillText(cfg.refLine.label, pad.l + 6, Math.max(pad.t + 8, ry - 9));
    }

    // X-axis date ticks
    const stepX = Math.max(1, Math.floor(rows.length / 7));
    ctx.fillStyle = getCss('--ink-3');
    ctx.font = `500 10.5px ${getCss('--font-mono')}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < rows.length; i += stepX) {
      const x = xOf(i);
      ctx.fillText(fmtShortDate(rows[i].date), x, h - pad.b + 9);
    }

    // Series area + strokes
    for (const ln of cfg.lines) {
      const col = ln.color();
      if (ln.area) {
        ctx.save();
        const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
        grad.addColorStop(0, col);
        grad.addColorStop(1, col);
        ctx.globalAlpha = 0.14;
        ctx.beginPath();
        rows.forEach((r, i) => {
          const x = xOf(i);
          const y = yOf(r[ln.key]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.lineTo(xOf(rows.length - 1), pad.t + ph);
        ctx.lineTo(xOf(0), pad.t + ph);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = ln.width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (ln.dash) ctx.setLineDash(ln.dash);
      ctx.beginPath();
      rows.forEach((r, i) => {
        const x = xOf(i);
        const y = yOf(r[ln.key]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Subtle LPS critical pins along bottom for pressure/health views
    if (metric === 'pressure' || metric === 'health') {
      const crit = getCss('--critical');
      rows.forEach((r, i) => {
        if (r.lps_cnt >= 100) {
          const x = xOf(i);
          ctx.fillStyle = crit;
          ctx.globalAlpha = 0.72;
          ctx.beginPath();
          ctx.arc(x, pad.t + ph - 3, 2.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      });
    }

    // Hover crosshair + dots
    if (hoverIdx >= 0 && hoverIdx < rows.length) {
      const x = xOf(hoverIdx);
      ctx.save();
      ctx.strokeStyle = getCss('--crosshair');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.restore();

      for (const ln of cfg.lines) {
        const y = yOf(rows[hoverIdx][ln.key]);
        ctx.fillStyle = getCss('--surface');
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = ln.color();
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    state._pad = pad;
    state._pw = pw;
  }

  function idxFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const { _pad, _pw, rows } = state;
    if (!_pad || !rows.length) return -1;
    const ratio = (mx - _pad.l) / _pw;
    if (ratio < -0.02 || ratio > 1.02) return -1;
    return Math.max(0, Math.min(rows.length - 1, Math.round(ratio * (rows.length - 1))));
  }

  canvas.addEventListener('pointermove', (e) => {
    const idx = idxFromEvent(e);
    if (idx < 0) {
      if (state.hoverIdx !== -1) {
        state.hoverIdx = -1;
        draw();
      }
      tooltip.hide();
      if (onLeave) onLeave();
      return;
    }
    state.hoverIdx = idx;
    draw();
    const r = state.rows[idx];
    const cfg = seriesConfig[state.metric];
    const extra = state.metric === 'load'
      ? [{ label: 'Motor Mean', val: `${r.motor_mean.toFixed(2)} A`, color: getCss('--nominal') }]
      : state.metric === 'pressure'
        ? [{ label: 'LPS Hits', val: `${r.lps_cnt}`, color: getCss('--critical') }]
        : [{ label: 'Health', val: `${r.health.toFixed(1)}/100`, color: getCss('--nominal') }];
    tooltip.show(e.clientX, e.clientY, r.date, [
      ...cfg.lines.map((ln) => ({ label: ln.label, val: `${Number(r[ln.key]).toFixed(2)} ${cfg.unit}`, color: ln.color() })),
      ...extra,
    ], 'Click to inspect 1-minute telemetry');
    if (onHover) onHover(r);
  });

  canvas.addEventListener('pointerleave', () => {
    state.hoverIdx = -1;
    draw();
    tooltip.hide();
    if (onLeave) onLeave();
  });

  canvas.addEventListener('click', (e) => {
    const idx = idxFromEvent(e);
    if (idx >= 0 && onClick) onClick(state.rows[idx]);
  });

  return {
    update(rows, metric) {
      state.rows = rows || [];
      if (metric) state.metric = metric;
      draw();
    },
    redraw: draw,
    getLegend(metric = state.metric) {
      return seriesConfig[metric].lines.map((l) => ({ label: l.label, color: l.color() }));
    },
  };
}

/* ── 2. Histogram Chart ────────────────────────────────────────────────────── */
export function renderHistogram(canvas, hist, stats, unit) {
  const { ctx, w, h } = setupCanvas(canvas);
  if (!hist || !hist.counts.length) return;
  const pad = { l: 46, r: 16, t: 18, b: 28 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  const maxC = Math.max(...hist.counts, 1);
  const bw = pw / hist.counts.length;
  const accent = getCss('--accent');

  // Grid
  ctx.strokeStyle = getCss('--grid-line');
  ctx.lineWidth = 1;
  [0, 0.5, 1].forEach((f) => {
    const y = Math.round(pad.t + ph * (1 - f)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.fillStyle = getCss('--ink-3');
    ctx.font = `500 10px ${getCss('--font-mono')}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const val = maxC * f;
    ctx.fillText(val >= 1000 ? `${(val / 1000).toFixed(0)}k` : `${Math.round(val)}`, pad.l - 7, y);
  });

  // Bars
  hist.counts.forEach((c, i) => {
    const bh = (c / maxC) * ph;
    const x = pad.l + i * bw + 1;
    const y = pad.t + ph - bh;
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.78;
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(1, bw - 2), bh, [3, 3, 0, 0]);
    ctx.fill();
  });
  ctx.globalAlpha = 1;

  // Percentile ticks
  const lo = hist.edges[0];
  const hi = hist.edges[hist.edges.length - 1];
  const xVal = (v) => pad.l + Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1))) * pw;

  if (stats) {
    const mx = xVal(stats.p50);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = getCss('--amber');
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(mx, pad.t);
    ctx.lineTo(mx, pad.t + ph);
    ctx.stroke();
    ctx.restore();
    ctx.font = `700 10px ${getCss('--font-mono')}`;
    ctx.fillStyle = getCss('--amber');
    ctx.textAlign = mx > w * 0.7 ? 'right' : 'left';
    ctx.fillText(`P50: ${stats.p50.toFixed(2)} ${unit}`, mx + (mx > w * 0.7 ? -5 : 5), pad.t + 8);
  }

  // X ticks
  ctx.fillStyle = getCss('--ink-3');
  ctx.font = `500 10px ${getCss('--font-mono')}`;
  ctx.textBaseline = 'top';
  [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
    const v = lo + (hi - lo) * f;
    ctx.textAlign = f === 0 ? 'left' : f === 1 ? 'right' : 'center';
    ctx.fillText(v.toFixed(1), pad.l + pw * f, h - pad.b + 8);
  });
}

/* ── 3. Interactive Stratified Scatter Cloud ───────────────────────────────── */
export function createScatterChart(canvas, tooltip) {
  let state = { pts: [], xKey: 'tp2', yKey: 'h1' };

  function draw() {
    const { ctx, w, h } = setupCanvas(canvas);
    const { pts, xKey, yKey } = state;
    if (!pts.length) return;
    const pad = { l: 44, r: 16, t: 14, b: 28 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xs = pts.map((p) => p[xKey]);
    const ys = pts.map((p) => p[yKey]);
    const xT = niceTicks(Math.min(...xs), Math.max(...xs), 4);
    const yT = niceTicks(Math.min(...ys), Math.max(...ys), 4);
    const xOf = (v) => pad.l + ((v - xT.lo) / (xT.hi - xT.lo)) * pw;
    const yOf = (v) => pad.t + ph - ((v - yT.lo) / (yT.hi - yT.lo)) * ph;

    ctx.strokeStyle = getCss('--grid-line');
    ctx.lineWidth = 1;
    ctx.font = `500 10px ${getCss('--font-mono')}`;
    ctx.fillStyle = getCss('--ink-3');

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yT.ticks) {
      const y = Math.round(yOf(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(t.toFixed(1), pad.l - 7, y);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const t of xT.ticks) {
      const x = xOf(t);
      ctx.fillText(t.toFixed(1), x, h - pad.b + 8);
    }

    const colMap = {
      nominal: getCss('--accent'),
      leak: getCss('--amber'),
      thermal: '#f97316',
      lps: getCss('--critical'),
    };

    const drawOrder = ['nominal', 'thermal', 'leak', 'lps'];
    const coords = [];
    for (const st of drawOrder) {
      ctx.fillStyle = colMap[st];
      ctx.globalAlpha = st === 'nominal' ? 0.42 : 0.78;
      for (const p of pts) {
        if (p.st !== st) continue;
        const cx = xOf(p[xKey]);
        const cy = yOf(p[yKey]);
        ctx.beginPath();
        ctx.arc(cx, cy, st === 'nominal' ? 2.4 : 3.2, 0, Math.PI * 2);
        ctx.fill();
        coords.push({ cx, cy, p });
      }
    }
    ctx.globalAlpha = 1;
    state._coords = coords;
  }

  canvas.addEventListener('pointermove', (e) => {
    const coords = state._coords || [];
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    let best = null;
    let bestD = 144;
    for (const c of coords) {
      const d = (c.cx - mx) ** 2 + (c.cy - my) ** 2;
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best) {
      tooltip.hide();
      return;
    }
    const p = best.p;
    tooltip.show(e.clientX, e.clientY, `${p.t} (${p.st.toUpperCase()})`, [
      { label: state.xKey.toUpperCase(), val: `${p[state.xKey]}`, color: getCss('--accent') },
      { label: state.yKey.toUpperCase(), val: `${p[state.yKey]}`, color: getCss('--amber') },
      { label: 'TP3', val: `${p.tp3} bar`, color: getCss('--nominal') },
      { label: 'Oil', val: `${p.oil} °C`, color: '#f97316' },
    ]);
  });
  canvas.addEventListener('pointerleave', () => tooltip.hide());

  return {
    update(pts, xKey, yKey) {
      if (pts) state.pts = pts;
      if (xKey) state.xKey = xKey;
      if (yKey) state.yKey = yKey;
      draw();
    },
    redraw: draw,
  };
}

/* ── 4. 24-Hour Diurnal Dual-Axis Chart ────────────────────────────────────── */
export function renderDiurnalChart(canvas, hourly) {
  const { ctx, w, h } = setupCanvas(canvas);
  if (!hourly || !hourly.length) return;
  const pad = { l: 42, r: 42, t: 16, b: 26 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  const maxLps = Math.max(...hourly.map((r) => r.lps_cnt), 1);
  const bw = pw / 24;
  const xOf = (hr) => pad.l + hr * bw + bw / 2;

  // LPS subtle background bars
  ctx.fillStyle = getCss('--critical');
  ctx.globalAlpha = 0.2;
  hourly.forEach((r) => {
    const bh = (r.lps_cnt / maxLps) * ph * 0.65;
    ctx.beginPath();
    ctx.roundRect(pad.l + r.hour * bw + 3, pad.t + ph - bh, Math.max(2, bw - 6), bh, [3, 3, 0, 0]);
    ctx.fill();
  });
  ctx.globalAlpha = 1;

  // Load % axis (12..22%)
  const lT = niceTicks(Math.min(...hourly.map((r) => r.load_pct)) - 1, Math.max(...hourly.map((r) => r.load_pct)) + 1, 3);
  const yLoad = (v) => pad.t + ph - ((v - lT.lo) / (lT.hi - lT.lo)) * ph;

  // Oil axis
  const oT = niceTicks(Math.min(...hourly.map((r) => r.oil_mean)) - 0.5, Math.max(...hourly.map((r) => r.oil_mean)) + 0.5, 3);
  const yOil = (v) => pad.t + ph - ((v - oT.lo) / (oT.hi - oT.lo)) * ph;

  ctx.strokeStyle = getCss('--grid-line');
  ctx.font = `500 10px ${getCss('--font-mono')}`;
  lT.ticks.forEach((t) => {
    const y = Math.round(yLoad(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.fillStyle = getCss('--accent');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${t.toFixed(0)}%`, pad.l - 6, y);
  });

  oT.ticks.forEach((t) => {
    ctx.fillStyle = getCss('--amber');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${t.toFixed(0)}°`, w - pad.r + 6, yOil(t));
  });

  // Load curve
  ctx.strokeStyle = getCss('--accent');
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  hourly.forEach((r, i) => (i === 0 ? ctx.moveTo(xOf(r.hour), yLoad(r.load_pct)) : ctx.lineTo(xOf(r.hour), yLoad(r.load_pct))));
  ctx.stroke();

  // Oil curve
  ctx.strokeStyle = getCss('--amber');
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  hourly.forEach((r, i) => (i === 0 ? ctx.moveTo(xOf(r.hour), yOil(r.oil_mean)) : ctx.lineTo(xOf(r.hour), yOil(r.oil_mean))));
  ctx.stroke();

  // X hours
  ctx.fillStyle = getCss('--ink-3');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  [0, 3, 6, 9, 12, 15, 18, 21, 23].forEach((hr) => {
    ctx.fillText(`${String(hr).padStart(2, '0')}h`, xOf(hr), h - pad.b + 7);
  });
}

/* ── 5. 7×24 Day-of-Week × Hour Heatmap ───────────────────────────────────── */
export function renderHeatmap(canvas, dowHour, metric, tooltip) {
  const { ctx, w, h } = setupCanvas(canvas);
  if (!dowHour || !dowHour.length) return;
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const pad = { l: 42, r: 12, t: 8, b: 24 };
  const cw = (w - pad.l - pad.r) / 24;
  const ch = (h - pad.t - pad.b) / 7;

  const vals = dowHour.map((d) => d[metric]);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

  const cells = [];
  for (const d of dowHour) {
    const t = (d[metric] - lo) / (hi - lo || 1);
    let col;
    if (metric === 'lps_cnt') {
      col = `rgba(220, 38, 38, ${0.08 + t * 0.85})`;
    } else if (metric === 'oil_mean') {
      col = `rgba(217, 119, 6, ${0.09 + t * 0.85})`;
    } else {
      col = isDark
        ? `rgba(56, 189, 248, ${0.09 + t * 0.82})`
        : `rgba(2, 132, 199, ${0.08 + t * 0.84})`;
    }
    const x = pad.l + d.hour * cw + 1.5;
    const y = pad.t + d.dow * ch + 1.5;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(2, cw - 3), Math.max(2, ch - 3), 4);
    ctx.fill();
    cells.push({ x, y, w: cw - 3, h: ch - 3, d });
  }

  ctx.fillStyle = getCss('--ink-3');
  ctx.font = `600 10.5px ${getCss('--font-mono')}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  days.forEach((lbl, i) => ctx.fillText(lbl, pad.l - 8, pad.t + i * ch + ch / 2));

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let hr = 0; hr < 24; hr += 2) {
    ctx.fillText(String(hr).padStart(2, '0'), pad.l + hr * cw + cw / 2, h - pad.b + 6);
  }

  canvas.onpointermove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = cells.find((c) => mx >= c.x && mx <= c.x + c.w && my >= c.y && my <= c.y + c.h);
    if (!hit) { tooltip.hide(); return; }
    const d = hit.d;
    tooltip.show(e.clientX, e.clientY, `${days[d.dow]} · ${String(d.hour).padStart(2, '0')}:00`, [
      { label: 'Load Duty', val: `${d.load_pct.toFixed(1)}%`, color: getCss('--accent') },
      { label: 'Oil Mean', val: `${d.oil_mean.toFixed(1)} °C`, color: getCss('--amber') },
      { label: 'LPS Hits', val: `${d.lps_cnt}`, color: getCss('--critical') },
    ]);
  };
  canvas.onpointerleave = () => tooltip.hide();
}

/* ── 6. 1-Minute Resolution Drill-Down Multi-Line Chart ────────────────────── */
export function renderDrillChart(canvas, points, lines, { markersKey } = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  if (!points || !points.length) return;
  const pad = { l: 44, r: 14, t: 12, b: 24 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  let lo = Infinity;
  let hi = -Infinity;
  lines.forEach((ln) => {
    points.forEach((p) => {
      const v = p[ln.key];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    });
  });
  const ticksObj = niceTicks(lo, hi, 3);
  const xOf = (i) => pad.l + (points.length === 1 ? pw / 2 : (i / (points.length - 1)) * pw);
  const yOf = (v) => pad.t + ph - ((v - ticksObj.lo) / (ticksObj.hi - ticksObj.lo)) * ph;

  ctx.strokeStyle = getCss('--grid-line');
  ctx.lineWidth = 1;
  ctx.font = `500 10px ${getCss('--font-mono')}`;
  ctx.fillStyle = getCss('--ink-3');
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ticksObj.ticks.forEach((t) => {
    const y = Math.round(yOf(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
    ctx.fillText(t.toFixed(1), pad.l - 6, y);
  });

  if (markersKey) {
    ctx.fillStyle = getCss('--critical');
    ctx.globalAlpha = 0.22;
    points.forEach((p, i) => {
      if (p[markersKey] === 1) {
        ctx.fillRect(xOf(i) - 1, pad.t, 2.5, ph);
      }
    });
    ctx.globalAlpha = 1;
  }

  lines.forEach((ln) => {
    ctx.strokeStyle = ln.color;
    ctx.lineWidth = 1.9;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    points.forEach((p, i) => {
      const x = xOf(i);
      const y = yOf(p[ln.key]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });

  // Start / Mid / End labels
  ctx.fillStyle = getCss('--ink-3');
  ctx.textBaseline = 'top';
  [0, Math.floor((points.length - 1) / 2), points.length - 1].forEach((i, pos) => {
    ctx.textAlign = pos === 0 ? 'left' : pos === 2 ? 'right' : 'center';
    ctx.fillText(points[i].ts.slice(11, 16), xOf(i), h - pad.b + 6);
  });
}
