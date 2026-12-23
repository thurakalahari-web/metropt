/**
 * MetroPT-3 Air Production Unit Dashboard — Main Application Controller
 */
import { APUDigitalTwin } from '/static/js/twin3d.js';
import {
  createTimeSeriesChart,
  renderHistogram,
  createScatterChart,
  renderDiurnalChart,
  renderHeatmap,
  renderDrillChart,
} from '/static/js/charts.js';

const MONTH_NAMES = {
  '2020-02': 'Feb 2020',
  '2020-03': 'Mar 2020',
  '2020-04': 'Apr 2020',
  '2020-05': 'May 2020',
  '2020-06': 'Jun 2020',
  '2020-07': 'Jul 2020',
  '2020-08': 'Aug 2020',
  '2020-09': 'Sep 2020',
};

const state = {
  view: 'overview',
  month: 'all',
  scenario: 'window',
  tsMetric: 'pressure',
  monthlyMetric: 'health',
  hmMetric: 'load_pct',
  histSensor: 'TP3',
  scatterX: 'tp2',
  scatterY: 'h1',
  sevFilter: 'all',
  catFilter: 'all',
  meta: null,
  overview: null,
  profiles: null,
  distributions: null,
  eventsData: null,
  twin: null,
  tsChart: null,
  scatterChart: null,
  lastDrill: null,
};

/* ── Tooltip Helper ────────────────────────────────────────────────────────── */
const tooltipEl = document.getElementById('tooltip');
const tooltip = {
  show(clientX, clientY, title, rows, note = '') {
    tooltipEl.innerHTML = `
      <div class="tt-head">${title}</div>
      ${rows
        .map(
          (r) => `
        <div class="tt-row">
          <span class="tt-label"><span class="tt-swatch" style="background:${r.color}"></span>${r.label}</span>
          <span class="tt-val">${r.val}</span>
        </div>`
        )
        .join('')}
      ${note ? `<div class="tt-note">${note}</div>` : ''}
    `;
    const pad = 16;
    const tw = Math.min(260, tooltipEl.offsetWidth || 210);
    const th = tooltipEl.offsetHeight || 110;
    let x = clientX + pad;
    let y = clientY - th * 0.35;
    if (x + tw > window.innerWidth - 12) x = clientX - tw - pad;
    if (y + th > window.innerHeight - 12) y = window.innerHeight - th - 12;
    if (y < 12) y = 12;
    tooltipEl.style.left = `${x}px`;
    tooltipEl.style.top = `${y}px`;
    tooltipEl.classList.add('is-visible');
  },
  hide() {
    tooltipEl.classList.remove('is-visible');
  },
};

/* ── Smooth Number Counter (Emil Kowalski precision feel) ──────────────────── */
const numRegistry = new WeakMap();
function animateNumber(el, target, decimals = 1, formatFn = null) {
  if (!el) return;
  const prev = numRegistry.has(el) ? numRegistry.get(el) : target;
  numRegistry.set(el, target);
  if (Math.abs(target - prev) < 0.0001 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = formatFn ? formatFn(target) : target.toFixed(decimals);
    return;
  }
  const start = performance.now();
  const dur = 420;
  function step(now) {
    const t = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(1 - t, 3);
    const val = prev + (target - prev) * e;
    el.textContent = formatFn ? formatFn(val) : val.toFixed(decimals);
    if (t < 1) requestAnimationFrame(step);
    else el.textContent = formatFn ? formatFn(target) : target.toFixed(decimals);
  }
  requestAnimationFrame(step);
}

function getCss(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function fmtMonthShort(m) {
  const [y, mm] = m.split('-');
  return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(mm) - 1];
}

/* ── Sliding Nav Thumb ─────────────────────────────────────────────────────── */
function positionNavThumb() {
  const nav = document.getElementById('navSeg');
  const thumb = document.getElementById('navThumb');
  const active = nav.querySelector('.nav-btn.is-active');
  if (!active || !thumb) return;
  const navRect = nav.getBoundingClientRect();
  const btnRect = active.getBoundingClientRect();
  thumb.style.width = `${btnRect.width}px`;
  thumb.style.transform = `translateX(${btnRect.left - navRect.left - 3}px)`;
}

/* ── Fetch Helpers ─────────────────────────────────────────────────────────── */
async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API ${res.status}: ${url}`);
  return res.json();
}

/* ── Update 3D Twin State ──────────────────────────────────────────────────── */
function twinDataFromKpis(k) {
  return {
    tp2: k.tp2_mean,
    tp3: k.tp3_mean,
    h1: k.h1_mean,
    dv: k.dv_mean,
    oil: k.oil_mean,
    motor: k.motor_mean,
    load_pct: k.load_pct,
    oil_lvl: k.oil_lvl_pct,
    caudal: k.caudal_pct,
    lps: k.lps_events / Math.max(1, k.distinct_days),
    health: k.health_score,
    label: k.is_filtered ? (MONTH_NAMES[state.month] || state.month) : 'AGGREGATE',
  };
}

function twinDataFromDay(d) {
  return {
    tp2: d.tp2_mean,
    tp3: d.tp3_mean,
    h1: d.h1_mean,
    dv: d.dv_mean,
    oil: d.oil_max > 78 ? (d.oil_mean + d.oil_max) / 2 : d.oil_mean,
    motor: d.motor_mean,
    load_pct: d.load_pct,
    oil_lvl: d.oil_lvl_pct,
    caudal: d.caudal_pct,
    lps: d.lps_cnt,
    health: d.health,
    label: d.date,
  };
}

function applyTwinState(t) {
  if (state.twin) state.twin.setTelemetry(t);
  const badge = document.getElementById('twinDateBadge');
  const dot = document.getElementById('twinDot');
  const text = document.getElementById('twinStateText');
  if (badge) badge.textContent = (t.label || 'LIVE').toUpperCase();

  if (t.lps >= 80 || t.tp3 < 7.5 || t.oil >= 78) {
    dot.className = 'status-dot crit';
    text.textContent = t.oil >= 78 ? `Thermal Stress · ${t.oil.toFixed(1)}°C` : `Low Pressure Alert · ${t.tp3.toFixed(2)} bar`;
  } else if (t.dv > 0.5 || t.load_pct > 55) {
    dot.className = 'status-dot warn';
    text.textContent = `Air Leak Signature · DV ${t.dv.toFixed(2)} bar`;
  } else if (t.oil_lvl < 40) {
    dot.className = 'status-dot warn';
    text.textContent = `Oil Level Signal Low · ${t.oil_lvl.toFixed(0)}%`;
  } else {
    dot.className = 'status-dot';
    text.textContent = `Nominal Operation · Health ${t.health.toFixed(0)}`;
  }
}

function syncActiveScenarioToTwin() {
  if (!state.overview) return;
  if (state.scenario === 'window') {
    applyTwinState(twinDataFromKpis(state.overview.kpis));
    return;
  }
  const day = state.allDaily.find((d) => d.date === state.scenario);
  if (day) applyTwinState(twinDataFromDay(day));
}

/* ── Render Overview ───────────────────────────────────────────────────────── */
function setDelta(el, val, suffix, invert = false, decimals = 1) {
  if (!el) return;
  const sign = val > 0 ? '+' : '';
  el.textContent = `${sign}${val.toFixed(decimals)}${suffix}`;
  const bad = invert ? val > 0.05 : val < -0.05;
  const good = invert ? val < -0.05 : val > 0.05;
  if (Math.abs(val) <= 0.05) el.className = 'delta-pill flat';
  else if (bad) el.className = 'delta-pill warn';
  else if (good) el.className = 'delta-pill good';
}

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;
  const k = ov.kpis;
  const hb = ov.health_breakdown;

  // Subtitle & status
  document.getElementById('windowLabel').textContent = `${k.date_start} → ${k.date_end}`;
  document.getElementById('rowsLabel').textContent = `${k.total_rows.toLocaleString()} readings · ${k.recording_hours.toLocaleString()} hrs · ${k.coverage_pct}% coverage`;
  const sDot = document.getElementById('statusDot');
  sDot.className = `status-dot${k.health_score < 60 ? ' crit' : k.health_score < 80 ? ' warn' : ''}`;
  document.getElementById('resetFilterBtn').hidden = state.month === 'all';

  // KPIs with smooth animated numbers
  animateNumber(document.getElementById('kpiHealth'), k.health_score, 1);
  setDelta(document.getElementById('kpiHealthDelta'), k.health_delta, ' pts', false, 1);
  document.getElementById('kpiHealthSub').textContent = k.health_score >= 80 ? 'Nominal' : k.health_score >= 60 ? 'Degraded' : 'Critical';

  animateNumber(document.getElementById('kpiTp3'), k.tp3_mean, 2);
  document.getElementById('kpiTp3Range').textContent = `min ${k.tp3_min.toFixed(2)} bar`;
  setDelta(document.getElementById('kpiTp3Delta'), k.tp3_delta, ' bar', false, 2);

  animateNumber(document.getElementById('kpiOil'), k.oil_mean, 1);
  document.getElementById('kpiOilMax').textContent = `peak ${k.oil_max.toFixed(1)}°C`;
  setDelta(document.getElementById('kpiOilDelta'), k.oil_delta, '°C', true, 1);

  animateNumber(document.getElementById('kpiLoad'), k.load_pct, 1);
  document.getElementById('kpiStarts').textContent = `${k.starts_per_day} starts/day`;
  setDelta(document.getElementById('kpiLoadDelta'), k.load_delta, '%', true, 1);

  animateNumber(document.getElementById('kpiDv'), k.dv_anom_pct, 2);
  document.getElementById('kpiDvMax').textContent = `max ${k.dv_max.toFixed(2)} bar`;
  setDelta(document.getElementById('kpiDvDelta'), k.dv_anom_delta, '%', true, 2);

  animateNumber(document.getElementById('kpiLps'), k.lps_events, 0, (v) => Math.round(v).toLocaleString());
  document.getElementById('kpiLpsPct').textContent = `${k.lps_pct}% of samples`;
  const mPill = document.getElementById('kpiMotor');
  mPill.textContent = `${k.motor_mean.toFixed(2)} A avg`;
  mPill.className = 'delta-pill flat';

  // Health ring + penalty bars
  const arc = document.getElementById('healthArc');
  const circ = 219.91;
  arc.style.strokeDashoffset = `${circ * (1 - hb.score / 100)}`;
  arc.style.stroke = hb.score >= 80 ? getCss('--nominal') : hb.score >= 60 ? getCss('--amber') : getCss('--critical');
  animateNumber(document.getElementById('ringScore'), hb.score, 0, (v) => `${Math.round(v)}`);

  const pens = [
    { label: 'Air Leak', val: hb.leak, max: 35, color: getCss('--amber') },
    { label: 'Pressure', val: hb.pressure, max: 30, color: getCss('--critical') },
    { label: 'Thermal', val: hb.thermal, max: 22, color: '#f97316' },
    { label: 'Duty Load', val: hb.duty, max: 18, color: getCss('--accent') },
    { label: 'Oil Level', val: hb.oil_level, max: 15, color: '#8b5cf6' },
  ];
  document.getElementById('penaltyBars').innerHTML = pens
    .map(
      (p) => `
    <div class="pen-row">
      <span class="pen-label">${p.label}</span>
      <div class="pen-track"><div class="pen-fill" style="background:${p.color}; transform:scaleX(${Math.max(0.02, p.val / p.max)})"></div></div>
      <span class="pen-val">−${p.val.toFixed(1)}</span>
    </div>`
    )
    .join('');

  // Analyst insights (clickable -> 1-min drill-down!)
  document.getElementById('insightsList').innerHTML = ov.insights
    .map(
      (ins) => `
    <button class="insight-item" type="button" data-drill-date="${ins.date}" data-drill-title="${ins.title}">
      <span class="insight-tag ${ins.tone}">● ${ins.tag}</span>
      <span class="insight-title">${ins.title}</span>
      <span class="insight-detail">${ins.detail}</span>
    </button>`
    )
    .join('');

  document.querySelectorAll('#insightsList .insight-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDrilldown({
        title: btn.dataset.drillTitle,
        start: `${btn.dataset.drillDate} 00:00`,
        end: `${btn.dataset.drillDate} 23:59`,
        badge: 'DAY DRILL-DOWN',
        severity: 'info',
        summary: `Full 1-minute resolution telemetry slice for ${btn.dataset.drillDate}.`,
      });
    });
  });

  // Main daily chart
  state.tsChart.update(ov.daily, state.tsMetric);
  renderTsLegend();

  // Monthly bars
  renderMonthlyBars();

  // Regimes
  document.getElementById('ampHoursTag').textContent = `${Math.round(k.amp_hours).toLocaleString()} Ah`;
  document.getElementById('regimeBar').innerHTML = ov.regimes
    .map((r) => `<div class="regime-seg" style="width:${Math.max(r.pct, 0.5)}%; background:${r.color}" title="${r.name}: ${r.pct}%"></div>`)
    .join('');
  document.getElementById('regimeList').innerHTML = ov.regimes
    .map(
      (r) => `
    <div class="regime-item">
      <span class="regime-name"><span class="regime-swatch" style="background:${r.color}"></span>${r.name}</span>
      <span class="regime-pct">${r.pct.toFixed(1)}%</span>
    </div>`
    )
    .join('');

  // Digital signals
  document.getElementById('signalGrid').innerHTML = ov.digital
    .map((s) => {
      const col = s.key === 'LPS'
        ? getCss('--critical')
        : s.key === 'Oil_level' && s.pct < 70
          ? getCss('--amber')
          : getCss('--accent');
      return `
      <div class="sig-row">
        <div class="sig-meta">
          <span class="sig-label">${s.label}</span>
          <span class="sig-pct">${s.pct.toFixed(s.key === 'LPS' ? 3 : 1)}%</span>
        </div>
        <div class="sig-track"><div class="sig-fill" style="width:${Math.min(100, s.pct)}%; background:${col}"></div></div>
      </div>`;
    })
    .join('');

  syncActiveScenarioToTwin();
}

function renderTsLegend() {
  const leg = state.tsChart.getLegend(state.tsMetric);
  document.getElementById('tsLegend').innerHTML = leg
    .map((l) => `<span class="legend-item"><span class="legend-dot" style="background:${l.color}"></span>${l.label}</span>`)
    .join('') + `<span style="margin-left:auto; font-size:11px; color:var(--ink-3);">Click any day on chart to inspect 1-min trace</span>`;
}

function renderMonthlyBars() {
  const monthly = state.overview.monthly;
  const mKey = state.monthlyMetric;
  const maxVal = mKey === 'health' ? 100 : Math.max(...monthly.map((m) => m[mKey]), 1);

  document.getElementById('monthBars').innerHTML = monthly
    .map((m) => {
      const v = m[mKey];
      const pct = Math.max(8, (v / maxVal) * 100);
      const selected = state.month === m.month;
      let col = getCss('--accent');
      if (mKey === 'health') col = v >= 80 ? getCss('--nominal') : v >= 60 ? getCss('--amber') : getCss('--critical');
      else if (mKey === 'lps_cnt') col = v > 1000 ? getCss('--critical') : getCss('--amber');
      else if (mKey === 'oil_mean') col = getCss('--amber');

      const labelVal = mKey === 'lps_cnt' ? v.toLocaleString() : mKey === 'load_pct' ? `${v}%` : mKey === 'oil_mean' ? `${v}°` : `${Math.round(v)}`;
      return `
      <button class="mbar-btn ${selected ? 'is-selected' : ''}" type="button" data-month="${m.month}" title="Filter to ${MONTH_NAMES[m.month] || m.month}">
        <span class="mbar-val">${labelVal}</span>
        <div class="mbar-track"><div class="mbar-fill" style="height:${pct}%; background:${col}"></div></div>
        <span class="mbar-label">${fmtMonthShort(m.month)}</span>
      </button>`;
    })
    .join('');

  document.querySelectorAll('#monthBars .mbar-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.month;
      setMonthFilter(state.month === target ? 'all' : target);
    });
  });
}

/* ── Render Telemetry View ─────────────────────────────────────────────────── */
function renderTelemetry() {
  if (!state.distributions || !state.meta || !state.profiles) return;

  // Histogram
  const sKey = state.histSensor;
  const hist = state.distributions.histograms[sKey];
  const st = state.meta.analog_stats[sKey];
  const unit = state.meta.sensor_meta[sKey].unit;
  renderHistogram(document.getElementById('histCanvas'), hist, st, unit);
  document.getElementById('histStats').innerHTML = [
    ['Mean', `${st.mean.toFixed(2)} ${unit}`],
    ['Median', `${st.p50.toFixed(2)} ${unit}`],
    ['P05–P95', `${st.p05.toFixed(1)}–${st.p95.toFixed(1)}`],
    ['Range', `${st.min.toFixed(1)} → ${st.max.toFixed(1)}`],
  ]
    .map(([l, v]) => `<div class="stat-mini"><span>${l}</span><strong>${v}</strong></div>`)
    .join('');

  // Scatter
  state.scatterChart.update(state.distributions.scatter, state.scatterX, state.scatterY);

  // Correlation matrix
  const corr = state.meta.correlation;
  const short = (c) => c.replace('Oil_temperature', 'Oil_T').replace('Motor_current', 'Motor').replace('DV_pressure', 'DV_P').replace('Reservoirs', 'Resv');
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const html = `
    <table class="corr-grid">
      <thead><tr><th></th>${corr.columns.map((c) => `<th>${short(c)}</th>`).join('')}</tr></thead>
      <tbody>
        ${corr.matrix
          .map(
            (row, ri) => `
          <tr>
            <th class="row-head">${short(corr.columns[ri])}</th>
            ${row
              .map((val) => {
                const abs = Math.abs(val);
                const bg =
                  val >= 0
                    ? isDark
                      ? `rgba(56, 189, 248, ${0.08 + abs * 0.65})`
                      : `rgba(2, 132, 199, ${0.06 + abs * 0.68})`
                    : `rgba(217, 119, 6, ${0.08 + abs * 0.68})`;
                const txt = abs > 0.55 ? '#fff' : getCss('--ink');
                return `<td class="corr-cell" style="background:${bg}; color:${txt}" title="${corr.columns[ri]} = ${val.toFixed(3)}">${val.toFixed(2)}</td>`;
              })
              .join('')}
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
  document.getElementById('corrWrap').innerHTML = html;

  // Diurnal & Heatmap
  renderDiurnalChart(document.getElementById('diurnalCanvas'), state.profiles.hourly);
  renderHeatmap(document.getElementById('heatmapCanvas'), state.profiles.dow_hour, state.hmMetric, tooltip);
}

/* ── Render Incidents View ─────────────────────────────────────────────────── */
async function loadAndRenderIncidents() {
  const params = new URLSearchParams();
  if (state.sevFilter !== 'all') params.set('severity', state.sevFilter);
  if (state.catFilter !== 'all') params.set('category', state.catFilter);
  if (state.month !== 'all') params.set('month', state.month);
  const data = await getJSON(`/api/events?${params.toString()}`);
  state.eventsData = data;

  // Populate category select once
  const catSel = document.getElementById('catFilterSelect');
  if (catSel.options.length === 1) {
    data.categories.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      catSel.appendChild(opt);
    });
  }

  document.getElementById('navIncidentBadge').textContent = data.counts.critical || data.counts.total;
  document.getElementById('eventsCountLabel').textContent =
    `${data.counts.total} episodes (${data.counts.critical} critical · ${data.counts.warning} warning · ${data.counts.info} info) — click any row for 1-minute drill-down`;

  const tbody = document.getElementById('eventsTbody');
  if (!data.events.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--ink-3);">No episodes match the active filters.</td></tr>`;
  } else {
    tbody.innerHTML = data.events
      .map((e) => {
        const dur = e.duration_min >= 120 ? `${(e.duration_min / 60).toFixed(1)} hrs` : `${Math.round(e.duration_min)} min`;
        let peak = `TP3 min ${e.tp3_min} bar`;
        if (e.category.includes('Thermal')) peak = `Oil peak ${e.oil_max}°C`;
        else if (e.category.includes('Leak')) peak = `DV max ${e.dv_max} bar`;
        else if (e.category.includes('Oil Level')) peak = `${e.rows.toLocaleString()} rows`;
        else if (e.category.includes('Airflow')) peak = `${e.rows.toLocaleString()} rows`;
        return `
        <tr class="clickable" data-ep-id="${e.id}">
          <td class="mono" style="font-weight:700; color:var(--ink-2);">${e.id}</td>
          <td><span class="sev-badge ${e.severity}">${e.severity}</span></td>
          <td style="font-weight:600;">${e.category}</td>
          <td class="mono" style="color:var(--ink-2);">${e.start.slice(0, 16)}</td>
          <td class="mono">${dur}</td>
          <td class="mono" style="font-weight:600;">${peak}</td>
          <td style="color:var(--ink-3); max-width:340px;">${e.summary}</td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('tr.clickable').forEach((tr) => {
      tr.addEventListener('click', () => {
        const ep = data.events.find((x) => x.id === tr.dataset.epId);
        if (!ep) return;
        // Pad window ±20 min around episode for context
        openDrilldown({
          title: `${ep.id} · ${ep.category}`,
          start: ep.start.slice(0, 16),
          end: ep.end.slice(0, 16),
          badge: ep.severity.toUpperCase(),
          severity: ep.severity,
          summary: ep.summary,
          date: ep.date,
        });
      });
    });
  }

  // Data quality section
  if (state.meta) {
    const m = state.meta;
    document.getElementById('dqGrid').innerHTML = [
      ['Total Rows', m.rows.toLocaleString()],
      ['Missing Values', `${m.missing_values}`],
      ['Median Cadence', `${m.median_cadence_sec}s`],
      ['Gaps > 1 Hour', `${m.gaps_over_1h}`],
    ]
      .map(([l, v]) => `<div class="dq-card"><span>${l}</span><strong>${v}</strong></div>`)
      .join('');

    document.getElementById('gapsTbody').innerHTML = m.largest_gaps
      .slice(0, 8)
      .map(
        (g) => `
      <tr>
        <td class="mono">${g.start}</td>
        <td class="mono">${g.end}</td>
        <td class="mono" style="font-weight:700; color:var(--amber);">${g.hours} h</td>
      </tr>`
      )
      .join('');
  }
}

/* ── Slide-Over 1-Minute Episode Inspector Drawer ──────────────────────────── */
const drawer = document.getElementById('inspectorDrawer');
const backdrop = document.getElementById('drawerBackdrop');

function closeDrawer() {
  drawer.classList.remove('is-open');
  backdrop.classList.remove('is-open');
  drawer.setAttribute('aria-hidden', 'true');
}

async function openDrilldown({ title, start, end, badge = '1-MIN TRACE', severity = 'info', summary = '', date = null }) {
  drawer.classList.add('is-open');
  backdrop.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');

  document.getElementById('drawerTitle').textContent = title;
  document.getElementById('drawerWindow').textContent = `${start} → ${end}`;
  const b = document.getElementById('drawerBadge');
  b.textContent = badge;
  b.className = `sev-badge ${severity}`;
  document.getElementById('drawerSummary').textContent = summary;
  document.getElementById('drawerPtsInfo').textContent = 'Loading 1-min SQLite cache…';
  document.getElementById('drawerStats').innerHTML = '';

  const data = await getJSON(`/api/drilldown?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&max_points=360`);
  const pts = data.points;
  state.lastDrill = { pts, label: date || start.slice(0, 10) };

  if (!pts.length) {
    document.getElementById('drawerPtsInfo').textContent = 'No 1-minute readings in this window';
    return;
  }

  document.getElementById('drawerPtsInfo').textContent = `${data.total_minutes.toLocaleString()} min (step ${data.step}m)`;
  const tp3Min = Math.min(...pts.map((p) => p.TP3));
  const oilMax = Math.max(...pts.map((p) => p.Oil_temperature));
  const dvMax = Math.max(...pts.map((p) => p.DV_pressure));
  const lpsSum = pts.filter((p) => p.LPS === 1).length;

  document.getElementById('drawerStats').innerHTML = [
    ['TP3 Min', `${tp3Min.toFixed(2)} bar`],
    ['Oil Peak', `${oilMax.toFixed(1)} °C`],
    ['DV Peak', `${dvMax.toFixed(2)} bar`],
    ['LPS Bins', `${lpsSum}`],
  ]
    .map(([l, v]) => `<div class="drawer-stat"><span>${l}</span><strong>${v}</strong></div>`)
    .join('');

  // Render after frame so drawer width is stable
  requestAnimationFrame(() => {
    renderDrillChart(document.getElementById('drillPressureCanvas'), pts, [
      { key: 'TP3', color: getCss('--accent') },
      { key: 'TP2', color: '#6366f1' },
      { key: 'DV_pressure', color: getCss('--amber') },
    ]);
    renderDrillChart(
      document.getElementById('drillThermalCanvas'),
      pts,
      [
        { key: 'Oil_temperature', color: getCss('--amber') },
        { key: 'Motor_current', color: getCss('--nominal') },
      ],
      { markersKey: 'LPS' }
    );
  });
}

/* ── Cross-Filtering ───────────────────────────────────────────────────────── */
async function setMonthFilter(month) {
  state.month = month;
  document.getElementById('monthSelect').value = month;

  const [ov, dist] = await Promise.all([
    getJSON(`/api/overview?month=${encodeURIComponent(month)}`),
    getJSON(`/api/distributions?month=${encodeURIComponent(month)}`),
  ]);
  state.overview = ov;
  state.distributions = dist;
  renderOverview();
  if (state.view === 'telemetry') renderTelemetry();
  await loadAndRenderIncidents();
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
  document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('is-active', p.id === `view-${view}`));
  const titles = {
    overview: 'Air Compressor Overview',
    telemetry: 'Sensor Telemetry & Correlations',
    incidents: 'Anomalies & Data Quality Audit',
  };
  document.getElementById('pageTitle').textContent = titles[view];
  positionNavThumb();

  requestAnimationFrame(() => {
    if (view === 'overview' && state.tsChart) state.tsChart.redraw();
    if (view === 'telemetry') renderTelemetry();
  });
}

function redrawActiveCharts() {
  if (state.view === 'overview' && state.tsChart) {
    state.tsChart.redraw();
    renderTsLegend();
    renderMonthlyBars();
  } else if (state.view === 'telemetry') {
    renderTelemetry();
  }
}

/* ── Bootstrap ─────────────────────────────────────────────────────────────── */
async function init() {
  // Init 3D twin immediately
  const stage = document.getElementById('twinStage');
  const partPill = document.getElementById('twinPartPill');
  state.twin = new APUDigitalTwin(stage, {
    onHoverPart(_key, info) {
      if (!info) return;
      document.getElementById('twinPartName').textContent = info.name;
      document.getElementById('twinPartVal').textContent = info.val;
      document.getElementById('twinPartDesc').textContent = info.desc;
      partPill.classList.add('is-visible');
    },
    onLeavePart() {
      partPill.classList.remove('is-visible');
    },
  });

  // Init interactive charts
  state.tsChart = createTimeSeriesChart(document.getElementById('tsCanvas'), {
    tooltip,
    onHover(day) {
      applyTwinState(twinDataFromDay(day));
    },
    onLeave() {
      syncActiveScenarioToTwin();
    },
    onClick(day) {
      openDrilldown({
        title: `Daily Telemetry · ${day.date}`,
        start: `${day.date} 00:00`,
        end: `${day.date} 23:59`,
        badge: `HEALTH ${day.health}`,
        severity: day.health < 60 ? 'critical' : day.health < 80 ? 'warning' : 'info',
        summary: `TP3 mean ${day.tp3_mean.toFixed(2)} bar (min ${day.tp3_min.toFixed(2)}), oil peak ${day.oil_max.toFixed(1)}°C, ${day.dv_anom_cnt.toLocaleString()} DV > 0.5 bar anomalies, ${day.lps_cnt} LPS triggers.`,
        date: day.date,
      });
    },
  });

  state.scatterChart = createScatterChart(document.getElementById('scatterCanvas'), tooltip);

  // Load initial data in parallel
  const [meta, ov, profiles, dist] = await Promise.all([
    getJSON('/api/meta'),
    getJSON('/api/overview'),
    getJSON('/api/profiles'),
    getJSON('/api/distributions'),
  ]);
  state.meta = meta;
  state.overview = ov;
  state.allDaily = ov.daily;
  state.profiles = profiles;
  state.distributions = dist;

  // Populate month dropdown
  const mSel = document.getElementById('monthSelect');
  meta.months.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = MONTH_NAMES[m] || m;
    mSel.appendChild(opt);
  });

  renderOverview();
  await loadAndRenderIncidents();
  positionNavThumb();

  // Wire events
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  mSel.addEventListener('change', (e) => setMonthFilter(e.target.value));
  document.getElementById('resetFilterBtn').addEventListener('click', () => setMonthFilter('all'));

  document.getElementById('twinResetBtn').addEventListener('click', () => {
    if (state.twin) state.twin.resetCamera();
  });

  document.querySelectorAll('#scenarioBar .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#scenarioBar .chip').forEach((c) => c.classList.remove('is-active'));
      chip.classList.add('is-active');
      state.scenario = chip.dataset.scenario;
      syncActiveScenarioToTwin();
    });
  });

  document.querySelectorAll('#tsMetricTabs .mini-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#tsMetricTabs .mini-tab').forEach((t) => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      state.tsMetric = tab.dataset.metric;
      state.tsChart.update(state.overview.daily, state.tsMetric);
      renderTsLegend();
    });
  });

  document.querySelectorAll('#monthlyMetricTabs .mini-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#monthlyMetricTabs .mini-tab').forEach((t) => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      state.monthlyMetric = tab.dataset.mmetric;
      renderMonthlyBars();
    });
  });

  document.getElementById('histSensorSelect').addEventListener('change', (e) => {
    state.histSensor = e.target.value;
    renderTelemetry();
  });
  document.getElementById('scatterX').addEventListener('change', (e) => {
    state.scatterX = e.target.value;
    state.scatterChart.update(state.distributions.scatter, state.scatterX, state.scatterY);
  });
  document.getElementById('scatterY').addEventListener('change', (e) => {
    state.scatterY = e.target.value;
    state.scatterChart.update(state.distributions.scatter, state.scatterX, state.scatterY);
  });
  document.querySelectorAll('#hmMetricTabs .mini-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#hmMetricTabs .mini-tab').forEach((t) => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      state.hmMetric = tab.dataset.hm;
      renderHeatmap(document.getElementById('heatmapCanvas'), state.profiles.dow_hour, state.hmMetric, tooltip);
    });
  });

  document.querySelectorAll('#sevFilterPills .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#sevFilterPills .chip').forEach((c) => c.classList.remove('is-active'));
      chip.classList.add('is-active');
      state.sevFilter = chip.dataset.sev;
      loadAndRenderIncidents();
    });
  });
  document.getElementById('catFilterSelect').addEventListener('change', (e) => {
    state.catFilter = e.target.value;
    loadAndRenderIncidents();
  });

  // Theme toggle
  document.getElementById('themeToggle').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    if (state.twin) state.twin.setTheme(next === 'dark');
    requestAnimationFrame(redrawActiveCharts);
  });

  // Drawer events
  document.getElementById('drawerClose').addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });
  document.getElementById('drawerSyncTwinBtn').addEventListener('click', () => {
    if (!state.lastDrill || !state.lastDrill.pts.length) return;
    const pts = state.lastDrill.pts;
    const avg = (k) => pts.reduce((a, p) => a + p[k], 0) / pts.length;
    applyTwinState({
      tp2: avg('TP2'),
      tp3: avg('TP3'),
      h1: avg('H1'),
      dv: avg('DV_pressure'),
      oil: avg('Oil_temperature'),
      motor: avg('Motor_current'),
      load_pct: avg('DV_eletric') * 100,
      oil_lvl: avg('Oil_level') * 100,
      caudal: avg('Caudal_impulses') * 100,
      lps: pts.filter((p) => p.LPS === 1).length,
      health: 70,
      label: state.lastDrill.label,
    });
    closeDrawer();
    switchView('overview');
  });

  // Smooth resize handling
  let rt;
  window.addEventListener('resize', () => {
    positionNavThumb();
    clearTimeout(rt);
    rt = setTimeout(redrawActiveCharts, 100);
  });
}

init().catch((err) => {
  console.error('Dashboard init failed:', err);
});
