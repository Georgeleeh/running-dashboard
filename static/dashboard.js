// Garmin run dashboard - vanilla JS + SVG, no dependencies.
(() => {
  // If the sign-in has expired, an API call comes back 401: go to the sign-in page.
  const _fetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await _fetch(...args);
    if (res.status === 401) location.href = "/login?next=" + encodeURIComponent(location.pathname + location.hash);
    return res;
  };
  const state = { data: null, days: 28, unit: localStorage.getItem("unit") || "km",
    paceMode: localStorage.getItem("paceMode") || "all", predDist: "marathon", pred: null, tagFilter: "all" };
  const $ = (s) => document.querySelector(s);
  const tip = $("#tip");
  const NS = "http://www.w3.org/2000/svg";
  const MI = 1609.344;

  // ---------- formatting ----------
  const perUnit = () => (state.unit === "km" ? 1000 : MI);
  const dist = (m, dp = 1) => (m / perUnit()).toFixed(dp);
  const noPace = (r) => r.manual || r.pace_excluded;
  const paceSec = (r) => r.duration_s / (r.distance_m / perUnit());
  const fmtPace = (s) => {
    if (!isFinite(s)) return "–";
    const m = Math.floor(s / 60), ss = Math.round(s % 60);
    return ss === 60 ? `${m + 1}:00` : `${m}:${String(ss).padStart(2, "0")}`;
  };
  const fmtDur = (s) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.round(s % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`;
  };
  const hours = (s) => (s / 3600).toFixed(s < 36000 ? 1 : 0);
  const elev = (m) => (state.unit === "km" ? `${Math.round(m).toLocaleString()} m` : `${Math.round(m * 3.28084).toLocaleString()} ft`);
  const parseDate = (s) => new Date(s.replace(" ", "T"));
  const dfmt = (d, o = { day: "numeric", month: "short" }) => d.toLocaleDateString(undefined, o);
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const mondayOf = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };
  const niceMax = (v) => {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
    return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((c) => f <= c) * p;
  };

  // ---------- tooltip ----------
  const showTip = (html, ev) => {
    tip.innerHTML = html; tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - 14;
    if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - 14;
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  };
  const hideTip = () => { tip.hidden = true; };

  // ---------- data slicing ----------
  const allRuns = () => (state.data?.runs || []).filter((r) => r.start && r.distance_m > 0)
    .map((r) => ({ ...r, date: parseDate(r.start), label: escapeHtml(r.title || r.name) }));
  // Ranges cover whole weeks: they start on the Monday on or before (today - days + 1),
  // so the first week in the weekly chart is never cut short.
  const rangeStart = () => mondayOf(new Date(Date.now() - (state.days - 1) * 864e5));
  const tomorrow = () => { const t = new Date(); t.setHours(0, 0, 0, 0); t.setDate(t.getDate() + 1); return t; };
  const inWindow = (runs, from, to) => runs.filter((r) => r.date >= from && r.date < to);

  // ---------- KPIs ----------
  function renderKpis(runs, prev) {
    const sum = (a, k) => a.reduce((t, r) => t + (r[k] || 0), 0);
    const avgPace = (all) => { const a = all.filter((r) => !noPace(r)); return sum(a, "duration_s") / (sum(a, "distance_m") / perUnit()); };
    const hrRuns = runs.filter((r) => r.avg_hr);
    const avgHr = hrRuns.length ? Math.round(hrRuns.reduce((t, r) => t + r.avg_hr * r.duration_s, 0) / sum(hrRuns, "duration_s")) : null;
    const pct = (a, b) => {
      if (!b) return prev.length ? "" : "no earlier data to compare";
      const p = Math.round(((a - b) / b) * 100);
      return `${p >= 0 ? "▲" : "▼"} ${Math.abs(p)}% vs previous`;
    };
    const paceDelta = () => {
      if (!prev.length || !runs.length) return "";
      const d = avgPace(runs) - avgPace(prev);
      return `${d <= 0 ? "▲ faster" : "▼ slower"} by ${fmtPace(Math.abs(d))} vs previous`;
    };
    const tiles = [
      ["Distance", Math.round(sum(runs, "distance_m") / perUnit()).toLocaleString(), state.unit, pct(sum(runs, "distance_m"), sum(prev, "distance_m"))],
      ["Runs", runs.length, "", pct(runs.length, prev.length)],
      ["Time", hours(sum(runs, "duration_s")), "h", pct(sum(runs, "duration_s"), sum(prev, "duration_s"))],
      ["Avg pace", runs.length ? fmtPace(avgPace(runs)) : "–", `/${state.unit}`, paceDelta()],
      ["Elevation", elev(sum(runs, "elevation_m")).split(" ")[0], state.unit === "km" ? "m" : "ft", pct(sum(runs, "elevation_m"), sum(prev, "elevation_m"))],
      ["Avg heart rate", avgHr ?? "–", avgHr ? "bpm" : "", ""],
    ];
    $("#kpis").innerHTML = tiles.map(([l, v, u, d]) =>
      `<div class="kpi"><div class="label">${l}</div><div class="value">${v}<small>${u}</small></div><div class="delta">${d || "&nbsp;"}</div></div>`).join("");
  }

  // ---------- weekly bars ----------
  function renderWeekly(runs) {
    const host = $("#weekly"); host.innerHTML = "";
    const weeks = new Map();
    const start = rangeStart();
    for (let d = new Date(start); d <= new Date(); d.setDate(d.getDate() + 7)) weeks.set(dayKey(d), { start: new Date(d), m: 0, n: 0, s: 0, st: [] });
    for (const r of runs) {
      const w = weeks.get(dayKey(mondayOf(r.date)));
      if (w) { w.m += r.distance_m; w.n++; w.s += r.duration_s; }
    }
    const gym = allSessions().filter((x) => x.date >= start);
    for (const x of gym) weeks.get(dayKey(mondayOf(x.date)))?.st.push(x);
    $("#weekly-legend").hidden = !gym.length;
    const data = [...weeks.values()];
    const firstIdx = data.findIndex((w) => w.n > 0);
    const active = firstIdx < 0 ? [] : data.slice(firstIdx);
    const avg = active.length ? active.reduce((t, w) => t + w.m, 0) / active.length / perUnit() : 0;
    $("#weekly-hint").textContent = `avg ${avg.toFixed(1)} ${state.unit}/week${gym.length ? ` · ${plural(gym.length, "strength session")}` : ""}`;

    const W = host.clientWidth || 900, H = 230, P = { l: 36, r: 8, t: gym.length ? 22 : 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Weekly distance bar chart" }, host);
    const max = niceMax(Math.max(...data.map((w) => w.m / perUnit()), 1));
    const y = (v) => P.t + (H - P.t - P.b) * (1 - v / max);
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      el("line", { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), class: "gridline" }, svg);
      el("text", { x: P.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = +v.toFixed(1);
    }
    const slot = (W - P.l - P.r) / data.length, gap = Math.max(2, slot * 0.22), bw = slot - gap;
    const labelEvery = Math.ceil(data.length / Math.floor((W - P.l) / 60));
    data.forEach((w, i) => {
      const v = w.m / perUnit(), x = P.l + i * slot + gap / 2, top = y(v), base = y(0);
      if (v > 0) {
        const h = base - top, r = Math.min(4, bw / 2, h);
        // rounded data-end, square baseline
        el("path", { class: "bar", d: `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${base}Z` }, svg);
      }
      if (i % labelEvery === 0) el("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }, svg).textContent = dfmt(w.start);
      // strength sessions: one dot each along the top, so they never hide the distance bars
      const nd = w.st.length, rr = Math.min(3.5, Math.max(1.5, bw / (nd * 2.6 || 1)));
      w.st.forEach((_, j) => el("circle", { class: "st-mark", cx: x + bw / 2 + (j - (nd - 1) / 2) * rr * 2.6, cy: 9, r: rr }, svg));
      const hit = el("rect", { class: "hit", x: P.l + i * slot, y: 0, width: slot, height: H - P.b }, svg);
      hit.addEventListener("mousemove", (ev) => showTip(
        `<b>Week of ${dfmt(w.start, { day: "numeric", month: "short", year: "numeric" })}</b>${v.toFixed(1)} ${state.unit} · ${w.n} run${w.n === 1 ? "" : "s"}<br><span class="muted">${fmtDur(w.s)} moving</span>${nd ? `<br>${plural(nd, "strength session")} · ${mins(w.st.reduce((t, x) => t + x.duration_s, 0))}` : ""}`, ev));
      hit.addEventListener("mouseleave", hideTip);
    });
  }

  // ---------- pace trend ----------
  function renderPace(runs) {
    const host = $("#pace"); host.innerHTML = "";
    const easy = state.paceMode === "easy";
    const tr = easy ? state.pred?.easy_trend : null;
    const easyIds = new Set(state.pred?.easy_ids || []);
    const conv = perUnit() / 1000;                       // trend paces come in s/km
    let pts = runs.filter((r) => !noPace(r) && r.distance_m >= 1000 && r.duration_s > 0)
      .map((r) => ({ r, p: paceSec(r) }))
      .filter((d) => d.p < (state.unit === "km" ? 900 : 1450)); // drop walks / GPS junk
    if (easy) pts = pts.filter((d) => easyIds.has(d.r.id));
    $("#pace-legend").innerHTML = easy
      ? `<span><i class="dot"></i>Easy run</span><span><i class="line"></i>Trend</span><span><i class="line dash"></i>Projection</span><span><i class="band"></i>Likely range</span>`
      : `<span><i class="dot"></i>Each run</span><span><i class="line"></i>10-run average</span>`;
    if (easy && !state.pred) { host.innerHTML = `<p class="empty">Working out your easy-pace trend…</p>`; return; }
    if (pts.length < 2) { host.innerHTML = `<p class="empty">Not enough ${easy ? "easy " : ""}runs in this range.</p>`; return; }
    const avg = pts.map((_, i) => {
      const w = pts.slice(Math.max(0, i - 9), i + 1);
      return w.reduce((t, d) => t + d.r.duration_s, 0) / (w.reduce((t, d) => t + d.r.distance_m, 0) / perUnit());
    });

    const W = host.clientWidth || 500, H = 250, P = { l: 44, r: 10, t: 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Pace per run with 10-run average" }, host);
    const proj = (tr?.projection || []).map((q) => ({ t: parseDate(q.date + " 12:00:00").getTime(), p: q.pace * conv, lo: q.lo * conv, hi: q.hi * conv }));
    const t0 = pts[0].r.date.getTime(), t1 = Math.max(pts.at(-1).r.date.getTime(), proj.at(-1)?.t || 0) || t0 + 1;
    const ps = pts.map((d) => d.p).concat(proj.flatMap((q) => [q.lo, q.hi]));
    const lo = Math.floor((Math.min(...ps) - 10) / 30) * 30, hi = Math.ceil((Math.max(...ps) + 10) / 30) * 30;
    const x = (t) => P.l + (W - P.l - P.r) * ((t - t0) / Math.max(1, t1 - t0));
    const y = (p) => P.t + (H - P.t - P.b) * ((p - lo) / (hi - lo)); // faster = higher
    const step = Math.max(30, Math.ceil((hi - lo) / 5 / 30) * 30);
    for (let p = lo; p <= hi; p += step) {
      el("line", { x1: P.l, x2: W - P.r, y1: y(p), y2: y(p), class: "gridline" }, svg);
      el("text", { x: P.l - 8, y: y(p) + 4, "text-anchor": "end" }, svg).textContent = fmtPace(p);
    }
    const nTicks = Math.max(2, Math.floor((W - P.l) / 90));
    for (let i = 0; i < nTicks; i++) {
      const t = t0 + ((t1 - t0) * i) / (nTicks - 1);
      el("text", { x: x(t), y: H - 6, "text-anchor": i === 0 ? "start" : i === nTicks - 1 ? "end" : "middle" }, svg).textContent = dfmt(new Date(t));
    }
    if (proj.length) {
      const now = proj[0].t;
      el("rect", { class: "future", x: x(now), y: P.t, width: Math.max(0, x(t1) - x(now)), height: H - P.t - P.b }, svg);
      el("path", { class: "band", d: proj.map((q, i) => `${i ? "L" : "M"}${x(q.t).toFixed(1)},${y(q.lo).toFixed(1)}`).join("")
        + [...proj].reverse().map((q) => `L${x(q.t).toFixed(1)},${y(q.hi).toFixed(1)}`).join("") + "Z" }, svg);
      el("text", { x: x(now) + 4, y: P.t + 11 }, svg).textContent = "Projection";
    }
    const dots = pts.map((d) => el("circle", { class: "pt", cx: x(d.r.date.getTime()), cy: y(d.p), r: 4 }, svg));
    if (tr) {
      // the fitted line is straight: clip it to the chart's start (the range may be shorter than the fit)
      const [a, b] = tr.fit.map((f) => ({ t: parseDate(f.date + " 12:00:00").getTime(), p: f.pace * conv }));
      const at = (t) => a.p + ((b.p - a.p) * (t - a.t)) / Math.max(1, b.t - a.t);
      const ta = Math.max(a.t, t0);
      el("path", { class: "avg", d: `M${x(ta)},${y(at(ta))}L${x(b.t)},${y(b.p)}` }, svg);
      el("path", { class: "avg dash", d: proj.map((q, i) => `${i ? "L" : "M"}${x(q.t).toFixed(1)},${y(q.p).toFixed(1)}`).join("") }, svg);
    } else {
      el("path", { class: "avg", d: pts.map((d, i) => `${i ? "L" : "M"}${x(d.r.date.getTime()).toFixed(1)},${y(avg[i]).toFixed(1)}`).join("") }, svg);
    }
    const cross = el("line", { class: "cross", y1: P.t, y2: H - P.b, visibility: "hidden" }, svg);
    const hit = el("rect", { class: "hit", x: P.l, y: P.t, width: W - P.l - P.r, height: H - P.t - P.b }, svg);
    let last = -1;
    hit.addEventListener("mousemove", (ev) => {
      const b = svg.getBoundingClientRect(), mx = ((ev.clientX - b.left) / b.width) * W;
      let i = 0, best = Infinity;
      pts.forEach((d, j) => { const dd = Math.abs(x(d.r.date.getTime()) - mx); if (dd < best) { best = dd; i = j; } });
      if (last >= 0) dots[last].classList.remove("on");
      const q = proj.length > 1 && mx > x(proj[0].t) + 6 ? proj.reduce((m, p) => (Math.abs(x(p.t) - mx) < Math.abs(x(m.t) - mx) ? p : m)) : null;
      if (q) {
        last = -1;
        cross.setAttribute("x1", x(q.t)); cross.setAttribute("x2", x(q.t)); cross.setAttribute("visibility", "visible");
        showTip(`<b>Projected easy pace</b><span class="muted">week of ${dfmt(new Date(q.t), { day: "numeric", month: "short", year: "numeric" })}</span><br>${fmtPace(q.p)} /${state.unit}<br><span class="muted">likely ${fmtPace(q.lo)}–${fmtPace(q.hi)}</span>`, ev);
        return;
      }
      dots[i].classList.add("on"); last = i;
      const cx = x(pts[i].r.date.getTime());
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      const r = pts[i].r;
      showTip(`<b>${r.label}</b><span class="muted">${dfmt(r.date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</span><br>Pace ${fmtPace(pts[i].p)} /${state.unit} · ${dist(r.distance_m)} ${state.unit}<br>${easy ? `Avg HR ${r.avg_hr ? Math.round(r.avg_hr) + " bpm" : "–"}${hrFrom(r) ? ` · ${hrFromLow(r)}` : ""}` : `10-run avg ${fmtPace(avg[i])} /${state.unit}`}`, ev);
    });
    hit.addEventListener("mouseleave", () => { hideTip(); cross.setAttribute("visibility", "hidden"); if (last >= 0) dots[last].classList.remove("on"); });
  }

  // ---------- bests ----------
  function renderBests(runs) {
    const host = $("#bests");
    if (!runs.length) { host.innerHTML = `<p class="empty">No runs in this range.</p>`; return; }
    const by = (f) => runs.reduce((a, b) => (f(b) > f(a) ? b : a));
    const longest = by((r) => r.distance_m);
    const fast = runs.filter((r) => !noPace(r) && r.distance_m >= 5000);
    const fastest = fast.length ? fast.reduce((a, b) => (paceSec(b) < paceSec(a) ? b : a)) : null;
    const climb = by((r) => r.elevation_m || 0);
    const weeks = {};
    runs.forEach((r) => { const k = dayKey(mondayOf(r.date)); weeks[k] = (weeks[k] || 0) + r.distance_m; });
    const [bwk, bwm] = Object.entries(weeks).sort((a, b) => b[1] - a[1])[0];
    const card = (l, v, w) => `<div class="best"><div class="label">${l}</div><div class="value">${v}</div><div class="when">${w}</div></div>`;
    host.innerHTML = [
      card("Longest run", `${dist(longest.distance_m)} ${state.unit}`, `${longest.label} · ${dfmt(longest.date)}`),
      card("Fastest pace (5k+)", fastest ? `${fmtPace(paceSec(fastest))} /${state.unit}` : "–", fastest ? `${dist(fastest.distance_m)} ${state.unit} · ${dfmt(fastest.date)}` : "No 5k+ runs"),
      card("Biggest week", `${dist(bwm)} ${state.unit}`, `Week of ${dfmt(new Date(bwk + "T00:00"))}`),
      card("Most climbing", elev(climb.elevation_m || 0), `${climb.label} · ${dfmt(climb.date)}`),
      card("Longest time out", fmtDur(by((r) => r.duration_s).duration_s), dfmt(by((r) => r.duration_s).date)),
      card("Run streak", `${streak(runs)} days`, "longest consecutive run days"),
    ].join("");
  }
  function streak(runs) {
    const days = [...new Set(runs.map((r) => dayKey(r.date)))].sort();
    let best = 0, cur = 0, prev = null;
    for (const d of days) {
      const t = new Date(d + "T00:00").getTime();
      cur = prev !== null && Math.round((t - prev) / 864e5) === 1 ? cur + 1 : 1;
      best = Math.max(best, cur); prev = t;
    }
    return best;
  }

  // ---------- training plan (Garmin Coach): phase timeline + this week ----------
  const PHASE_NAMES = { TRANSITION: "Start", BASE: "Base", BUILD: "Build", PEAK: "Peak", TAPER: "Taper", TARGET_EVENT_DAY: "Race" };
  const nice = (s) => s.replace(/(\d)x(\d)/g, "$1×$2").replace(/\s*@\s*/g, " @ ");
  const mins = (s) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`; };
  const skipKey = (w) => `${w.date}|${w.name}`;
  const isSkipped = (w) => !w.rest && !!state.skipped?.has(skipKey(w));
  function renderPlan(all) {
    const plan = state.plan, box = $("#plan");
    $("#plan-empty").hidden = !state.planLoaded || !!plan;
    if (!plan) { box.hidden = true; return; }
    box.hidden = false;
    const today = dayKey(new Date());
    const d = (s) => new Date(s + "T00:00");
    $("#plan-name").textContent = plan.name;
    const phase = PHASE_NAMES[plan.phase] || (plan.phase || "").toLowerCase();
    $("#plan-sub").textContent = [plan.adaptive ? "Garmin Coach" : "Training plan", phase && `${phase} phase`,
      plan.week && plan.weeks && `week ${plan.week} of ${plan.weeks}`].filter(Boolean).join(" · ");
    const toGo = Math.round((d(plan.end) - d(today)) / 864e5);
    $("#plan-countdown").innerHTML = toGo >= 0
      ? `<b>${toGo}</b> day${toGo === 1 ? "" : "s"}<span>to race day · ${dfmt(d(plan.end), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</span>` : "";

    // phase timeline, proportional to each phase's length
    const t0 = d(plan.start), t1 = d(plan.end), span = Math.max(1, t1 - t0);
    $("#plan-phases").innerHTML = (plan.phases || []).map((p) => {
      const days = Math.max(1, (d(p.end) - d(p.start)) / 864e5 + 1);
      const cls = p.start <= today && today <= p.end ? "now" : p.end < today ? "done" : "";
      const label = days >= 10 || cls === "now" ? `<span>${PHASE_NAMES[p.phase] || p.phase}</span>` : "";
      return `<div class="seg ${cls}" style="flex:${days}" title="${PHASE_NAMES[p.phase] || p.phase}: ${dfmt(d(p.start))} – ${dfmt(d(p.end))}">${label}</div>`;
    }).join("") + `<div class="today" style="left:calc(${Math.min(100, Math.max(0, ((d(today) - t0) / span) * 100))}% - 1px)" title="Today"></div>`;

    // this calendar week and next (Mon–Sun). Coach lists today onwards; the days already gone this week
    // come from what it had planned for them (state.earlier). A day is done if Garmin says so or you ran that day.
    const ranOn = state.ranOn = new Set(all.map((r) => dayKey(r.date)));
    const gymOn = new Set(allSessions().map((x) => dayKey(x.date)));
    const runsOn = new Map();
    for (const r of all) { const k = dayKey(r.date); runsOn.set(k, [...(runsOn.get(k) || []), r]); }
    const coach = plan.workouts || [];
    const planned = [...(state.earlier || []).filter((w) => !coach.some((c) => c.date === w.date)), ...coach];
    const lastPlanned = coach.at(-1)?.date || today;
    const mon = mondayOf(d(today));
    const days = state.schedDays = [...Array(14)].map((_, i) => {
      const x = new Date(mon); x.setDate(x.getDate() + i);
      const k = dayKey(x), ws = planned.filter((w) => w.date === k);
      return { k, w: ws.find((w) => !w.rest) || ws[0] || null, runs: runsOn.get(k) || [] };
    });
    renderWeekTotal(planned, days[0].k, days[6].k, all, today, ranOn);
    const tile = (x, i) => {
      const { k, w, runs } = x, isToday = k === today, past = k < today;
      const rest = !w || w.rest, ran = runs.length > 0;
      const done = ran || (!rest && /^COMPLETE/.test(w.status || ""));
      const skipped = !done && !rest && isSkipped(w);
      const missed = !done && !rest && !skipped && past;
      const notYet = !w && !ran && k > lastPlanned;
      const tags = [];
      if (done) tags.push('<span class="tag ok">✓ Done</span>');
      else if (skipped) tags.push('<span class="tag skip">Skipping</span>');
      else if (missed) tags.push('<span class="tag miss">Missed</span>');
      if (!rest && w.key) tags.push('<span class="tag">Key</span>');
      if (!rest && w.long) tags.push('<span class="tag">Long run</span>');
      if (gymOn.has(k)) tags.push('<span class="tag st">Strength</span>');
      let body;
      if (ran) {   // what you actually did, with the plan underneath
        const m = runs.reduce((t, r) => t + r.distance_m, 0), s = runs.reduce((t, r) => t + (r.duration_s || 0), 0);
        const paced = runs.filter((r) => !noPace(r)), pm = paced.reduce((t, r) => t + r.distance_m, 0);
        const pace = pm ? fmtPace(paced.reduce((t, r) => t + r.duration_s, 0) / (pm / perUnit())) : "";
        body = `<div class="wname">${escapeHtml(runs.length === 1 ? runs[0].label || runs[0].name || "Run" : `${runs.length} runs`)}</div>
          <div class="wrun">${dist(m, 2)} ${state.unit} · ${fmtDur(s)}${pace ? ` · ${pace} /${state.unit}` : ""}</div>
          ${!rest ? `<div class="wdur">Planned: ${escapeHtml(w.name)}${w.est_m ? ` · ≈${dist(w.est_m)} ${state.unit}` : ""}</div>` : ""}`;
      } else if (!rest) {
        body = `<div class="wname">${escapeHtml(w.name)}</div>
          ${w.description ? `<div class="wdesc">${escapeHtml(nice(w.description))}</div>` : ""}
          ${w.duration_s || w.est_s ? `<div class="wdur">${mins(w.est_s || w.duration_s)}${w.est_m ? ` · ≈${dist(w.est_m)} ${state.unit}` : ""}</div>` : ""}`;
      } else body = `<div class="wname">${notYet ? "Not planned yet" : "Rest day"}</div>`;
      const date = d(k), open = ran || !rest;
      const attrs = open ? ` role="button" tabindex="0" data-day="${i}" aria-label="${ran ? "Show the run" : `Show details for ${escapeHtml(w.name)}`}, ${dfmt(date, { weekday: "long", day: "numeric", month: "long" })}"` : "";
      const cls = ["day", rest && !ran && "rest", notYet && "notyet", isToday && "today", past && "past", done && "done",
        skipped && "skipped", missed && "missed", open && "clickable"].filter(Boolean).join(" ");
      return `<div class="${cls}"${attrs}>
        <div class="dow"><span>${dfmt(date, { weekday: "short", day: "numeric" })}</span>${isToday ? "<em>Today</em>" : ""}</div>
        ${body}<div class="tags">${tags.join("")}</div></div>`;
    };
    const range = (a, b) => `${dfmt(d(a), { day: "numeric", month: "short" })} – ${dfmt(d(b), { day: "numeric", month: "short" })}`;
    $("#plan-week").innerHTML = [0, 1].map((n) => `
      <h3 class="week-h">${n ? "Next week" : "This week"} <span>${range(days[n * 7].k, days[n * 7 + 6].k)}</span></h3>
      <div class="week">${days.slice(n * 7, n * 7 + 7).map((x, j) => tile(x, n * 7 + j)).join("")}</div>`).join("");
  }

  // Weekly total (Mon–Sun) = what you've actually run this week + estimates for the workouts still to come.
  // A day you've already run counts its real distance; missed past workouts count nothing.
  function renderWeekTotal(planned, first, last, all, today, ranOn) {
    const ws = planned.filter((w) => w.date >= first && w.date <= last);
    if (!ws.length) { $("#plan-total").innerHTML = ""; return; }
    const doneRuns = all.filter((r) => { const k = dayKey(r.date); return k >= first && k <= last && k <= today; });
    const doneM = doneRuns.reduce((t, r) => t + r.distance_m, 0);
    const doneS = doneRuns.reduce((t, r) => t + (r.duration_s || 0), 0);
    const upcoming = ws.filter((w) => !w.rest && (w.date > today || (w.date === today && !ranOn.has(today))));
    const ahead = upcoming.filter((w) => !isSkipped(w));      // workouts you've said you'll skip count nothing
    const skippedN = upcoming.length - ahead.length;
    const planM = ahead.reduce((t, w) => t + (w.est_m || 0), 0);
    const planS = ahead.reduce((t, w) => t + (w.est_s || w.duration_s || 0), 0);
    const missed = ws.filter((w) => !w.rest && w.date < today && !ranOn.has(w.date) && !isSkipped(w)).length;
    const total = doneM + planM;
    const gymWeek = allSessions().filter((x) => { const k = dayKey(x.date); return k >= first && k <= last; });
    // last Mon–Sun, for context
    const lastStart = new Date(first + "T00:00"); lastStart.setDate(lastStart.getDate() - 7);
    const prevM = all.filter((r) => r.date >= lastStart && dayKey(r.date) < first).reduce((t, r) => t + r.distance_m, 0);
    const pct = (m) => (total ? (m / total) * 100 : 0);
    const n = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;
    // training load by Sunday if you do the rest of the plan: this week vs the average of it and the 3 weeks before
    const monday = new Date(first + "T00:00"), back3 = new Date(monday); back3.setDate(back3.getDate() - 21);
    const prev3 = all.filter((r) => r.date >= back3 && r.date < monday).reduce((t, r) => t + r.distance_m, 0);
    const chronic = (prev3 + total) / 4;
    const endDay = "Sunday";
    const load = chronic > 0 ? { a: total, c: chronic, v: total / chronic, end: endDay,
      what: "This week (done + planned)", avg: "average of this week and the 3 before" } : null;
    // and the next 7 days from today, as planned: today's run (or today's workout if you haven't run yet) + the 6 days after
    const end7 = (() => { const x = new Date(today + "T00:00"); x.setDate(x.getDate() + 6); return x; })();
    const runsToday = all.filter((r) => dayKey(r.date) === today);
    const ahead7 = planned.filter((w) => !w.rest && !isSkipped(w) && w.date <= dayKey(end7)
      && (w.date > today || (w.date === today && !ranOn.has(today))));
    const total7 = runsToday.reduce((t, r) => t + r.distance_m, 0) + ahead7.reduce((t, w) => t + (w.est_m || 0), 0);
    const from21 = new Date(today + "T00:00"); from21.setDate(from21.getDate() - 21);
    const prev21 = all.filter((r) => r.date >= from21 && dayKey(r.date) < today).reduce((t, r) => t + r.distance_m, 0);
    const chronic7 = (prev21 + total7) / 4;
    const unplanned7 = dayKey(end7) > (planned.at(-1)?.date || today);
    const load7 = chronic7 > 0 ? { a: total7, c: chronic7, v: total7 / chronic7, end: dfmt(end7, { weekday: "long" }),
      what: "Next 7 days (today + planned)", avg: "average of these 7 days and the 21 before" } : null;
    const nowLoad = acwrSeries(all).at(-1);
    state.weekLoads = { week: load, next: load7, now: nowLoad };
    const loadRow = (k, label, l, note = "") => l ? `<div class="wt-load-row" data-load="${k}" tabindex="0">
        <span class="wt-sub">${label}</span>
        <span class="load-chip ${acwrZone(l.v)[0]}">≈${l.v.toFixed(2)} by ${l.end} · ${acwrZone(l.v)[1]}</span>
        ${loadMeter(l.v, nowLoad?.v)}${note}</div>` : "";
    $("#plan-total").innerHTML = `
      <div class="wt-head">
        <div><span class="wt-label">This week</span><b>≈${dist(total)} ${state.unit}</b><span class="wt-time">${mins(doneS + planS)}</span></div>
        <div class="wt-prev">Last week ${dist(prevM)} ${state.unit}</div>
      </div>
      ${load || load7 ? `<div class="wt-load">
        <div class="wt-load-h"><span class="wt-label">Training load</span>
          ${nowLoad ? `<span class="wt-time" data-load="now" tabindex="0">now ${nowLoad.v.toFixed(2)} (last 7 days)</span>` : ""}</div>
        ${loadRow("week", "This week", load)}
        ${loadRow("next", "Next 7 days", load7, unplanned7 ? `<span class="wt-time">not all planned yet</span>` : "")}
      </div>` : ""}
      <div class="wt-bar" role="img" aria-label="${dist(doneM)} ${state.unit} done, about ${dist(planM)} ${state.unit} planned">
        <div class="wt-done" style="width:${pct(doneM)}%"></div><div class="wt-plan" style="width:${pct(planM)}%"></div>
      </div>
      <div class="wt-legend">
        <span><i class="wt-done"></i>${dist(doneM)} ${state.unit} done · ${n(doneRuns.length, "run")}</span>
        <span><i class="wt-plan"></i>≈${dist(planM)} ${state.unit} planned · ${n(ahead.length, "workout")}</span>
        ${skippedN ? `<span>${n(skippedN, "workout")} skipped</span>` : ""}
        ${missed ? `<span>${n(missed, "missed workout")}</span>` : ""}
        ${gymWeek.length ? `<span><i class="st"></i>${n(gymWeek.length, "strength session")} · ${mins(gymWeek.reduce((t, x) => t + x.duration_s, 0))}</span>` : ""}
      </div>`;
  }

  function loadMeter(v, now) {
    const lo = 0.5, hi = 2.0, x = (u) => `${(100 * (Math.min(hi, Math.max(lo, u)) - lo)) / (hi - lo)}%`;
    return `<span class="meter" aria-hidden="true">
      <i class="z low" style="left:0;width:${x(0.8)}"></i><i class="z ok" style="left:${x(0.8)};width:calc(${x(1.3)} - ${x(0.8)})"></i>
      <i class="z high" style="left:${x(1.3)};width:calc(${x(1.5)} - ${x(1.3)})"></i><i class="z risk" style="left:${x(1.5)};right:0"></i>
      ${now != null ? `<i class="mk now" style="left:${x(now)}" title="now"></i>` : ""}<i class="mk" style="left:${x(v)}"></i></span>`;
  }

  // ---------- workout detail (steps, like Garmin Connect's workout page) ----------
  const STEP_CLASS = { warmup: "easy", cooldown: "easy", interval: "hard", recovery: "rec", rest: "rec" };
  // Pace range plus its average (the pace halfway between the two ends), e.g. "4:52–5:24 /km · avg 5:08 /km".
  const speedTxt = (s, html = true) => {
    if (!s.fast) return s.hr || "No target";
    const a = perUnit() / s.fast, b = perUnit() / s.slow;
    if (Math.abs(a - b) < 0.5) return `${fmtPace(a)} /${state.unit}`;
    const avg = `avg ${fmtPace((a + b) / 2)} /${state.unit}`;
    return `${fmtPace(a)}–${fmtPace(b)} /${state.unit} · ${html ? `<span class="avg">${avg}</span>` : avg}`;
  };
  const approx = (m) => (m ? `≈${dist(m, 2)} ${state.unit}` : "");
  const stepEnd = (s) => s.end === "time" ? fmtDur(s.seconds) : s.end === "distance" ? `${dist(s.metres, 2)} ${state.unit}` : "Lap button";
  function flatten(steps) {   // expand repeats for the effort profile
    const out = [];
    for (const s of steps) {
      if (s.kind !== "repeat") { out.push(s); continue; }
      for (let k = 0; k < s.times; k++) {
        const kids = flatten(s.steps);
        out.push(...(k === s.times - 1 && s.skip_last_rest ? kids.slice(0, -1) : kids));
      }
    }
    return out;
  }
  function stepRow(s) {
    const est = s.end === "distance" ? (s.est_s ? `≈${fmtDur(s.est_s)}` : "") : approx(s.est_m);
    return `<li class="step ${STEP_CLASS[s.kind] || "hard"}">
      <div class="s-main"><b>${escapeHtml(s.label)}</b><span>${stepEnd(s)}</span></div>
      <div class="s-sub"><span>${speedTxt(s)}</span><span class="est">${est}${s.estimated_from === "typical" && est ? "*" : ""}</span></div>
      ${s.note ? `<div class="s-note">${escapeHtml(s.note)}</div>` : ""}</li>`;
  }
  function openWorkout(w) {
    const date = new Date(w.date + "T00:00");
    const steps = w.steps || [];
    const flat = flatten(steps).filter((s) => s.est_s);
    const total = flat.reduce((t, s) => t + s.est_s, 0) || 1;
    const speeds = flat.map((s) => (s.fast ? (s.fast + s.slow) / 2 : 0)).filter(Boolean);
    const lo = Math.min(...speeds, Infinity), hi = Math.max(...speeds, 0);
    const profile = flat.map((s) => {
      const v = s.fast ? (s.fast + s.slow) / 2 : lo;
      const h = hi > lo ? 30 + 70 * ((v - lo) / (hi - lo)) : 60;
      return `<div class="bar ${STEP_CLASS[s.kind] || "hard"}" style="flex:${s.est_s};height:${h}%" title="${escapeHtml(s.label)} · ${stepEnd(s)} · ${speedTxt(s, false)}"></div>`;
    }).join("");
    const usedTypical = JSON.stringify(steps).includes('"estimated_from":"typical"');
    const today = dayKey(new Date());
    const done = /^COMPLETE/.test(w.status || "") || !!state.ranOn?.has(w.date);
    const canSkip = !done && w.date >= today;
    const wantIdeas = !done && w.date >= today && w.est_m >= 1000 && !state.data?.demo;   // routes for runs still to do
    const list = steps.map((s) => s.kind !== "repeat" ? stepRow(s) : `
      <li class="repeat"><div class="r-h"><b>${s.label}</b><span class="est">${approx(s.est_m)}${s.est_s ? ` · ${mins(s.est_s)}` : ""}</span></div>
        <ol>${s.steps.map(stepRow).join("")}</ol>
        ${s.skip_last_rest ? '<div class="s-note">No recovery after the last rep</div>' : ""}</li>`).join("");
    const te = [w.aerobic_te && `Aerobic ${w.aerobic_te.toFixed(1)}`, w.anaerobic_te && `Anaerobic ${w.anaerobic_te.toFixed(1)}`].filter(Boolean).join(" · ");
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><div class="hint">${dfmt(date, { weekday: "long", day: "numeric", month: "long" })}</div>
        <h3 id="wkt-title">${escapeHtml(w.name)}</h3>${w.description ? `<div class="hint">${escapeHtml(nice(w.description))}</div>` : ""}</div>
        <button class="close" id="wkt-close" aria-label="Close">✕</button></div>
      <div class="w-stats">
        <div><span>Time</span><b>${mins(w.est_s || w.duration_s)}</b></div>
        <div><span>Distance</span><b>${w.est_m ? `≈${dist(w.est_m)} ${state.unit}` : "–"}</b></div>
        ${te ? `<div><span>Training effect</span><b>${te}</b></div>` : ""}
      </div>
      ${canSkip || isSkipped(w) ? `<div class="allout skipbox">
        <label class="switch"><input type="checkbox" id="skip-w" ${isSkipped(w) ? "checked" : ""}><span class="knob" aria-hidden="true"></span>
          <span><b>I'm skipping this one</b><small>Leaves it out of this week's distance estimate and training load. Garmin Coach isn't told.</small></span></label>
      </div>` : ""}
      ${flat.length ? `<div class="profile" aria-hidden="true">${profile}</div>` : ""}
      ${list ? `<ol class="steps">${list}</ol>` : ""}
      ${steps.length ? `<p class="foot">Distances are estimates: each step's time at the average of its pace range${usedTypical ? ". *No pace target, so this uses your average pace over the last 4 weeks" : ""}.</p>` : ""}
      ${wantIdeas ? `<section class="w-ideas" id="w-ideas">
        <button type="button" class="w-ideas-row" id="w-ideas-toggle" aria-expanded="false" aria-controls="w-ideas-body">
          <svg class="wr-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M12 19h4.5a3.5 3.5 0 0 0 0-7h-8a3.5 3.5 0 0 1 0-7H12"/></svg>
          <span class="wr-text"><b>Route ideas · ${dist(Math.round(w.est_m / 100) * 100)} ${state.unit}</b><small id="w-ideas-sub">Plan from where you are</small></span>
          <svg class="wr-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
        <div class="w-ideas-body" id="w-ideas-body" hidden><p class="hint" hidden></p><div class="ideas"></div>
        <div class="map" role="img" aria-label="Map of the chosen route, coloured by workout step" hidden></div>
        <div class="step-key" hidden></div></div></section>` : ""}`;
    if (wantIdeas) workoutIdeasBox(w);
    const m = $("#wkt"); m.hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").focus();
    $("#wkt-close").onclick = closeWorkout;
    if ($("#skip-w")) $("#skip-w").onchange = async (e) => {
      const skip = e.target.checked;
      $("#wkt-body").classList.add("busy");
      try {
        const { how, body } = await saveEdit({ kind: "skip", date: w.date, name: w.name, skip });
        if (body?.skipped) state.skipped = new Set(body.skipped);
        else state.skipped[skip ? "add" : "delete"](skipKey(w));
        applySkips();
        render();                       // week total, training load and tiles update straight away
      } catch (err) {
        e.target.checked = !skip;
        alert(`Couldn't save: ${err.message}`);
      } finally { $("#wkt-body").classList.remove("busy"); }
    };
  }
  // ---------- run details (Runs page) ----------
  const tagLabel = (t) => state.data?.tag_labels?.[t] || t.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  const tagPills = (r) => (r.tags || []).map((t) => `<span class="pill t-${escapeHtml(t)}">${escapeHtml(tagLabel(t))}</span>`).join("")
    + (r.all_out && !(r.tags || []).includes("race") ? `<span class="pill t-race">All-out</span>` : "");
  const SOURCE_TXT = {
    you: "Set by you.",
    strava: "From the run type in Strava.",
    your_tags: "From the tags you set on this run (tag it Race to count it).",
    title: "Guessed from the title (this run isn't in your Strava data).",
  };
  // ---------- route map (OpenStreetMap tiles + the route drawn on top; no map library) ----------
  const TILE = 256;
  const project = (lat, lon, z) => {            // Web Mercator: degrees -> world pixels at zoom z
    const n = TILE * 2 ** z, s = Math.sin((lat * Math.PI) / 180);
    return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
  };
  // The map: OpenFreeMap's vector map (OpenStreetMap data, no key needed) drawn in the browser by MapLibre, recoloured
  // to sit on the dashboard's cards. If MapLibre or the style can't load, it falls back to plain OpenStreetMap tiles.
  const OFM = (s) => `https://tiles.openfreemap.org/styles/${s}`;
  const MAP_SKINS = {
    quiet: { vector: true, light: OFM("positron"), dark: OFM("dark") },
    osm: { light: (x, y, z) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png` },
  };
  const darkUI = () => matchMedia("(prefers-color-scheme: dark)").matches;
  let mlLoading;
  const loadMapLibre = () => window.maplibregl ? Promise.resolve() : (mlLoading ||= new Promise((res, rej) => {
    const dir = "/static/vendor/maplibre", css = document.createElement("link");   // MapLibre 5.24.1, kept in the app
    css.rel = "stylesheet"; css.href = `${dir}/maplibre-gl.css`; document.head.append(css);
    const js = document.createElement("script");
    js.src = `${dir}/maplibre-gl.js`; js.onload = res; js.onerror = () => { mlLoading = null; rej(); };
    document.head.append(js);
  }));
  // nudge a vector style towards the dashboard: its background and water in the card's colours, parks a quiet green
  function tuneStyle(map, host, dark) {
    const land = getComputedStyle(host).getPropertyValue("--surface-2").trim() || (dark ? "#222324" : "#f0f1f3");
    const colours = dark
      ? { land, water: "#14181c", park: "#202a23", residential: "#262729" }
      : { land, water: "#b8cfe0", park: "#d6e4cc", residential: "#e8e9eb" };
    for (const l of map.getStyle().layers) {
      try {
        if (l.type === "background") map.setPaintProperty(l.id, "background-color", colours.land);
        else if (l.type !== "fill") continue;
        else if (/^water/.test(l.id)) map.setPaintProperty(l.id, "fill-color", colours.water);
        else if (/park|wood|grass|forest|meadow/.test(l.id)) map.setPaintProperty(l.id, "fill-color", colours.park);
        else if (/residential|ice_shelf|pier/.test(l.id)) map.setPaintProperty(l.id, "fill-color", /residential/.test(l.id) ? colours.residential : colours.land);
      } catch { /* layer without that property */ }
    }
  }
  // mkey: the run or walk whose photos are pinned on the map ("run:<id>"), if any
  async function drawRoute(host, key, mkey) {
    let pts = host._pts;
    if (!pts) try {
      const res = await fetch(`/api/tracks/${encodeURIComponent(key)}`);
      if (!res.ok) throw new Error();
      pts = host._pts = await res.json();
    } catch { host.remove(); return; }
    if (!host.isConnected || pts.length < 2) { host.remove(); return; }
    host._map?.remove(); host._map = null;
    const W = host.clientWidth, H = host.clientHeight, pad = 24;
    const lats = pts.map((p) => p[0]), lons = pts.map((p) => p[1]);
    const [s0, n0, w0, e0] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    const latC = (s0 + n0) / 2, lonC = (w0 + e0) / 2;
    let skinKey = "quiet", skin = MAP_SKINS.quiet;
    const dark = darkUI();
    let base = "", toXY, zoom;
    if (skin.vector) {
      try {
        await loadMapLibre();
        host.innerHTML = `<div class="vmap"></div>`;
        const map = host._map = new maplibregl.Map({ container: host.firstChild, style: (dark && skin.dark) || skin.light,
          bounds: [[w0, s0], [e0, n0]], fitBoundsOptions: { padding: pad + 4 }, interactive: false, attributionControl: false,
          fadeDuration: 0 });
        await new Promise((res, rej) => { map.once("load", res); map.once("error", rej); });
        tuneStyle(map, host, dark);
        toXY = (p) => { const q = map.project([p[1], p[0]]); return [q.x, q.y]; };
        zoom = Math.round(map.getZoom());
      } catch { skinKey = "osm"; skin = MAP_SKINS.osm; host.innerHTML = ""; }
    }
    if (!skin.vector) {
      host.innerHTML = "";
      let z = 17;                                    // the closest zoom that fits the whole route
      for (; z > 3; z--) {
        const [x1, y1] = project(n0, w0, z), [x2, y2] = project(s0, e0, z);
        if (x2 - x1 <= W - 2 * pad && y2 - y1 <= H - 2 * pad) break;
      }
      const [cx1, cy1] = project(n0, w0, z), [cx2, cy2] = project(s0, e0, z);
      const ox = (cx1 + cx2) / 2 - W / 2, oy = (cy1 + cy2) / 2 - H / 2;   // world pixel at the map's top-left
      // Sharper tiles on high-density screens: fetch one zoom level up and show them at half size.
      const tz = Math.min(19, z + (devicePixelRatio > 1 ? 1 : 0)), k = 2 ** (tz - z), size = TILE / k, n = 2 ** tz;
      for (let ty = Math.floor(oy / size); ty * size < oy + H; ty++) {
        for (let tx = Math.floor(ox / size); tx * size < ox + W; tx++) {
          if (ty < 0 || ty >= n) continue;
          base += `<img src="${skin.light(((tx % n) + n) % n, ty, tz)}" alt="" loading="lazy"
            style="left:${tx * size - ox}px;top:${ty * size - oy}px;width:${size}px;height:${size}px">`;
        }
      }
      base = `<div class="tiles">${base}</div>`;
      toXY = (p) => { const [x, y] = project(p[0], p[1], z); return [x - ox, y - oy]; };
      zoom = z;
    }
    const xy = pts.map(toXY);
    const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    // a marker at each whole km/mile, in your units
    const marks = [];
    for (let i = 1, next = perUnit(); i < pts.length; i++) {
      if (pts[i][2] >= next) { marks.push([xy[i], Math.round(next / perUnit())]); next += perUnit(); }
    }
    const every = Math.max(1, Math.ceil(marks.length / 12));   // don't crowd long runs
    const [sx, sy] = xy[0], [fx, fy] = xy.at(-1);
    // the finish as a chequered flag disc, like Strava's
    const flag = `<g class="finish"><circle cx="${fx}" cy="${fy}" r="7.5"/>
        <clipPath id="fin-clip"><circle cx="${fx}" cy="${fy}" r="6"/></clipPath>
        <g clip-path="url(#fin-clip)">${[0, 1, 2, 3].flatMap((i) => [0, 1, 2, 3].map((j) => (i + j) % 2
          ? `<rect x="${fx - 6 + i * 3}" y="${fy - 6 + j * 3}" width="3" height="3"/>` : "")).join("")}</g></g>`;
    host.className = `map skin-${skinKey}${dark && !skin.vector ? " filtered" : ""}`;
    host.insertAdjacentHTML("beforeend", `${base}
      <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
        <polyline points="${line}" class="route-halo"/><g class="route-g"><polyline points="${line}" class="route"/></g>
        ${marks.filter((_, i) => (i + 1) % every === 0).map(([[x, y], km]) => `<g class="km"><circle cx="${x}" cy="${y}" r="7.5"/><text x="${x}" y="${y + 3}">${km}</text></g>`).join("")}
        ${flag}<circle cx="${sx}" cy="${sy}" r="6" class="start"/>
      </svg>
      <div class="map-credit"><a href="https://www.openstreetmap.org/#map=${zoom}/${latC.toFixed(5)}/${lonC.toFixed(5)}" target="_blank" rel="noopener">Open map ↗</a> ·
        ${skin.vector ? `<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · ` : ""}© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></div>`);
    host.setAttribute("aria-label", `Map of the route: ${dist(pts.at(-1)[2], 2)} ${state.unit}, start in green, finish chequered`);
    host._toXY = toXY; host._mkey = mkey; host._line = line; host._xy = xy;
    host._recolour?.();                              // drawn after a colour was picked
    drawPins(host);
  }
  // ----- the route coloured by pace, heart rate or gradient (from the run's detail, streams.py) -----
  const ROUTE_BY = [["", "Route"], ["pace", "Pace"], ["hr", "Heart rate"], ["grade", "Gradient"]];
  const routeByBar = (r) => (canAnalyse(r) ? `<div class="r-by"><div class="seg small" role="group" aria-label="Colour the route by">${ROUTE_BY.map(([k, t]) =>
    `<button type="button" data-rby="${k}" aria-pressed="${!k}" class="${k ? "" : "on"}">${t}</button>`).join("")}</div><div class="r-key" aria-live="polite"></div></div>` : "");
  // what each colour stands for: { v: a value for each point of the detail, edges: where one colour ends and the next
  // begins, cls: each colour's class, names: what the key says }, or a sentence when there's nothing to show
  function routeScale(D, by) {
    const n = D.t.length, U = perUnit();
    if (by === "hr") {
      if (!D.hr) return "There's no heart rate in this run.";
      const v = D.hr, seen = v.filter((x) => x != null).sort((a, b) => a - b), at = (f) => seen[Math.round(f * (seen.length - 1))];
      const e = D.zones ? D.zones.slice(1) : [...new Set([0.2, 0.4, 0.6, 0.8].map(at))];
      return { v, edges: e, cls: [..."12345"].map((k) => `rz${k}`), unit: "bpm",
        names: [...e, null].map((x, i) => `${D.zones ? `Z${i + 1} ` : ""}${i === 0 ? `under ${e[0]}` : x == null ? `${e[i - 1]}+` : `${e[i - 1]}–${x - 1}`}`) };
    }
    if (by === "grade") {
      if (!D.grade) return "There are no heights in this run, so no gradient.";
      return { v: D.grade, edges: [-3, -1, 1, 3], cls: ["rg1", "rg2", "rg3", "rg4", "rg5"], unit: "",
        names: ["Down 3%+", "Down 1–3%", "Flat", "Up 1–3%", "Up 3%+"] };
    }
    // pace: evened out over about 100 m, then in four parts, a quarter of the run each
    const v = D.d.map((m, i) => { let a = i, b = i; while (a > 0 && m - D.d[a] < 50) a--; while (b < n - 1 && D.d[b] - m < 50) b++;
      const run = D.d[b] - D.d[a]; return run > 5 ? (D.t[b] - D.t[a]) / (run / U) : null; });
    const seen = v.filter((x) => x != null).sort((a, b) => a - b);
    if (!seen.length) return "There's no pace in this run.";
    const e = [...new Set([0.25, 0.5, 0.75].map((f) => Math.round(seen[Math.round(f * (seen.length - 1))] / 5) * 5))];
    return { v, edges: e, cls: ["rp4", "rp3", "rp2", "rp1"], unit: `/${state.unit}`,
      names: [...e, null].map((x, i) => (i === 0 ? `under ${fmtPace(e[0])}` : x == null ? `${fmtPace(e[i - 1])}+` : `${fmtPace(e[i - 1])}–${fmtPace(x)}`)) };
  }
  function colourRoute(host, key, D, by) {
    const g = host.querySelector(".route-g"); if (!g || !host._xy) return;
    host.classList.toggle("by", !!by);
    const plain = `<polyline points="${host._line}" class="route"/>`;
    if (!by) { g.innerHTML = plain; key.innerHTML = ""; return; }
    const S = routeScale(D, by);
    if (typeof S === "string") { g.innerHTML = plain; host.classList.remove("by"); key.textContent = S; return; }
    // the saved route and the detail measure the run slightly differently, so they're matched by how far through it is
    const pts = host._pts, k = D.d.at(-1) / pts.at(-1)[2]; let j = 0, out = "", from = 0, was = null;
    const flush = (to) => { if (was != null && to > from) out += `<polyline class="route ${S.cls[was]}" points="${host._xy.slice(from, to + 1).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}"/>`; };
    for (let i = 1; i < pts.length; i++) {
      const m = ((pts[i - 1][2] + pts[i][2]) / 2) * k; while (j < D.d.length - 1 && D.d[j] < m) j++;
      const v = S.v[j], bin = v == null ? was ?? 0 : S.edges.filter((e) => v >= e).length;
      if (bin !== was) { flush(i - 1); from = i - 1; was = bin; }
    }
    flush(pts.length - 1);
    g.innerHTML = out;
    key.innerHTML = S.names.map((t, i) => `<span><i class="${S.cls[i]}"></i>${t}</span>`).join("") + (S.unit ? `<span class="u">${S.unit}</span>` : "");
  }
  function routeByButtons(r) {
    const bar = $("#wkt-body .r-by"), host = $("#r-map"); if (!bar || !host) return;
    const key = bar.querySelector(".r-key"); let by = "", D = null;
    host._recolour = () => { if (by && D) colourRoute(host, key, D, by); };
    bar.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-rby]"); if (!b) return;
      by = b.dataset.rby;
      bar.querySelectorAll("[data-rby]").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b); });
      if (by && !D) {
        key.textContent = "Loading this run…";
        try { D = await runDetail(r); } catch (err) { if (by) key.textContent = err.message; return; }
      }
      if (bar.isConnected) colourRoute(host, key, D, by);
    });
  }
  // photos pinned where they were taken, as small round pictures on the route; tap one to see it
  function drawPins(host) {
    host.querySelectorAll(".m-pin").forEach((x) => x.remove());
    if (!host._toXY || !host._mkey) return;
    const W = host.clientWidth, H = host.clientHeight;
    mediaOf(host._mkey).forEach((m, i) => {
      if (!m.pin) return;
      const [x, y] = host._toXY([m.pin[0], m.pin[1]]);
      if (x < 0 || y < 0 || x > W || y > H) return;
      host.insertAdjacentHTML("beforeend", `<button type="button" class="m-pin" data-media="${escapeHtml(host._mkey)}" data-mi="${i}"
        style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px" aria-label="${m.kind === "video" ? "Video" : "Photo"} ${i + 1}, taken here">${m.kind === "video"
          ? `<video src="${mediaSrc(m)}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${mediaSrc(m)}" alt="">`}</button>`);
    });
  }
  // Pin a photo by hand (Strava's copies don't say where they were taken): tap the route where you took it
  async function pinOnRoute(key, m, done) {
    const act = findAct(key.split(":").slice(1).join(":"));
    if (!act?.track) return;
    const p = openPanel("gpin");
    p.firstElementChild.innerHTML = `<header class="gp-top"><button type="button" data-a="close">Cancel</button><h3>Where was it taken?</h3><span></span></header>
      <div class="pin-body"><p class="hint pin-help">Tap the route where you took it.</p>
        <div class="map" role="application" aria-label="Map of the route: tap where it was taken" style="height:min(62vh,560px)"></div></div>`;
    const host = p.querySelector(".map"), help = p.querySelector(".pin-help");
    p.addEventListener("click", (e) => { if (e.target.closest("[data-a=close]")) closePanel(p); });
    await drawRoute(host, act.track);
    host.addEventListener("click", async (e) => {
      if (!host._toXY || e.target.closest("a")) return;
      const b = host.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      let best = null, bd = Infinity;
      for (const pt of host._pts) { const [px, py] = host._toXY(pt), d = (px - x) ** 2 + (py - y) ** 2; if (d < bd) { bd = d; best = pt; } }
      if (!best || bd > 50 * 50) { help.textContent = "Tap on the route line itself."; return; }
      help.textContent = "Saving…";
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(key)}/${m.id}/pin`, { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: [best[0], best[1]] }) });
        const out = await res.json(); if (!res.ok) throw new Error(out.error || res.statusText);
        state.media = out; refreshMedia(key); closePanel(p); done?.();
      } catch (err) { help.textContent = `Couldn't save it: ${err.message}`; }
    });
  }

  // ---------- routes: ideas for a run of a given distance (planned on the server, planner.py) ----------
  const ROUTE_COLOURS = ["#fc5200", "#3b8eea", "#1fa45a"];
  const kmBetween = (a, b) => Math.hypot((b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]) * 111.32;
  function headingOf(pts) {
    const s = pts[0], f = pts.reduce((m, p) => (kmBetween(s, p) > kmBetween(s, m) ? p : m), s);
    const deg = (Math.atan2((f[1] - s[1]) * Math.cos((s[0] * Math.PI) / 180), f[0] - s[0]) * 180) / Math.PI;
    return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(((deg + 360) % 360) / 45) % 8];
  }
  function routeThumb(shape, w = 132, h = 88) {
    const c = Math.cos((shape[0][0] * Math.PI) / 180), xs = shape.map((p) => p[1] * c), ys = shape.map((p) => -p[0]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = 8, k = Math.min((w - 2 * pad) / Math.max(1e-9, x1 - x0), (h - 2 * pad) / Math.max(1e-9, y1 - y0));
    const ox = (w - (x1 - x0) * k) / 2, oy = (h - (y1 - y0) * k) / 2;
    const pts = xs.map((x, i) => [ox + (x - x0) * k, oy + (ys[i] - y0) * k]);
    return `<svg class="r-thumb" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <polyline points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}"/>
      <circle cx="${pts[0][0].toFixed(1)}" cy="${pts[0][1].toFixed(1)}" r="3.5"/></svg>`;
  }
  // ---------- your paths: the network of roads you run (built on the server, paths.py) ----------
  async function renderPaths() {
    const host = $("#paths-map"), net = state.paths;
    if (!host || !net) return;
    const segs = net.segments || [];
    const km = segs.reduce((t, s) => t + s.length_m, 0), often = segs.filter((s) => s.runs >= 3);
    $("#paths-hint").textContent = segs.length
      ? `${dist(km)} ${state.unit} of paths from your runs · ${dist(often.reduce((t, s) => t + s.length_m, 0))} ${state.unit} you've run 3+ times`
      : "";
    $("#paths-legend").hidden = !segs.length;
    if (!segs.length) { host.hidden = true; return; }
    host.hidden = false;
    const dark = darkUI();
    if (host._net === net && host._dark === dark && host._map) {   // already drawn: just update the chosen idea
      if (host._shown !== `${state.ideasKey}|${state.ideaSel}|${!!state.ideas}`) showIdea(true);
      return;
    }
    host._map?.remove(); host._map = null; host._net = net; host._dark = dark;
    try { await loadMapLibre(); } catch { host.textContent = "The map couldn't load."; return; }
    const geo = { type: "FeatureCollection", features: segs.map((s) => ({ type: "Feature",
      properties: { id: s.id, runs: s.runs, length: s.length_m, last: s.last },
      geometry: { type: "LineString", coordinates: s.pts.map(([la, lo]) => [lo, la]) } })) };
    // open on the paths you use most (5+ runs), not one-off trips elsewhere
    const most = segs.filter((s) => s.runs >= 5);
    const box = (most.length ? most : often.length ? often : segs).flatMap((s) => s.pts);
    const lats = box.map((p) => p[0]), lons = box.map((p) => p[1]);
    const map = host._map = new maplibregl.Map({ container: host, style: dark ? OFM("dark") : OFM("positron"),
      bounds: [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], fitBoundsOptions: { padding: 30 },
      attributionControl: false, cooperativeGestures: matchMedia("(pointer: coarse)").matches,
      dragRotate: false, pitchWithRotate: false });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("load", () => {
      tuneStyle(map, host, dark);
      map.addSource("paths", { type: "geojson", data: geo });
      const w = ["interpolate", ["linear"], ["get", "runs"], 1, 2, 3, 3, 10, 5.5];
      map.addLayer({ id: "paths-casing", type: "line", source: "paths", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": dark ? "#111" : "#fff", "line-width": ["+", w, 2.5], "line-opacity": ["interpolate", ["linear"], ["get", "runs"], 1, 0.3, 3, 0.7, 10, 0.9] } });
      map.addLayer({ id: "paths", type: "line", source: "paths", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fc5200", "line-width": w, "line-opacity": ["interpolate", ["linear"], ["get", "runs"], 1, 0.35, 3, 0.7, 10, 1] } });
      map.addLayer({ id: "paths-hit", type: "line", source: "paths", paint: { "line-width": 16, "line-opacity": 0 } });
      map.addSource("idea", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("idea-start", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "idea-casing", type: "line", source: "idea", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": dark ? "#111" : "#fff", "line-width": 8 } });
      map.addLayer({ id: "idea", type: "line", source: "idea", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fc5200", "line-width": 4.5 } });
      map.addLayer({ id: "idea-start", type: "circle", source: "idea-start",
        paint: { "circle-radius": 6, "circle-color": "#1fa45a", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      map._ready = true;
      showIdea(true);
      map.on("mouseenter", "paths-hit", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "paths-hit", () => { map.getCanvas().style.cursor = ""; });
      map.on("click", "paths-hit", (e) => {
        const f = e.features[0].properties;
        new maplibregl.Popup({ closeButton: false, className: "path-pop" }).setLngLat(e.lngLat)
          .setHTML(`<b>${dist(f.length, 2)} ${state.unit}</b> · ${f.runs >= 10 ? "10+" : f.runs} run${f.runs == 1 ? "" : "s"}<br>last ${dfmt(new Date(f.last + "T00:00"), { day: "numeric", month: "short", year: "numeric" })}`)
          .addTo(map);
      });
    });
  }
  const loadPaths = () => fetch("/api/paths").then((r) => r.json()).then((b) => { state.paths = b; render(); }).catch(() => {});

  // where you are, if the browser will say (it asks you the first time); kept for 5 minutes. null if not.
  function whereAmI() {
    if (state.here && Date.now() - state.here.t < 5 * 60e3) return Promise.resolve(state.here.at);
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise((done) => navigator.geolocation.getCurrentPosition(
      (p) => { state.here = { at: [p.coords.latitude, p.coords.longitude], t: Date.now() }; state.hereOff = false; done(state.here.at); },
      () => { state.hereOff = true; done(null); },
      { timeout: 10e3, maximumAge: 5 * 60e3, enableHighAccuracy: false }));
  }
  // asks for route ideas; while the server is still fetching OpenStreetMap's streets ("pending", which can take a couple
  // of minutes), asks again every few seconds, telling onWait so the page can say so
  async function askIdeas(body, onWait) {
    for (let tries = 0; ; tries++) {
      const r = await fetch("/api/routes/suggest", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) });
      if (!r.ok) throw new Error();
      const b = await r.json();
      if (!b.pending) return b;
      if (tries >= 12) return { routes: [], error: "OpenStreetMap is busy, so there are no streets for route ideas here yet. Try again in a few minutes." };
      onWait?.();
      await new Promise((ok) => setTimeout(ok, 3000));
    }
  }
  const OSM_WAIT = "Fetching footpaths and streets near you from OpenStreetMap (you haven't run here). This can take a minute or two…";
  // route ideas of about m metres from near where you are (the server picks the starts: see app.py). Near your usual
  // start, the ideas the server saved ahead for that distance, straight away (also when the phone won't say where
  // you are, or takes more than 3 seconds to: then the server would start from your usual start too)
  const metresApart = (a, b) => {
    const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), y = (b[0] - a[0]) * r;
    return 6371e3 * Math.hypot(x, y);
  };
  async function fetchIdeas(m, seed = 0, onWait) {
    const home = state.homeRoutes, saved = !seed && home?.home && home.routes?.[m];
    const at = await (saved ? Promise.race([whereAmI(), new Promise((ok) => setTimeout(() => ok(null), 3000))]) : whereAmI());
    if (saved && (!at || metresApart(at, home.home) <= home.near_m)) return { ...structuredClone(saved), saved: true };
    return askIdeas({ m, seed, at }, onWait);
  }
  // the saved ideas, fetched on opening and again when the plan changes (they're brought up to date with it)
  const loadHomeRoutes = () => fetch("/api/routes/home").then((r) => { askAgain(r, loadHomeRoutes, 45); return r.json(); })
    .then((b) => { state.homeRoutes = b?.routes ? b : null; }).catch(() => {});
  // where you haven't run enough for three ideas, more from OpenStreetMap's streets, from the same starts. Slower (the
  // streets may take a minute to fetch), so asked for after the first ideas are showing; res gains them, or an error
  async function topUpIdeas(res, m) {
    try {
      const b = await askIdeas({ m, top_up: { starts: res.starts, n: 3 - res.routes.length,
        avoid: res.routes.map((x) => x.pts.filter((_, i) => i % Math.ceil(x.pts.length / 300) === 0)) } });
      res.routes.push(...(b.routes || []));
      res.topped_up = !!b.routes?.length;
    } catch {}
    res.top_up = false;
    return res;
  }
  // where a set of ideas starts, in words
  function ideasFrom(res) {
    const n = res.starts?.length || 0;
    const from = { near: n > 1 ? `From ${n} places you often start near you` : "From where you often start near you",
      here: "From where you are, on roads you've run",
      osm: "From where you are, on footpaths and streets from OpenStreetMap (you haven't run here)",
      usual: `From where you usually start${state.hereOff ? " (location is off, so not from where you are)" : ""}` }[res.where] || "";
    return from + (res.top_up ? " · finding more on OpenStreetMap…" : res.topped_up ? " · and some from OpenStreetMap, as you haven't run much here" : "");
  }
  function ideaCard(x, i, sel, byTrack) {
    const done = x.runs.map((k) => byTrack.get(k)).filter(Boolean).sort((a, b) => b.date - a.date);
    return `<button type="button" class="idea${i === sel ? " on" : ""}" data-i="${i}" style="--c:${ROUTE_COLOURS[i]}">
      ${routeThumb(x.pts, 96, 64)}
      <div class="r-info"><b class="r-name">${dist(x.distance_m)} ${state.unit} ${x.kind}</b>
        <span class="r-meta">heading ${headingOf(x.pts)} · ${Math.round(x.known * 100)}% on ${x.osm ? "footpaths and quiet streets" : "roads you run often"}</span>
        <span class="r-meta">${x.osm ? "new to you · from OpenStreetMap"
          : done.length ? `you've run this ${done.length === 1 ? "once" : `${done.length} times`} · last ${dfmt(done[0].date, { day: "numeric", month: "short" })}`
          : "a new mix of your roads"}</span></div></button>`;
  }
  // a workout pop-up's route ideas, behind Show / Hide so looking at your week away from home doesn't plan routes for
  // wherever you are. They always start closed.
  async function workoutIdeasBox(w) {
    const box = $("#w-ideas"), btn = $("#w-ideas-toggle"), body = $("#w-ideas-body"), m = Math.round(w.est_m / 100) * 100;
    const sub = $("#w-ideas-sub");
    const open = (on) => {
      body.hidden = !on; btn.setAttribute("aria-expanded", on);
      if (on && !box._loaded) { box._loaded = true; workoutIdeas(w); }
    };
    btn.onclick = () => open(body.hidden);
    // the line under the title says where the ideas would come from, before you open them
    const home = state.homeRoutes, saved = home?.home && home.routes?.[m];
    if (!saved) return;
    const at = await Promise.race([whereAmI(), new Promise((ok) => setTimeout(() => ok(null), 3000))]);
    if (!box.isConnected || box._loaded) return;
    const near = at && metresApart(at, home.home) <= home.near_m;
    sub.textContent = near || !at ? `${saved.routes.length} saved from home` : "Plan from where you are";
  }
  // route ideas inside a workout's pop-up: three routes of about the workout's distance, and a map of the one picked
  // where a set of ideas came from, in a few words, for the line under the title
  const ideasSource = (res) => {
    const n = res.routes?.length || 0, routes = `${n} route${n === 1 ? "" : "s"}`;
    return res.saved ? `${n} saved from home` : `${routes} ${{ near: "from nearby starts", here: "from where you are",
      osm: "on OpenStreetMap streets", usual: "from your usual start" }[res.where] || "from where you are"}`;
  };
  async function workoutIdeas(w) {
    const box = $("#w-ideas"); if (!box) return;
    const hint = box.querySelector(".hint"), sub = $("#w-ideas-sub");
    const say = (text) => { hint.hidden = !text; hint.textContent = text || ""; };
    sub.textContent = "Planning routes…";
    let res;
    try { res = await fetchIdeas(Math.round(w.est_m / 100) * 100, 0, () => { if (box.isConnected) say(OSM_WAIT); }); }
    catch { if (box.isConnected) { sub.textContent = "Couldn't plan routes"; say("Route ideas need a connection to the server."); } return; }
    if (!box.isConnected) return;
    const ideas = res.routes || [];
    if (!ideas.length) { sub.textContent = "No routes yet"; say(res.error || "No routes of this distance near you yet."); return; }
    const byTrack = new Map(allRuns().filter((r) => r.track).map((r) => [r.track, r]));
    let sel = 0;
    sub.textContent = ideasSource(res);
    say(res.top_up ? "Finding more on OpenStreetMap…" : "");
    const list = box.querySelector(".ideas"), host = box.querySelector(".map"), stretches = workoutStretches(w);
    const key = box.querySelector(".step-key");
    if (stretches) key.innerHTML = [...new Set(stretches.map((s) => s.cls))]
      .map((c) => `<span><i style="background:${stepColour(c)}"></i>${STEP_KEY[c]}</span>`).join("")
      + `<span class="muted">steps stretched to fit the route; green dot is the start</span>`;
    const show = () => {
      list.innerHTML = ideas.map((x, i) => ideaCard(x, i, sel, byTrack)).join("");
      host.hidden = false; key.hidden = !stretches;
      drawIdeaMap(host, ideas[sel], ROUTE_COLOURS[sel], stretches);
    };
    list.onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) { sel = +b.dataset.i; show(); } };
    if (!state.paths && !state.pathsLoading) { state.pathsLoading = true; loadPaths(); }   // your paths, faint behind the route
    show();
    if (res.top_up) {
      await topUpIdeas(res, Math.round(w.est_m / 100) * 100);
      if (!box.isConnected) return;
      sub.textContent = ideasSource(res); say("");
      list.innerHTML = ideas.map((x, i) => ideaCard(x, i, sel, byTrack)).join("");
    }
  }
  // the colours of a workout's steps on a route: effort in the dashboard's blue, warm-up and cool-down a lighter blue,
  // recovery grey, like the workout's profile above its steps
  const stepColour = (cls) => cls === "easy" ? "#8cc0f5" : cls === "rec" ? "#b4bac2"
    : getComputedStyle($(".viz-root") || document.body).getPropertyValue("--series-1").trim() || "#257de0";
  const STEP_KEY = { easy: "Warm up / cool down", hard: "Effort", rec: "Recovery" };
  function workoutStretches(w) {
    const steps = flatten(w.steps || []).map((s) => ({ m: s.end === "distance" ? s.metres : s.est_m, cls: STEP_CLASS[s.kind] || "hard" }))
      .filter((s) => s.m > 0);
    return new Set(steps.map((s) => s.cls)).size > 1 ? steps : null;   // one kind of step all the way: nothing to show
  }
  // the route cut into lines coloured by the step you'd be on there, the steps stretched to fit the route's length
  function stepLines(pts, stretches) {
    const along = [0];
    for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + kmBetween(pts[i - 1], pts[i]) * 1000);
    const total = along.at(-1), scale = total / stretches.reduce((t, s) => t + s.m, 0);
    const at = (m) => {                              // the point m metres along the route
      let j = 0;
      while (j < pts.length - 2 && along[j + 1] < m) j++;
      const f = Math.min(1, Math.max(0, (m - along[j]) / Math.max(1e-9, along[j + 1] - along[j])));
      return [pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f];
    };
    const out = [];
    let from = 0;
    stretches.forEach((s, k) => {
      const to = k === stretches.length - 1 ? total : Math.min(total, from + s.m * scale);
      const line = [at(from), ...pts.filter((_, i) => along[i] > from && along[i] < to), at(to)];
      out.push({ type: "Feature", properties: { c: stepColour(s.cls) },
        geometry: { type: "LineString", coordinates: line.map(([a, b]) => [b, a]) } });
      from = to;
    });
    return out;
  }
  // a small map of one route idea, over your paths in grey; re-used as you pick another. With stretches (a workout's
  // steps), the line is coloured by step
  async function drawIdeaMap(host, x, colour, stretches) {
    host._want = { x, colour, stretches };
    const lats = x.pts.map((p) => p[0]), lons = x.pts.map((p) => p[1]);
    const bounds = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
    const apply = (map) => {
      const { x, colour, stretches } = host._want;
      map.getSource("idea").setData(stretches ? { type: "FeatureCollection", features: stepLines(x.pts, stretches) }
        : { type: "Feature", geometry: { type: "LineString", coordinates: x.pts.map(([a, b]) => [b, a]) } });
      map.getSource("idea-start").setData({ type: "Feature", geometry: { type: "Point", coordinates: [x.pts[0][1], x.pts[0][0]] } });
      map.setPaintProperty("idea", "line-color", ["coalesce", ["get", "c"], colour]);
      // coloured by step: each way drawn on its own side of the road, so the way back doesn't hide the way out
      map.setPaintProperty("idea", "line-offset", stretches ? 2.6 : 0);
      map.setPaintProperty("idea", "line-width", stretches ? 3.4 : 4);
      map.setPaintProperty("idea-casing", "line-width", stretches ? 10.5 : 7.5);
      const ls = x.pts.map((p) => p[0]), os = x.pts.map((p) => p[1]);
      map.fitBounds([[Math.min(...os), Math.min(...ls)], [Math.max(...os), Math.max(...ls)]], { padding: 28, duration: 300 });
    };
    if (host._map) { if (host._map._ready) apply(host._map); return; }
    try { await loadMapLibre(); } catch { host.hidden = true; return; }
    if (!host.isConnected || host._map) return;
    const dark = darkUI();
    const map = host._map = new maplibregl.Map({ container: host, style: dark ? OFM("dark") : OFM("positron"), bounds,
      fitBoundsOptions: { padding: 28 }, attributionControl: { compact: true }, cooperativeGestures: matchMedia("(pointer: coarse)").matches,
      dragRotate: false, pitchWithRotate: false, fadeDuration: 0 });
    map.touchZoomRotate.disableRotation();
    map.on("load", () => {
      tuneStyle(map, host, dark);
      host.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      const segs = state.paths?.segments || [];
      map.addSource("paths", { type: "geojson", data: { type: "FeatureCollection", features: segs.map((s) => ({ type: "Feature",
        properties: { runs: s.runs }, geometry: { type: "LineString", coordinates: s.pts.map(([a, b]) => [b, a]) } })) } });
      map.addLayer({ id: "paths", type: "line", source: "paths", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": dark ? "#8a9099" : "#7d848c", "line-width": ["interpolate", ["linear"], ["get", "runs"], 1, 1.5, 10, 3.5], "line-opacity": 0.3 } });
      map.addSource("idea", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("idea-start", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "idea-casing", type: "line", source: "idea", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": dark ? "#111" : "#fff", "line-width": 7.5 } });
      map.addLayer({ id: "idea", type: "line", source: "idea", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fc5200", "line-width": 4 } });
      map.addLayer({ id: "idea-start", type: "circle", source: "idea-start",
        paint: { "circle-radius": 6, "circle-color": "#1fa45a", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      map._ready = true;
      apply(map);
    });
  }
  const ROUTE_CHIPS = { km: [5, 8, 10, 15, 21.1], mi: [3, 5, 6.2, 10, 13.1] };
  const isHalf = (d) => d === 21.1 || d === 13.1;
  const host_reset = () => { const h = $("#paths-map"); if (h) h._shown = null; };   // redraw the chosen idea
  function loadIdeas() {
    const m = Math.round(state.ideaDist * (state.ideaUnit === "mi" ? 1609.344 : 1000)), seed = state.ideaSeed || 0;
    const key = `${m}:${seed}`;
    if (state.ideasKey === key) return;
    state.ideasKey = key; state.ideas = null; state.ideaSel = 0; state.ideasErr = false; state.ideasWaiting = false;
    fetchIdeas(m, seed, () => { if (state.ideasKey === key && !state.ideasWaiting) { state.ideasWaiting = true; render(); } })
      .then((b) => {
        if (state.ideasKey !== key) return;
        state.ideas = b; render();
        if (b.top_up) topUpIdeas(b, m).then(() => { if (state.ideasKey === key) { host_reset(); render(); } });
      })
      .catch(() => { if (state.ideasKey === key) { state.ideasErr = true; state.ideasKey = null; render(); } });
  }
  function renderRoutes() {
    if (!state.paths && !state.pathsLoading) { state.pathsLoading = true; loadPaths(); }
    if (state.ideaUnit !== state.unit) {   // units changed: start again from a 10 km (6.2 mi) run
      state.ideaUnit = state.unit; state.ideaDist = state.unit === "mi" ? 6.2 : 10; state.ideaSeed = 0;
    }
    loadIdeas();
    if (state.here && Date.now() - state.here.t > 5 * 60e3) state.ideasKey = null;   // you may have moved: ask again
    $("#idea-dist").innerHTML = ROUTE_CHIPS[state.unit].map((d) =>
      `<button type="button" data-d="${d}" class="${d === state.ideaDist ? "on" : ""}">${isHalf(d) ? "Half" : `${d} ${state.unit}`}</button>`).join("");
    const byTrack = new Map(allRuns().filter((r) => r.track).map((r) => [r.track, r]));
    const ideas = state.ideas?.routes || [];
    $("#ideas-hint").textContent = state.ideasErr ? "Route ideas need a connection to the server"
      : !state.ideas ? (state.ideasWaiting ? OSM_WAIT : "Planning routes…")
      : ideas.length ? `${ideas.length === 1 ? "A route" : `${ideas.length} different routes`} of about ${isHalf(state.ideaDist) ? "a half marathon" : `${state.ideaDist} ${state.unit}`} · ${ideasFrom(state.ideas)}`
      : state.ideas.error || "No routes of that distance near you yet. Try a shorter one.";
    $("#ideas").innerHTML = ideas.map((x, i) => ideaCard(x, i, state.ideaSel, byTrack)).join("");
    $("#ideas-more").hidden = !ideas.length || (!state.ideas.more && !state.ideaSeed);
    $("#ideas-more").textContent = state.ideas?.more ? "Show other ideas" : "Back to the first ideas";
    renderPaths();
  }
  $("#idea-dist").addEventListener("click", (e) => {
    const b = e.target.closest("[data-d]"); if (!b) return;
    state.ideaDist = +b.dataset.d; state.ideaSeed = 0; render();
  });
  $("#ideas-here").addEventListener("click", () => { state.here = null; state.ideasKey = null; render(); });   // after you've moved
  $("#ideas-more").addEventListener("click", () => { state.ideaSeed = state.ideas?.more ? (state.ideaSeed || 0) + 1 : 0; render(); });
  $("#ideas").addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]"); if (!b) return;
    state.ideaSel = +b.dataset.i;
    document.querySelectorAll("#ideas .idea").forEach((x) => x.classList.toggle("on", x === b));
    showIdea(true);
    if (matchMedia("(max-width: 900px)").matches) $("#paths-map").scrollIntoView({ behavior: "smooth", block: "center" });   // the map is below the cards here
  });
  // draw the chosen idea over your paths, which fade back while it's shown
  function showIdea(fit) {
    const host = $("#paths-map"), map = host?._map;
    if (!map?._ready) return;
    host._shown = `${state.ideasKey}|${state.ideaSel}|${!!state.ideas}`;
    const x = state.ideas?.routes?.[state.ideaSel], c = ROUTE_COLOURS[state.ideaSel] || ROUTE_COLOURS[0];
    const line = x ? [{ type: "Feature", geometry: { type: "LineString", coordinates: x.pts.map(([a, b]) => [b, a]) } }] : [];
    const start = x ? [{ type: "Feature", geometry: { type: "Point", coordinates: [x.pts[0][1], x.pts[0][0]] } }] : [];
    map.getSource("idea").setData({ type: "FeatureCollection", features: line });
    map.getSource("idea-start").setData({ type: "FeatureCollection", features: start });
    map.setPaintProperty("idea", "line-color", c);
    map.setPaintProperty("paths", "line-color", x ? (darkUI() ? "#8a9099" : "#7d848c") : "#fc5200");
    map.setPaintProperty("paths", "line-opacity", ["interpolate", ["linear"], ["get", "runs"], 1, x ? 0.15 : 0.35, 3, x ? 0.25 : 0.7, 10, x ? 0.35 : 1]);
    if (x && fit) {
      const lats = x.pts.map((p) => p[0]), lons = x.pts.map((p) => p[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 40, duration: 400 });
    }
  }

  // ---------- shoes ----------
  const shoes = () => state.data?.shoes?.shoes || [];
  const shoeById = (id) => shoes().find((s) => s.id === id);
  const shoeName = (id) => { const s = shoeById(id); return s ? s.name : ""; };
  const SHOE_SRC = { you: "set by you", strava: "from Strava", default: "your default shoe" };
  const EDIT_TAGS = ["race", "long_run", "workout", "easy", "recovery"];
  const kmIn = (u) => (u * perUnit()) / 1000;        // a distance typed in your units -> km

  // Title / description / tags / shoe fields, filled with `v` (the run's current values, or suggestions).
  function runFields(v, walk = false) {
    if (walk) return `<label>Title<input name="title" value="${escapeHtml(v.title || "")}" maxlength="200"></label>
        <label>Description<textarea name="description" rows="${Math.min(8, Math.max(3, (v.description || "").split("\n").length + 1))}" maxlength="5000">${escapeHtml(v.description || "")}</textarea></label>`;
    const tags = new Set(v.tags || []);
    const opts = shoes().filter((s) => !s.retired || s.id === v.shoe)
      .map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === v.shoe ? "selected" : ""}>${escapeHtml(s.name)}${s.retired ? " (retired)" : ""}</option>`).join("");
    return `<label>Title<input name="title" value="${escapeHtml(v.title || "")}" maxlength="200"></label>
        <label>Description<textarea name="description" rows="${Math.min(8, Math.max(3, (v.description || "").split("\n").length + 1))}" maxlength="5000">${escapeHtml(v.description || "")}</textarea></label>
        <div class="r-field"><span>Tags</span><div class="chips" id="r-tags">${EDIT_TAGS.map((t) =>
          `<button type="button" data-t="${t}" class="${tags.has(t) ? "on" : ""}" aria-pressed="${tags.has(t)}">${escapeHtml(tagLabel(t))}</button>`).join("")}</div></div>
        <label>Shoe<select name="shoe"><option value="" ${v.shoe ? "" : "selected"}>No shoe</option>${opts}</select></label>`;
  }
  // What the form changes compared with the run as it is now.
  function formChanges(form, r) {
    const f = new FormData(form), changes = {};
    const title = f.get("title").trim(), desc = f.get("description").trim();
    if (title !== (r.title || r.name || "")) changes.title = title;
    if (desc !== (r.description || "").trim()) changes.description = desc;
    if (!form.querySelector("#r-tags")) return changes;                // a walk: no tags or shoe
    const shoe = f.get("shoe"), tags = [...form.querySelectorAll("#r-tags .on")].map((b) => b.dataset.t);
    if (tags.slice().sort().join() !== (r.tags || []).slice().sort().join()) changes.tags = tags;
    if (shoe !== (r.shoe || "")) changes.shoe = shoe;
    return changes;
  }
  function wireTagChips() {
    if (!$("#r-tags")) return;
    $("#r-tags").onclick = (e) => {
      const b = e.target.closest("button[data-t]"); if (!b) return;
      b.classList.toggle("on"); b.setAttribute("aria-pressed", b.classList.contains("on"));
    };
  }
  function runEditForm(r) {
    return `<details class="r-edit"><summary>Edit title${r.walk ? " and description" : ", description, tags and shoe"}</summary>
      <form id="r-edit">
        ${runFields({ title: r.title || r.name, description: r.description, tags: r.tags, shoe: r.shoe }, r.walk)}
        <div class="r-actions"><button class="sync" type="submit">Save</button>
          ${r.edited?.length ? `<button type="button" class="linkish online-only" id="r-reset">Undo my edits (back to ${r.strava_id ? "Strava" : "Garmin"})</button>` : ""}</div>
        ${shoes().length || r.walk ? "" : `<p class="src">No shoes yet: add them in the Shoes card on the Runs page.</p>`}
      </form></details>`;
  }
  async function saveRun(r, changes, reopen = true) {
    $("#wkt-body").classList.add("busy");
    try {
      const cur = runValues(r), base = Object.fromEntries(Object.keys(changes).map((f) => [f, cur[f]]));
      const { how } = await saveEdit({ kind: "run", run: String(r.id), base, changes });
      if (!reopen) closeWorkout(true);
      if (how === "queued") showQueued();                 // offline: kept on this device for now
      else await Promise.all([load("/api/runs"), "tags" in changes ? loadPred() : null]);
      if (reopen) (r.walk ? openWalk : openRun)(r.id);
    } catch (e) {
      alert(`Couldn't save: ${e.message}`);
    } finally { $("#wkt-body").classList.remove("busy"); }
  }
  function wireRunEdit(r) {
    const form = $("#r-edit"); if (!form) return;
    wireTagChips();
    form.onsubmit = (e) => {
      e.preventDefault();
      const changes = formChanges(form, r);
      if (!Object.keys(changes).length) { form.closest("details").open = false; return; }
      saveRun(r, changes);
    };
    if ($("#r-reset")) $("#r-reset").onclick = () => saveRun(r, r.walk ? { title: null, description: null } : { title: null, description: null, tags: null, shoe: null });
  }

  // ---------- new-run pop-up (like Strava's "how did it go?" after an upload) ----------
  const paceRange = (s) => s.fast ? (Math.abs(s.fast - s.slow) < 1e-3 ? fmtPace(perUnit() / s.fast)
    : `${fmtPace(perUnit() / s.fast)}–${fmtPace(perUnit() / s.slow)}`) + ` /${state.unit}` : "";
  function stepLine(s) {
    if (s.kind === "repeat") return `${s.times}× (${s.steps.map(stepLine).join(" + ")})`;
    return `${s.label} ${stepEnd(s)}${s.fast ? ` @ ${paceRange(s)}` : ""}`;
  }
  // Description from the planned workout: its summary, then one line per step.
  function workoutDescription(w) {
    const head = `Planned: ${w.name}${w.description ? ` – ${nice(w.description)}` : ""}`;
    const steps = (w.steps || []).map((s) => `• ${stepLine(s)}`);
    return [head, ...steps].join("\n");
  }
  const TAG_RULES = [[/\brace\b|parkrun|\b(5|10)k\b race/i, "race"], [/long/i, "long_run"], [/recover/i, "recovery"], [/\b(base|easy|aerobic|jog)\b/i, "easy"],
    [/tempo|threshold|interval|vo2|sprint|anaerobic|hill|speed|fartlek|progress|strides|repeats/i, "workout"]];
  function suggestTags(r, w) {
    if (w?.long) return ["long_run"];
    const text = `${w?.name || ""} ${r.name || ""}`;
    const hit = TAG_RULES.find(([re]) => re.test(text));
    return hit ? [hit[1]] : [];
  }
  function maybeShowNewRun() {
    if (!$("#wkt").hidden) return;                    // don't interrupt another pop-up
    // on a phone they wait behind a chip on Plan and Runs; once you've started naming them, the next follows
    if (phone() && !state.nameNext) return;
    state.nameNext = false;
    state.newRunsLater ||= new Set();
    const queue = (state.data?.new_runs || []).filter((n) => !state.newRunsLater.has(n.id) && findAct(n.id));
    if (queue.length) openNewRun(queue[0], queue.length);
  }
  function openNewRun(n, left) {
    const r = findAct(n.id), w = r.walk ? null : n.workout, what = r.walk ? (isHike(r) ? "hike" : "walk") : "run";
    // Suggestions fill in only what the run doesn't already have.
    const v = r.walk ? { title: r.title || r.name, description: r.description }
      : { title: r.title || r.name, description: r.description || (w ? workoutDescription(w) : ""),
        tags: r.tags?.length ? r.tags : suggestTags(r, w), shoe: r.shoe || state.data?.shoes?.default || "" };
    state.promptId = n.id;
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><div class="hint">New ${what}${left > 1 ? ` · ${left - 1} more after this` : ""} · ${dfmt(r.date, { weekday: "long", day: "numeric", month: "long" })} · ${r.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</div>
        <h3 id="wkt-title">How did it go?</h3></div>
        <button class="close" id="wkt-close" aria-label="Ask me later">✕</button></div>
      <div class="w-stats r-stats nr-stats">
        <div><span>Distance</span><b>${dist(r.distance_m, 2)} ${state.unit}</b></div><div><span>Time</span><b>${fmtDur(r.duration_s)}</b></div>
        ${r.walk ? `<div><span>Elevation</span><b>${elev(r.elevation_m || 0)}</b></div>`
          : `<div><span>Pace</span><b>${noPace(r) ? "–" : `${fmtPace(paceSec(r))} /${state.unit}`}</b></div>`}${r.avg_hr ? `<div><span>Avg HR</span><b>${Math.round(r.avg_hr)} bpm</b></div>` : ""}
      </div>
      ${r.walk ? "" : `<p class="nr-plan">${w ? `Planned workout: <b>${escapeHtml(w.name)}</b>${w.est_m ? ` · ≈${dist(w.est_m)} ${state.unit}` : ""}. Description and tags are filled in from it: change anything you like.`
        : "No planned workout found for this day."}</p>`}
      <form id="r-edit" class="r-edit-form">
        ${runFields(v, r.walk)}
        ${mediaSection(`${r.walk ? "walk" : "run"}:${r.id}`)}
        <div class="r-actions"><button class="sync" type="submit">Save</button>
          <button type="button" class="linkish" id="nr-skip">Keep it as it is</button></div>
      </form>`;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = () => closeWorkout();
    wireTagChips();
    $("#r-edit [name=title]").focus();
    $("#r-edit").onsubmit = (e) => {
      e.preventDefault();
      if (phone()) state.nameNext = true;              // on a phone the next one opens after this one's saved
      const changes = formChanges(e.target, r);
      if (!r.walk && !("shoe" in changes) && v.shoe) changes.shoe = v.shoe;   // pin the shoe, so changing the default later doesn't move it
      saveRun(r, changes, false);                                  // saving also takes it off the list
    };
    $("#nr-skip").onclick = async () => {
      closeWorkout(true);
      if (phone()) state.nameNext = true;
      const { how } = await saveEdit({ kind: "reviewed", run: String(r.id) }).catch(() => ({}));
      if (how === "queued") showQueued(); else await load("/api/runs");
    };
  }

  function openShoe(s) {
    const u = state.unit, toU = (km) => (km == null ? "" : +((km * 1000) / perUnit()).toFixed(1));
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><h3 id="wkt-title">${s ? "Edit shoe" : "Add a shoe"}</h3></div>
        <button class="close" id="wkt-close" aria-label="Close">✕</button></div>
      <form id="shoe-form" class="r-edit-form">
        <label>Name<input name="name" required maxlength="80" value="${escapeHtml(s?.name || "")}" placeholder="e.g. Blue Comfies"></label>
        <label>Brand and model<input name="brand" maxlength="80" value="${escapeHtml(s?.brand || "")}" placeholder="e.g. ASICS Gel-Nimbus 28"></label>
        <label>Retire at (${u})<input name="limit" type="number" min="0" step="1" value="${toU(s?.limit_km ?? 700)}"></label>
        <label>Already run in them before tracking (${u})<input name="start" type="number" min="0" step="0.1" value="${toU(s?.start_km ?? 0)}"></label>
        <div class="r-actions"><button class="sync online-only" type="submit">${s ? "Save" : "Add shoe"}</button><span class="off-note">Shoes can only be changed when you're online.</span></div>
      </form>`;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = closeWorkout;
    $("#shoe-form [name=name]").focus();
    $("#shoe-form").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const body = { name: f.get("name").trim(), brand: f.get("brand").trim(),
        limit_km: kmIn(+f.get("limit") || 0) || null, start_km: kmIn(+f.get("start") || 0) };
      if (await shoeCall(s ? `/api/shoes/${encodeURIComponent(s.id)}` : "/api/shoes", body)) closeWorkout();
    };
  }
  async function shoeCall(url, body) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      await load("/api/runs");
      return true;
    } catch (e) { alert(`Couldn't save: ${e.message}`); return false; }
  }
  function renderShoes() {
    const box = $("#shoes"); if (!box) return;
    const list = shoes(), def = state.data?.shoes?.default;
    const card = (s) => {
      const pct = Math.min(100, (s.km / s.limit_km) * 100);
      const warn = !s.retired && pct >= 100 ? "over" : !s.retired && pct >= 85 ? "near" : "";
      return `<div class="shoe ${s.retired ? "retired" : ""} ${warn}">
        <div class="shoe-h"><div><b>${escapeHtml(s.name)}</b>${s.id === def ? ' <span class="pill">Default</span>' : ""}${s.retired ? ' <span class="pill">Retired</span>' : ""}
          ${s.brand ? `<small>${escapeHtml(s.brand)}</small>` : ""}</div>
          <div class="shoe-km"><b>${dist(s.km * 1000)}</b> / ${dist(s.limit_km * 1000, 0)} ${state.unit}</div></div>
        <div class="shoe-bar" role="img" aria-label="${Math.round(pct)}% of its life used"><i style="width:${pct}%"></i></div>
        <div class="shoe-sub">${s.runs} run${s.runs === 1 ? "" : "s"}${s.last ? ` · last ${dfmt(parseDate(s.last), { day: "numeric", month: "short", year: "numeric" })}` : ""}
          ${warn === "over" ? " · <b>past its limit: time for a new pair</b>" : warn === "near" ? ` · ${dist((s.limit_km - s.km) * 1000, 0)} ${state.unit} left` : ""}</div>
        <div class="shoe-actions">
          ${!s.retired && s.id !== def ? `<button class="linkish online-only" data-act="default" data-id="${escapeHtml(s.id)}">Make default</button>` : ""}
          <button class="linkish online-only" data-act="edit" data-id="${escapeHtml(s.id)}">Edit</button>
          <button class="linkish online-only" data-act="${s.retired ? "unretire" : "retire"}" data-id="${escapeHtml(s.id)}">${s.retired ? "Bring back" : "Retire"}</button></div>
      </div>`;
    };
    const active = list.filter((s) => !s.retired).sort((a, b) => (b.last || "").localeCompare(a.last || ""));
    const retired = list.filter((s) => s.retired);
    $("#shoes-hint").textContent = def ? `new runs go on ${shoeName(def)} unless you pick another` : "pick a default to fill in new runs";
    box.innerHTML = (active.map(card).join("") || `<p class="empty">No shoes yet.</p>`)
      + (retired.length ? `<details class="shoes-retired"><summary>${retired.length} retired</summary>${retired.map(card).join("")}</details>` : "");
    // on a phone, the last of Runs' swipeable cards: the shoes in use and how worn they are; tap for the full list
    const g = $("#shoes-g");
    if (g) g.innerHTML = `<div class="g-h">Shoes <span class="g-go">Manage ›</span></div>
      ${active.length ? `<ul class="g-shoe-list">${active.slice(0, 3).map((s) => {
        const pct = Math.min(100, (s.km / s.limit_km) * 100), warn = pct >= 100 ? "over" : pct >= 85 ? "near" : "";
        return `<li class="${warn}"><div><b>${escapeHtml(s.name)}</b>${s.id === def ? ' <span class="pill">Default</span>' : ""}
          <span class="shoe-km"><b>${dist(s.km * 1000, 0)}</b> / ${dist(s.limit_km * 1000, 0)} ${state.unit}</span></div>
          <div class="shoe-bar"><i style="width:${pct}%"></i></div></li>`; }).join("")}</ul>
        ${active.length > 3 ? `<div class="g-sub">and ${plural(active.length - 3, "more pair")}</div>` : ""}`
      : `<div class="g-sub">No shoes yet. Add a pair to track how far they've gone.</div>`}`;
  }
  $("#shoes-card").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (e.target.closest("#shoe-add")) { state.lastTile = e.target.closest("#shoe-add"); return openShoe(null); }
    if (!b) return;
    const id = b.dataset.id;
    if (b.dataset.act === "edit") { state.lastTile = b; return openShoe(shoeById(id)); }
    shoeCall(`/api/shoes/${encodeURIComponent(id)}`,
      b.dataset.act === "default" ? { default: true } : { retired: b.dataset.act === "retire" });
  });

  // ---------- run analysis: pace, heart rate, height, gradient and cadence through a run (streams.py) ----------
  // The charts share one axis (distance or time) and one marker, with the numbers at the marker in a line on top. A
  // workout's steps, as the watch recorded them, are shaded behind, with each step's target pace boxed on the pace chart.
  const RA_STEP = { warmup: "Warm up", interval: "Effort", recovery: "Recovery", rest: "Rest", cooldown: "Cool down" };
  const raCls = (k) => (k === "interval" ? "hard" : k === "recovery" || k === "rest" ? "rec" : "easy");
  const canAnalyse = (r) => r.source !== "strava" && !r.manual && !r.pending;
  const analysisRow = (r) => (canAnalyse(r) ? `<button type="button" class="w-ideas-row ra-open" id="ra-open">
      <svg class="wr-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>
      <span class="wr-text"><b>Run analysis</b><small>Pace, heart rate, hills, splits and intervals</small></span>
      <svg class="wr-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>` : "");
  // a run's detail, kept while the page is open (the first time, the server may have to fetch it from Garmin)
  const details = new Map();
  async function runDetail(r) {
    if (details.has(r.id)) return details.get(r.id);
    let res, out;
    try { res = await fetch(`/api/runs/${encodeURIComponent(r.id)}/detail`); out = await res.json(); } catch { throw new Error("Couldn't reach the server."); }
    if (!res.ok) throw new Error(out.error || res.statusText);
    details.set(r.id, out); return out;
  }
  async function openAnalysis(r) {
    const p = openPanel("granal"), sheet = p.firstElementChild, back = document.activeElement;
    sheet.innerHTML = `<header class="gp-top"><button type="button" data-a="close">Close</button><h3>Run analysis</h3><span></span></header>
      <div class="gp-body"><p class="ra-sub"><b>${r.label}</b> ${dfmt(r.date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</p>
        <div class="ra-main"><p class="empty" role="status">Loading this run… The first time, it's fetched from Garmin, which can take a little while.</p></div></div>`;
    const main = sheet.querySelector(".ra-main");
    let redraw = null, D = null;
    const onSize = () => redraw?.();
    const close = () => { removeEventListener("resize", onSize); removeEventListener("keydown", onKey, true); closePanel(p); back?.focus?.(); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopImmediatePropagation(); close(); } };      // closes this, not the run under it
    addEventListener("resize", onSize); addEventListener("keydown", onKey, true);
    p.addEventListener("click", (e) => { if (e.target === p || e.target.closest('[data-a="close"]')) close(); });
    sheet.querySelector('[data-a="close"]').focus();
    try { D = await runDetail(r); }
    catch (e) { if (p.isConnected) main.innerHTML = `<p class="empty">${escapeHtml(e.message)}</p>`; return; }
    if (!p.isConnected) return;

    const U = perUnit(), u = state.unit, n = D.t.length, end = D.t[n - 1], metres = D.d[n - 1];
    const ft = state.unit === "km" ? 1 : 3.28084, hu = state.unit === "km" ? "m" : "ft";
    const lerp = (xs, ys, v) => { let a = 0, b = xs.length - 1; if (v <= xs[0]) return ys[0]; if (v >= xs[b]) return ys[b];
      while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= v) a = m; else b = m; }
      return ys[a] + (ys[b] - ys[a]) * ((v - xs[a]) / Math.max(1e-9, xs[b] - xs[a])); };
    const dAt = (t) => lerp(D.t, D.d, t), tAt = (m) => lerp(D.d, D.t, m);
    const pace = D.speed.map((v) => (v > 0.5 ? U / v : null));
    const up = D.alt ? D.alt.map((a) => (a == null ? null : a * ft)) : null;
    // a stretch of the run, a to b in seconds: its distance, pace, heart rate and change in height
    const part = (a, b) => {
      const m = dAt(b) - dAt(a), h = D.hr ? D.hr.filter((x, i) => x && D.t[i] >= a && D.t[i] <= b) : [];
      return { a, b, m, s: b - a, pace: m > 1 ? (b - a) / (m / U) : null, hr: h.length ? h.reduce((x, y) => x + y, 0) / h.length : null,
        climb: up ? lerp(D.t, up, b) - lerp(D.t, up, a) : null };
    };
    const steps = D.steps || [], reps = steps.filter((s) => s.kind === "interval").length;
    let rep = 0;
    for (const s of steps) { if (s.kind === "interval") s.name = reps > 1 ? `Rep ${++rep}` : "Effort"; else s.name = RA_STEP[s.kind]; }
    let by = "d", bands = steps.length > 0, at = null;

    const bpm = (h) => (h ? `${Math.round(h)}` : "–"), climb = (c) => (c == null ? "–" : `${Math.round(c) > 0 ? "+" : Math.round(c) < 0 ? "−" : ""}${Math.abs(Math.round(c))}`);
    const stepTable = steps.length ? `<h4 class="r-h4">Intervals${D.workout ? ` · ${escapeHtml(D.workout)}` : ""}</h4><div class="ra-scroll"><table class="ra-t"><thead><tr><th>Step</th><th>${u}</th><th>Time</th><th>/${u}</th>${D.hr ? "<th>bpm</th>" : ""}</tr></thead><tbody>${steps.map((s) => {
      const x = part(s.a, s.b), fast = s.fast ? U / s.fast : null, slow = s.slow ? U / s.slow : null;
      const off = !fast || !slow || !x.pace ? "" : x.pace < fast - 1 ? `${fmtPace(fast - x.pace)} faster` : x.pace > slow + 1 ? `${fmtPace(x.pace - slow)} slower` : "on target";
      return `<tr><td><i class="ra-key ${raCls(s.kind)}"></i>${s.name}${fast && slow ? `<small>target ${fmtPace(fast)}–${fmtPace(slow)} · ${off}</small>` : ""}</td><td>${(x.m / U).toFixed(2)}</td><td>${fmtDur(x.s)}</td><td>${fmtPace(x.pace ?? NaN)}</td>${D.hr ? `<td>${bpm(x.hr)}</td>` : ""}</tr>`; }).join("")}</tbody></table></div>` : "";
    // each kilometre or mile, with a bar for its speed
    const splits = [];
    for (let m = 0; m < metres - 0.02 * U; m += U) splits.push({ n: splits.length + 1, ...part(tAt(m), m + U <= metres ? tAt(m + U) : end) });
    const quick = Math.min(...splits.map((x) => x.pace || Infinity));
    const splitTable = `<h4 class="r-h4">Splits</h4><div class="ra-scroll"><table class="ra-t"><thead><tr><th>${u}</th><th>/${u}</th><th class="ra-barh"></th>${D.hr ? "<th>bpm</th>" : ""}${up ? `<th>${hu}</th>` : ""}</tr></thead><tbody>${splits.map((x) =>
      `<tr><td>${x.m > U * 0.995 ? x.n : (x.m / U).toFixed(2)}</td><td>${fmtPace(x.pace ?? NaN)}</td><td class="ra-barh"><i style="width:${x.pace ? ((quick / x.pace) * 100).toFixed(1) : 0}%"></i></td>${D.hr ? `<td>${bpm(x.hr)}</td>` : ""}${up ? `<td>${climb(x.climb)}</td>` : ""}</tr>`).join("")}</tbody></table></div>
      ${up ? `<p class="ra-note">${hu} is the height gained or lost from one end of the split to the other.</p>` : ""}`;
    // seconds each point stands for, for time in zones and on hills
    const secs = D.t.map((t, i) => ((D.t[i + 1] ?? t) - (D.t[i - 1] ?? t)) / 2);
    const zoneBox = D.hr && D.zones ? (() => {
      const z = [0, 0, 0, 0, 0]; let below = 0;
      D.hr.forEach((h, i) => { if (!h) return; const k = D.zones.filter((f) => h >= f).length; if (k) z[k - 1] += secs[i]; else below += secs[i]; });
      return `<h4 class="r-h4">Heart rate zones</h4><div class="zones" role="img" aria-label="Time in heart rate zones">${z.map((v, i) => (v >= 1 ? `<i class="z${i + 1}" style="flex:${v}"></i>` : "")).join("")}</div>
        <div class="z-legend">${z.map((v, i) => `<span><i class="z${i + 1}"></i>Z${i + 1} ${v >= 1 ? fmtDur(v) : "–"}</span>`).join("")}</div>
        <p class="ra-note">Zones start at ${D.zones.join(", ")} bpm: your zones on Garmin now.${below >= 30 ? ` ${fmtDur(below)} was below zone 1.` : ""}</p>`; })() : "";
    const hillBox = D.grade ? (() => {
      const rows = [["Uphill", "2% or steeper", (g) => g >= 2], ["Flat", "under 2%", (g) => Math.abs(g) < 2], ["Downhill", "2% or steeper", (g) => g <= -2]].map(([name, sub, is]) => {
        let s = 0, m = 0, hs = 0, h = 0;
        D.grade.forEach((g, i) => { if (!is(g)) return; s += secs[i]; m += secs[i] * D.speed[i]; if (D.hr?.[i]) { h += D.hr[i] * secs[i]; hs += secs[i]; } });
        return `<tr><td>${name}<small>${sub}</small></td><td>${(m / U).toFixed(2)}</td><td>${s >= 5 && m > 1 ? fmtPace(s / (m / U)) : "–"}</td>${D.hr ? `<td>${bpm(hs && h / hs)}</td>` : ""}</tr>`; });
      return `<h4 class="r-h4">Hills</h4><div class="ra-scroll"><table class="ra-t"><thead><tr><th>Ground</th><th>${u}</th><th>/${u}</th>${D.hr ? "<th>bpm</th>" : ""}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`; })() : "";

    const CH = [
      { k: "pace", name: "Pace", unit: `min/${u}`, ys: pace, cls: "s-pace", h: 150, fmt: fmtPace },
      D.hr && { k: "hr", name: "Heart rate", unit: "bpm", ys: D.hr, cls: "s-hr", h: 130, fmt: (v) => Math.round(v) },
      up && { k: "alt", name: "Height", unit: hu, ys: up, cls: "s-alt", h: 90, fmt: (v) => Math.round(v), fill: true },
      D.grade && { k: "grade", name: "Gradient", unit: "%", ys: D.grade, cls: "s-grade", h: 90, fmt: (v) => +v.toFixed(1), zero: true },
      D.cad && { k: "cad", name: "Cadence", unit: "steps a minute", ys: D.cad, cls: "s-cad", h: 100, fmt: (v) => Math.round(v) },
    ].filter(Boolean);
    main.innerHTML = `${r.pace_excluded ? `<p class="ra-note">You've left this run out of your pace stats, so its pace and distance may be off.</p>` : ""}
      <div class="ra-ctl"><div class="seg small" role="group" aria-label="Along the bottom"><button type="button" data-by="d" class="on">Distance</button><button type="button" data-by="t">Time</button></div>
        ${steps.length ? `<label class="ra-tog"><input type="checkbox" checked> Show intervals</label>` : ""}</div>
      ${steps.length ? `<div class="ra-legend">${[...new Map(steps.map((s) => [raCls(s.kind), { easy: "Warm up / cool down", hard: "Effort", rec: "Recovery" }[raCls(s.kind)]]))].map(([c, t]) => `<span><i class="ra-key ${c}"></i>${t}</span>`).join("")}${steps.some((s) => s.fast && s.slow) ? `<span><i class="ra-key target"></i>Target pace</span>` : ""}</div>` : ""}
      <div class="ra-read" aria-live="off"></div>
      <div class="ra-charts" tabindex="0" role="group" aria-label="Charts through the run. Left and right arrows move the marker.">${CH.map((c) => `<figure class="ra-c"><figcaption><b>${c.name}</b> ${c.unit}${c.k === "hr" && hrFrom(r) ? ` · ${hrFromLow(r)}` : ""}</figcaption><div class="chart" data-k="${c.k}"></div></figure>`).join("")}</div>
      ${stepTable}${splitTable}${zoneBox}${hillBox}`;
    const read = main.querySelector(".ra-read"), charts = main.querySelector(".ra-charts"), P = { l: 38, r: 8, t: 6, b: 20 };
    const xs = () => (by === "d" ? D.d : D.t), xMax = () => xs()[n - 1];
    let W = 0;
    const X = (v) => P.l + (W - P.l - P.r) * (v / xMax()), xOf = (t) => X(by === "d" ? dAt(t) : t);
    const mark = (i) => {
      at = i;
      const cell = (k, v) => `<span><small>${k}</small><b>${v}</b></span>`;
      const s = i == null ? null : steps.find((q) => D.t[i] >= q.a && D.t[i] < q.b), all = part(0, end);
      read.innerHTML = i == null
        ? cell("Whole run", `${dist(r.distance_m || metres, 2)} ${u}`) + cell("Pace", fmtPace(r.duration_s && r.distance_m ? paceSec(r) : all.pace)) + (D.hr ? cell("Avg HR", bpm(r.avg_hr || all.hr)) : "") + `<em>Slide along a chart to see each moment</em>`
        : cell(fmtDur(D.t[i]), `${(D.d[i] / U).toFixed(2)} ${u}`) + cell("Pace", fmtPace(pace[i] ?? NaN)) + (D.hr ? cell("HR", bpm(D.hr[i])) : "") + (D.grade ? cell("Gradient", `${D.grade[i].toFixed(1).replace("-", "−")}%`) : "")
          + (D.cad ? cell("Cadence", D.cad[i] ?? "–") : "") + (s && bands ? `<em>${s.name}${s.fast && s.slow ? ` · target ${fmtPace(U / s.fast)}–${fmtPace(U / s.slow)}` : ""}</em>` : "");
      charts.querySelectorAll("svg").forEach((svg) => { const g = svg._mark; g.line.style.display = g.dot.style.display = i == null ? "none" : "";
        if (i == null) return;
        const x = X(xs()[i]), v = g.ys[i]; g.line.setAttribute("x1", x); g.line.setAttribute("x2", x);
        if (v == null) g.dot.style.display = "none"; else { g.dot.setAttribute("cx", x); g.dot.setAttribute("cy", g.y(v)); } });
    };
    redraw = () => {
      if (!charts.clientWidth) return;
      W = charts.clientWidth;
      const perTick = (() => { const span = by === "d" ? metres / U : end / 60, want = Math.max(3, Math.floor(W / 80));
        return [0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120].find((s) => span / s <= want) || 240; })();
      for (const c of CH) {
        const host = charts.querySelector(`[data-k="${c.k}"]`), H = c.h; host.innerHTML = "";
        const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${c.name} through the run` }, host);
        // the range drawn: a few odd seconds (stopping at a crossing) shouldn't flatten the rest, so the ends are trimmed
        const sorted = c.ys.filter((v) => v != null).sort((a, b) => a - b), q = (f) => sorted[Math.round(f * (sorted.length - 1))];
        const trim = c.k === "pace" || c.k === "cad";
        let lo = trim ? q(0.01) : c.k === "hr" ? q(0.02) : sorted[0], hi = trim ? q(0.97) : sorted.at(-1);
        if (c.k === "pace" && bands) for (const s of steps) if (s.fast && s.slow) { lo = Math.min(lo, U / s.fast); hi = Math.max(hi, U / s.slow); }
        const min = { pace: 60, hr: 20, alt: 10 * ft, grade: 4, cad: 20 }[c.k]; if (hi - lo < min) { const mid = (hi + lo) / 2; lo = mid - min / 2; hi = mid + min / 2; }
        if (c.zero) { hi = Math.max(Math.abs(lo), Math.abs(hi)); lo = -hi; }
        const choices = c.k === "pace" ? [15, 30, 60, 120, 300, 600] : [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000], rows = H > 110 ? 4 : 2;
        const st = choices.find((s) => (hi - lo) / s <= rows) || choices.at(-1);
        lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
        const y = (v) => { const f = (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo); return P.t + (H - P.t - P.b) * (c.k === "pace" ? f : 1 - f); };   // faster is higher
        const top = P.t, base = H - P.b;
        if (bands) for (const s of steps) {
          const a = xOf(s.a), b = xOf(s.b);
          el("rect", { class: `ra-band ${raCls(s.kind)}`, x: a + 0.5, width: Math.max(1, b - a - 1), y: top, height: base - top }, svg);
          if (c.k === "pace" && s.fast && s.slow) el("rect", { class: "ra-target", x: a + 1, width: Math.max(1, b - a - 2), y: y(U / s.fast), height: Math.max(2, y(U / s.slow) - y(U / s.fast)) }, svg);
        }
        for (let v = lo; v <= hi + 1e-6; v += st) {
          el("line", { class: `gridline${c.zero && Math.abs(v) < 1e-6 ? " zero" : ""}`, x1: P.l, x2: W - P.r, y1: y(v), y2: y(v) }, svg);
          el("text", { x: P.l - 6, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = c.fmt(v);
        }
        const last = by === "d" ? metres / U : end / 60;
        for (let v = 0; v <= last; v += perTick) el("text", { x: X(by === "d" ? v * U : v * 60), y: H - 5, "text-anchor": v ? "middle" : "start" }, svg).textContent = by === "d" ? `${+v.toFixed(2)}${v ? "" : ` ${u}`}` : `${+v.toFixed(2)}${v ? "" : " min"}`;
        const xv = xs(); let path = "", pen = false;
        c.ys.forEach((v, i) => { if (v == null) { pen = false; return; } path += `${pen ? "L" : "M"}${X(xv[i]).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
        const close0 = `L${X(xv[n - 1]).toFixed(1)},${(c.zero ? y(0) : base).toFixed(1)}L${X(xv[0]).toFixed(1)},${(c.zero ? y(0) : base).toFixed(1)}Z`;
        if (c.fill && !c.ys.includes(null)) el("path", { class: `ra-fill ${c.cls}`, d: path + close0 }, svg);
        if (c.zero) for (const [cls, y0, h] of [["up", top, y(0) - top], ["down", y(0), base - y(0)]]) {        // uphill above the line, downhill below
          const id = `ra-${cls}`, cp = el("clipPath", { id }, svg); el("rect", { x: 0, width: W, y: y0, height: Math.max(0, h) }, cp);
          el("path", { class: `ra-hill ${cls}`, d: path + close0, "clip-path": `url(#${id})` }, svg);
        } else el("path", { class: `ra-line ${c.cls}`, d: path }, svg);
        svg._mark = { ys: c.ys, y, line: el("line", { class: "ra-cross", y1: top, y2: base }, svg), dot: el("circle", { class: `ra-dot ${c.cls}`, r: 4 }, svg) };
      }
      mark(at);
    };
    const near = (ev) => { const b = charts.getBoundingClientRect(), v = Math.max(0, Math.min(1, (ev.clientX - b.left - P.l) / (W - P.l - P.r))) * xMax(), arr = xs();
      let a = 0, z = n - 1; while (z - a > 1) { const m = (a + z) >> 1; if (arr[m] <= v) a = m; else z = m; }
      return v - arr[a] < arr[z] - v ? a : z; };
    charts.addEventListener("pointerdown", (e) => mark(near(e)));
    charts.addEventListener("pointermove", (e) => mark(near(e)));
    charts.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") mark(null); });
    charts.addEventListener("keydown", (e) => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!s) return;
      e.preventDefault(); mark(at == null ? 0 : Math.max(0, Math.min(n - 1, at + s * (e.shiftKey ? 1 : 5)))); });
    main.querySelector(".ra-ctl").addEventListener("click", (e) => { const b = e.target.closest("[data-by]"); if (!b) return;
      by = b.dataset.by; main.querySelectorAll("[data-by]").forEach((x) => x.classList.toggle("on", x === b)); redraw(); });
    main.querySelector(".ra-tog input")?.addEventListener("change", (e) => { bands = e.target.checked; main.querySelector(".ra-legend").hidden = !bands; redraw(); });
    redraw();
  }

  // the iPhone's share icon: a box with an arrow up out of it
  const shareBtn = `<button type="button" class="w-share" id="wkt-share" aria-label="Share a picture" title="Share a picture"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2"/></svg></button>`;
  // what measured an activity's heart rate (garmin_sync.fetch_hr_sources): a chest strap, another sensor or the watch
  const HR_FROM = { strap: "Chest strap", sensor: "HR sensor", wrist: "Wrist" };
  const hrFrom = (a) => HR_FROM[a.hr_source?.kind] || "";
  const hrFromLow = (a) => hrFrom(a).replace(/^[CW]/, (c) => c.toLowerCase());      // "chest strap", "HR sensor", "wrist"
  const hrStat = (a) => (a.avg_hr ? `<div><span>Avg HR</span><b>${Math.round(a.avg_hr)} bpm</b>${hrFrom(a) ? `<small class="hr-from">${hrFrom(a)}</small>` : ""}</div>` : "");
  const hrFoot = (a) => (a.hr_source?.name ? ` · Heart rate from ${escapeHtml(a.hr_source.name)}` : "");
  function openRun(id) {
    const r = allRuns().find((x) => String(x.id) === String(id));
    if (!r) return;
    const effs = PB_DISTANCES.filter(([k]) => r.efforts?.[k]).map(([k, name, m]) =>
      `<div><span>${name}</span><b>${fmtDur(Math.round(r.efforts[k]))}</b><small>${fmtPace(r.efforts[k] / (m / perUnit()))} /${state.unit}</small></div>`).join("");
    const stat = (k, v) => (v ? `<div><span>${k}</span><b>${v}</b></div>` : "");
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><div class="hint">${dfmt(r.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${r.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</div>
        <h3 id="wkt-title">${r.label}</h3>
        <div class="pills">${tagPills(r)}</div></div>
        <div class="w-acts">${shareBtn}<button class="close" id="wkt-close" aria-label="Close">✕</button></div></div>
      ${r.pending ? `<p class="src pend">${r.pending === "conflict" ? "Changed here and somewhere else while you were offline: use <b>Sort it out</b> at the top of the page." : "Your changes are saved on this device and will sync when you're back online."}</p>` : ""}
      ${r.description ? `<p class="r-desc">${escapeHtml(r.description)}</p>` : ""}
      <div class="w-stats r-stats">
        ${stat("Distance", `${dist(r.distance_m, 2)} ${state.unit}`)}${stat("Time", fmtDur(r.duration_s))}
        ${stat("Pace", noPace(r) ? "–" : `${fmtPace(paceSec(r))} /${state.unit}`)}${hrStat(r)}
        ${stat("Max HR", r.max_hr && `${Math.round(r.max_hr)} bpm`)}${stat("Elevation", elev(r.elevation_m || 0))}
        ${stat("Cadence", r.cadence && `${Math.round(r.cadence)} spm`)}${stat("Calories", r.calories && Math.round(r.calories))}
        ${r.shoe ? `<div title="${SHOE_SRC[r.shoe_source] || ""}"><span>Shoe</span><b>${escapeHtml(shoeName(r.shoe))}</b></div>` : ""}
      </div>
      ${r.track ? `<div class="map" id="r-map" role="img" aria-label="Map of the route"></div>${routeByBar(r)}` : ""}
      ${analysisRow(r)}
      ${placesSection(`run:${r.id}`)}
      ${mediaSection(`run:${r.id}`)}
      ${runEditForm(r)}
      ${effs ? `<h4 class="r-h4">Best efforts in this run</h4><div class="r-efforts">${effs}</div>` : ""}
      <div class="allout">
        <label class="switch"><input type="checkbox" id="allout" ${r.all_out ? "checked" : ""}><span class="knob" aria-hidden="true"></span>
          <span><b>All-out effort</b><small>Races and time trials. They count as races in your year in review, and the race predictions are checked against them.</small></span></label>
        <div class="src">${SOURCE_TXT[r.all_out_source] || ""}
          ${r.all_out_source === "you" ? ` <button class="linkish online-only" id="allout-reset">Go back to automatic</button>` : ""}</div>
      </div>
      <p class="foot">${r.strava_id ? `<a href="https://www.strava.com/activities/${encodeURIComponent(r.strava_id)}" target="_blank" rel="noopener">Open in Strava ↗</a> · ` : ""}${r.source === "strava" ? "From Strava" : "From Garmin"}${r.type ? ` · ${r.type.replace(/_/g, " ")}` : ""}${hrFoot(r)}</p>`;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = closeWorkout; $("#wkt-close").focus();
    $("#wkt-share").onclick = () => openShare("run", r);
    if ($("#ra-open")) $("#ra-open").onclick = () => openAnalysis(r);
    const save = async (value) => {
      $("#wkt-body").classList.add("busy");
      try {
        if (value === null) {                         // back to automatic needs the server to work it out
          const res = await fetch(`/api/runs/${encodeURIComponent(r.id)}/all-out`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }) });
          if (!res.ok) throw new Error((await res.json()).error || res.statusText);
        } else {
          const { how } = await saveEdit({ kind: "run", run: String(r.id), base: { all_out: !!r.all_out }, changes: { all_out: value } });
          if (how === "queued") { showQueued(); openRun(r.id); return; }
        }
        await Promise.all([load("/api/runs"), loadPred()]);
        openRun(r.id);
      } catch (e) {
        alert(`Couldn't save: ${e.message}`);
      } finally { $("#wkt-body").classList.remove("busy"); }
    };
    wireRunEdit(r);
    if (r.track) { routeByButtons(r); drawRoute($("#r-map"), r.track, `run:${r.id}`); }
    $("#allout").onchange = (e) => save(e.target.checked);
    if ($("#allout-reset")) $("#allout-reset").onclick = () => save(null);
  }
  const rowOpen = (e) => {
    const tr = e.target.closest("tr[data-id]"); if (!tr || e.target.closest("a")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = tr; openRun(tr.dataset.id);
  };
  $("#runs tbody").addEventListener("click", rowOpen);
  $("#runs tbody").addEventListener("keydown", rowOpen);

  function closeWorkout(handled = false) {
    $("#wkt").hidden = true; document.body.classList.remove("modal-open");
    $("#r-map")?._map?.remove();                  // free the map's WebGL context
    $("#w-ideas .map")?._map?.remove();
    if (state.promptId && handled !== true) (state.newRunsLater ||= new Set()).add(state.promptId);   // ✕ = ask again next visit
    if (state.conflictId && handled !== true) (state.conflictsLater ||= new Set()).add(state.conflictId);
    state.promptId = state.conflictId = null;
    state.lastTile?.focus();
    if (handled !== true && !maybeShowConflict()) maybeShowNewRun();   // next conflict or new run, if there is one
  }
  $("#wkt").addEventListener("click", (e) => { if (e.target.id === "wkt") closeWorkout(); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#wkt").hidden) closeWorkout(); });
  const tileOpen = (e) => {
    const t = e.target.closest(".day[data-day]"); if (!t) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = t;
    const x = state.schedDays[+t.dataset.day];
    if (x.runs.length) openRun(x.runs.at(-1).id); else openWorkout(x.w);
  };
  $("#plan-total").addEventListener("mousemove", (ev) => {
    const k = ev.target.closest("[data-load]")?.dataset.load, p = k && state.weekLoads?.[k];
    if (p && k === "now") showTip(`<b>Training load now</b>${acwrTip(p, false)}`, ev);
    else if (p) showTip(`<b>${k === "next" ? "Next 7 days" : "This week"}: training load by ${p.end}</b>${acwrTip(p, true)}`, ev);
    else hideTip();
  });
  $("#plan-total").addEventListener("mouseleave", hideTip);
  $("#plan-week").addEventListener("click", tileOpen);
  $("#plan-week").addEventListener("keydown", tileOpen);

  // ---------- all-time PBs (best efforts within runs; ignores the range filter) ----------
  const PB_DISTANCES = [["1k", "1 km", 1000], ["1mi", "1 mile", 1609.344], ["5k", "5 km", 5000],
    ["10k", "10 km", 10000], ["half", "Half marathon", 21097.5], ["marathon", "Marathon", 42195]];
  function renderAllTime(all) {
    const fmtT = (s) => fmtDur(Math.round(s));
    const runLink = (r) => r.strava_id
      ? `<a href="https://www.strava.com/activities/${encodeURIComponent(r.strava_id)}" target="_blank" rel="noopener" title="Open in Strava">${r.label}</a>` : r.label;
    const day = (r) => dfmt(r.date, { day: "numeric", month: "short", year: "numeric" });
    $("#pbs").innerHTML = PB_DISTANCES.map(([key, name, metres]) => {
      const ranked = all.filter((r) => !noPace(r) && r.efforts?.[key])
        .sort((a, b) => a.efforts[key] - b.efforts[key]);
      if (!ranked.length) return `<div class="pb none"><div class="label">${name}</div><div class="value">–</div><div class="when">Not run yet</div></div>`;
      const [best] = ranked, s = best.efforts[key];
      const others = ranked.slice(1, 5).map((r, i) => `<li><span class="rk">${i + 2}</span><span class="t">${fmtT(r.efforts[key])}</span>
        <span class="r" title="${r.label}">${r.label}</span><span class="d">${dfmt(r.date, { day: "numeric", month: "short", year: "2-digit" })}</span></li>`).join("");
      return `<div class="pb"><div class="label">${name}</div>
        <div class="value">${fmtT(s)}</div>
        <div class="pace">${fmtPace(s / (metres / perUnit()))} /${state.unit}</div>
        <div class="run">${runLink(best)}</div><div class="when">${day(best)}</div>
        ${others ? `<ol class="pb-top">${others}</ol>` : '<div class="next">Only effort so far</div>'}</div>`;
    }).join("");
  }

  // ---------- fitness (Overview) ----------
  // series: [[YYYY-MM-DD, value], ...]
  const series = (pairs) => (pairs || []).filter((p) => p[1] != null).map(([d, v]) => ({ t: parseDate(d + " 12:00:00").getTime(), v }));
  const valueAt = (s, t) => { let v = null; for (const p of s) { if (p.t <= t) v = p.v; else break; } return v; };
  function acwrSeries(all) {
    // acute:chronic workload: last 7 days' distance vs the average week of the last 28 days
    const out = [], day = 864e5, end = new Date(); end.setHours(23, 59, 59, 0);
    for (let t = end.getTime() - 364 * day; t <= end.getTime(); t += 7 * day) {
      const sum = (n) => all.filter((r) => r.date.getTime() > t - n * day && r.date.getTime() <= t).reduce((s, r) => s + r.distance_m, 0);
      const chronic = sum(28) / 4;
      if (chronic > 0) out.push({ t, v: sum(7) / chronic, a: sum(7), c: chronic });
    }
    return out;
  }
  function spark(host, s, from, fmt, band) {
    const pts = s.filter((p) => p.t >= from);
    if (pts.length < 2) return;
    const W = host.clientWidth || 160, H = 38, pad = 3;
    const vs = pts.map((p) => p.v).concat(band || []);
    let lo = Math.min(...vs), hi = Math.max(...vs); if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    const x = (t) => pad + (W - 2 * pad) * ((t - pts[0].t) / Math.max(1, pts.at(-1).t - pts[0].t));
    const y = (v) => H - pad - (H - 2 * pad) * ((v - lo) / (hi - lo));
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" }, host);
    if (band) el("rect", { class: "sp-band", x: 0, width: W, y: y(band[1]), height: Math.max(1, y(band[0]) - y(band[1])) }, svg);
    el("path", { class: "sp", d: pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("") }, svg);
    const dot = el("circle", { class: "sp-dot", r: 3, cx: x(pts.at(-1).t), cy: y(pts.at(-1).v) }, svg);
    svg.addEventListener("mousemove", (ev) => {
      const b = svg.getBoundingClientRect(), mx = ((ev.clientX - b.left) / b.width) * W;
      const p = pts.reduce((m, q) => (Math.abs(x(q.t) - mx) < Math.abs(x(m.t) - mx) ? q : m));
      dot.setAttribute("cx", x(p.t)); dot.setAttribute("cy", y(p.v));
      showTip(`<b>${fmt(p.v, p)}</b><span class="muted">${dfmt(new Date(p.t), { day: "numeric", month: "short", year: "numeric" })}</span>`, ev);
    });
    svg.addEventListener("mouseleave", () => { hideTip(); dot.setAttribute("cx", x(pts.at(-1).t)); dot.setAttribute("cy", y(pts.at(-1).v)); });
  }
  const acwrZone = (v) => (v < 0.8 ? ["low", "Lighter than usual"] : v <= 1.3 ? ["ok", "Productive range"] : v <= 1.5 ? ["high", "Ramping quickly"] : ["risk", "Sharp jump"]);
  function acwrTip(p, projected) {
    const zones = [[0, 0.8, "Under 0.8", "Lighter than usual: recovery, taper, or losing fitness if it lasts"],
      [0.8, 1.3, "0.8–1.3", "Productive: building steadily on what your body is used to"],
      [1.3, 1.5, "1.3–1.5", "Ramping quickly: fine for a week, watch for niggles"],
      [1.5, Infinity, "Over 1.5", "Sharp jump: injury risk rises noticeably"]];
    return `<span class="muted">How this running compares with what you're used to.</span>
      <div class="tip-calc">${projected
        ? `${p.what} <b>≈${dist(p.a)} ${state.unit}</b> ÷ ${p.avg} <b>≈${dist(p.c)} ${state.unit}</b> = <b>${p.v.toFixed(2)}</b> by ${p.end}`
        : `Last 7 days <b>${dist(p.a)} ${state.unit}</b> ÷ average week over the last 28 days <b>${dist(p.c)} ${state.unit}</b> = <b>${p.v.toFixed(2)}</b>`}</div>
      <table class="tip-zones">${zones.map(([lo, hi, r, d]) => `<tr class="${p.v >= lo && p.v < hi ? "on" : ""}"><td>${r}</td><td>${d}</td></tr>`).join("")}</table>
      <span class="muted">Based on distance only, so a week of hard intervals counts the same as easy running.</span>`;
  }
  function renderFitness(all) {
    const host = $("#fitness");
    const P = state.pred;
    if (!P) return;
    const F = P.fitness || {}, from = rangeStart().getTime();
    const since = dfmt(new Date(from), new Date(from).getFullYear() === new Date().getFullYear()
      ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
    $("#fit-hint").textContent = `trends and changes since ${since} (the date range)`;
    const change = (s, dp, lowerBetter, unit = "") => {
      // compare with the value at the start of the range, or the first one after it if the data starts later
      const base = [...s].reverse().find((p) => p.t <= from) || s.find((p) => p.t >= from), b = s.at(-1)?.v;
      if (!base || b == null || base === s.at(-1)) return "";
      const bd = new Date(Math.max(base.t, from));
      const when = dfmt(bd, bd.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
      const d = b - base.v; if (Math.abs(d) < 0.5 * 10 ** -dp) return `<span class="chg">no change since ${when}</span>`;
      const good = lowerBetter ? d < 0 : d > 0;
      return `<span class="chg ${good ? "up" : "down"}">${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(dp)}${unit} since ${when}</span>`;
    };
    // resting HR jumps around day to day, so trend and compare its 7-day average
    const rhrDaily = series(F.rhr);
    const rhr = rhrDaily.map((p) => { const w = rhrDaily.filter((q) => q.t > p.t - 7 * 864e5 && q.t <= p.t); return { t: p.t, v: w.reduce((a, q) => a + q.v, 0) / w.length }; });
    const vdot = series(P.vdot_history), vo2 = series(F.vo2max), hrv = series((F.hrv || []).map((h) => [h[0], h[1]]));
    const age = series(F.fitness_age_history), acwr = acwrSeries(all);
    const hn = F.hrv_now, fa = F.fitness_age, ac = acwr.at(-1)?.v;
    const acZone = ac == null ? "" : ac < 0.8 ? "Lighter than usual" : ac <= 1.3 ? "Steady build: the productive range" : ac <= 1.5 ? "Ramping up quickly" : "Big jump: higher injury risk";
    const HRV_STATUS = { BALANCED: "Balanced", UNBALANCED: "Unbalanced", LOW: "Low", POOR: "Poor" };
    const tiles = [
      vdot.length && { key: "vdot", label: "VDOT", value: vdot.at(-1).v.toFixed(1), sub: "From your race times and hard efforts", chg: change(vdot, 1), s: vdot, fmt: (v) => `VDOT ${v.toFixed(1)}`,
        tip: "Jack Daniels' performance-based fitness score: the VO₂max your best recent effort implies. Drives the race predictions." },
      vo2.length && { key: "vo2", label: "VO₂max", unit: "ml/kg/min", value: vo2.at(-1).v.toFixed(1), sub: `Garmin estimate · ${dfmt(new Date(vo2.at(-1).t))}`, chg: change(vo2, 1), s: vo2, fmt: (v) => `VO₂max ${v.toFixed(1)}`,
        tip: "Garmin's estimate of your maximal oxygen uptake, from heart rate against pace on your runs." },
      rhr.length && { key: "rhr", label: "Resting HR", unit: "bpm", value: Math.round(rhr.at(-1).v), sub: `7-day average · today ${Math.round(rhrDaily.at(-1).v)}`, chg: change(rhr, 0, true, " bpm"), s: rhr, fmt: (v) => `${v.toFixed(1)} bpm (7-day avg)`,
        tip: "Lower usually means a fitter heart. A sudden rise of 5+ bpm can mean fatigue, illness or poor sleep." },
      hn && { key: "hrv", label: "HRV", unit: "ms", value: hn.weeklyAvg, sub: `${HRV_STATUS[hn.status] || (hn.status || "").toLowerCase()} · 7-night average · usual ${hn.baseline?.balancedLow}–${hn.baseline?.balancedUpper}`,
        chg: change(hrv, 0, false, " ms"), s: hrv, fmt: (v) => `${Math.round(v)} ms (7-night avg)`, band: hn.baseline ? [hn.baseline.balancedLow, hn.baseline.balancedUpper] : null, warn: hn.status && hn.status !== "BALANCED",
        tip: "Overnight heart-rate variability. Within your usual range means you're recovering well; below it suggests stress or fatigue." },
      fa?.fitnessAge && { key: "age", label: "Fitness age", unit: "years", value: fa.fitnessAge.toFixed(1), sub: `Actual age ${fa.chronologicalAge}${fa.achievableFitnessAge ? ` · could reach ${fa.achievableFitnessAge.toFixed(1)}` : ""}`,
        chg: change(age, 1, true, " yrs"), s: age, fmt: (v) => `${v.toFixed(1)} years`, tip: "Garmin's fitness age, from VO₂max, resting heart rate, BMI and weekly vigorous activity." },
      ac != null && { key: "acwr", label: "Training load", unit: "acute:chronic", value: ac.toFixed(2), sub: acZone, chg: "", s: acwr, fmt: (v, p) => `${v.toFixed(2)}</b>${dist(p.a)} ${state.unit} in the 7 days to here vs ${dist(p.c)} ${state.unit}/week over the 28 days<b>`,
        band: [0.8, 1.3], warn: ac > 1.5, tip: acwrTip(acwr.at(-1)) },
    ].filter(Boolean);
    host.innerHTML = tiles.map((t) => `<div class="ft${t.warn ? " warn" : ""}" data-k="${t.key}">
      <div class="label">${t.label}</div>
      <div class="value">${t.value}${t.unit ? `<small>${t.unit}</small>` : ""}</div>
      <div class="sub">${t.sub}</div>${t.chg ? `<div class="sub">${t.chg}</div>` : ""}
      <div class="spark" data-k="${t.key}"></div></div>`).join("") || `<p class="empty">No fitness data yet. Sync to fetch it from Garmin.</p>`;
    tiles.forEach((t) => spark(host.querySelector(`.spark[data-k="${t.key}"]`), t.s, from, t.fmt, t.band));
    host.querySelectorAll(".ft").forEach((node) => {
      const t = tiles.find((x) => x.key === node.dataset.k);
      node.addEventListener("mousemove", (ev) => { if (!ev.target.closest(".spark svg")) showTip(`<b>${t.label}</b>${t.tip}`, ev); });
      node.addEventListener("mouseleave", hideTip);
    });
  }

  // ---------- race predictions ----------
  const PRED_DISTANCES = [["5k", "5 km", 5000], ["10k", "10 km", 10000], ["half", "Half marathon", 21097.5], ["marathon", "Marathon", 42195]];
  const pctErr = (p, a) => ((p - a) / a) * 100;
  function renderPredictions() {
    const P = state.pred;
    if (!P) return;
    if (P.error || !P.reference) {
      $("#preds").innerHTML = `<p class="empty">${escapeHtml(P.error || "No efforts of a mile or longer yet: sync some runs first.")}</p>`; return;
    }
    const fmtT = (s) => (s ? fmtDur(Math.round(s)) : "–");
    $("#pred-hint").textContent = `${P.garmin ? "Garmin's predictions. VDOT and Riegel are " : ""}based on ${P.reference.key === "1mi" ? "a 1 mile" : `a ${P.reference.key}`} effort on ${dfmt(parseDate(P.reference.date + " 12:00:00"))} · VDOT ${P.vdot.toFixed(1)}`;
    $("#preds").innerHTML = PRED_DISTANCES.map(([key, name, metres]) => {
      const p = P.predictions[key];
      const mm = mainPred(P, key), t = mm.t, delta = mm.ago ? t - mm.ago : null;
      const chg = delta == null || Math.abs(delta) < (mm.garmin ? metres / 700 : 1) ? `<div class="when">No change in 3 months</div>`   // Garmin moves by seconds
        : `<div class="when ${delta < 0 ? "up" : "down"}">${delta < 0 ? "▲" : "▼"} ${fmtT(Math.abs(delta))} ${delta < 0 ? "faster" : "slower"} than 3 months ago</div>`;
      const rows = [
        mm.garmin ? ["VDOT", p.vdot, "Jack Daniels' formulas, from your best recent effort"] : null,
        ["Riegel", p.riegel, "Classic formula: T₂ = T₁ × (D₂/D₁)^1.06, from the same effort"],
      ].filter(Boolean);
      return `<div class="pb pred"><div class="label">${name} · ${mm.garmin ? "Garmin" : "VDOT"}</div>
        <div class="value">${fmtT(t)}</div>
        <div class="pace">${fmtPace(t / (metres / perUnit()))} /${state.unit}</div>
        ${chg}
        <dl class="alts">${rows.map(([k, v, why]) => `<div title="${why}"><dt>${k}</dt><dd>${fmtT(v)}</dd></div>`).join("")}</dl></div>`;
    }).join("");
    renderPredChart();
    renderEasyOutlook();
    renderTrainingPaces();
    renderMethod();
  }

  function renderPredChart() {
    const host = $("#pred-chart"); host.innerHTML = "";
    const P = state.pred, key = state.predDist;
    const mine = P.history.filter((h) => h[key]).map((h) => ({ t: parseDate(h.date + " 12:00:00").getTime(), v: h[key] }));
    const garmin = (P.garmin_history || []).filter((h) => h[key] && h.date).map((h) => ({ t: parseDate(h.date + " 12:00:00").getTime(), v: h[key] }));
    if (P.garmin?.[key]) garmin.push({ t: Date.now(), v: P.garmin[key] });
    const series = [["s1", "Garmin", garmin], ["", "VDOT", mine]].filter((s) => s[2].length);
    const all = series.flatMap((s) => s[2]);
    if (all.length < 2) { host.innerHTML = `<p class="empty">Not enough history yet.</p>`; return; }
    const W = host.clientWidth || 500, H = 220, Pd = { l: 58, r: 12, t: 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Predicted ${key} time over time` }, host);
    const t0 = Math.min(...all.map((d) => d.t)), t1 = Math.max(...all.map((d) => d.t));
    const vs = all.map((d) => d.v), span = Math.max(...vs) - Math.min(...vs);
    const unit = span > 1800 ? 600 : span > 600 ? 300 : span > 180 ? 60 : 30;
    const lo = Math.floor((Math.min(...vs) - unit / 2) / unit) * unit, hi = Math.ceil((Math.max(...vs) + unit / 2) / unit) * unit;
    const x = (t) => Pd.l + (W - Pd.l - Pd.r) * ((t - t0) / Math.max(1, t1 - t0));
    const y = (v) => Pd.t + (H - Pd.t - Pd.b) * ((v - lo) / (hi - lo));   // faster = higher
    const step = Math.max(unit, Math.ceil((hi - lo) / 5 / unit) * unit);
    for (let v = lo; v <= hi; v += step) {
      el("line", { x1: Pd.l, x2: W - Pd.r, y1: y(v), y2: y(v), class: "gridline" }, svg);
      el("text", { x: Pd.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = fmtDur(v);
    }
    const nT = Math.max(2, Math.min(7, Math.floor((W - Pd.l) / 80)));
    for (let i = 0; i < nT; i++) {
      const t = t0 + ((t1 - t0) * i) / (nT - 1);
      el("text", { x: x(t), y: H - 6, "text-anchor": i === 0 ? "start" : i === nT - 1 ? "end" : "middle" }, svg).textContent = dfmt(new Date(t), { month: "short", year: "2-digit" });
    }
    for (const [cls, name, pts] of series) {
      el("path", { class: `avg ${cls}`, d: pts.map((d, i) => `${i ? "L" : "M"}${x(d.t).toFixed(1)},${y(d.v).toFixed(1)}`).join("") }, svg);
      pts.forEach((d) => {
        const c = el("circle", { class: `mk ${cls}`, cx: x(d.t), cy: y(d.v), r: 4 }, svg);
        c.addEventListener("mousemove", (ev) => showTip(`<b>${name}</b><span class="muted">${dfmt(new Date(d.t), { day: "numeric", month: "short", year: "numeric" })}</span><br>${fmtDur(Math.round(d.v))}`, ev));
        c.addEventListener("mouseleave", hideTip);
      });
    }
  }

  function renderEasyOutlook() {
    const tr = state.pred.easy_trend, conv = perUnit() / 1000, u = state.unit;
    if (!tr) { $("#easy-outlook").innerHTML = `<p class="empty">Needs at least 8 easy runs in the last 16 weeks.</p>`; return; }
    const end = tr.projection.at(-1), race = state.pred.race_day;
    const wk = tr.slope_s_per_week * conv;
    const trendTxt = Math.abs(wk) < 0.3 ? "holding steady" : `${wk < 0 ? "getting faster" : "getting slower"} by about ${Math.abs(wk).toFixed(1)} s/${u} a week`;
    const when = dfmt(parseDate(end.date + " 12:00:00"), { day: "numeric", month: "short", year: "numeric" });
    $("#easy-outlook").innerHTML = `<div class="outlook">
      <div><div class="label">Easy pace now</div><div class="big">${fmtPace(tr.now * conv)}<small> /${u}</small></div></div>
      <div><div class="label">${race ? "Before race day" : "In 12 weeks"} (${when})</div><div class="big">${fmtPace(end.pace * conv)}<small> /${u}</small></div>
        <div class="when">likely ${fmtPace(end.lo * conv)}–${fmtPace(end.hi * conv)}</div></div></div>
      <p class="note">From ${tr.n} easy runs since ${dfmt(parseDate(tr.since + " 12:00:00"))}, you're ${trendTxt}. Single runs vary by about ±${Math.round(tr.spread_runs * conv)} s/${u}
      (hills, heat, tiredness), so the trend uses a robust straight-line fit (Theil–Sen) that isn't thrown off by odd runs.
      Gains slow down over time, so the projection follows the trend for 12 weeks at most and then holds level.
      Easy = tagged Easy run, Recovery or Long run, or titled easy, base, recovery or long, or neither with average heart rate at or below ${Math.round(state.pred.hr_ceiling || 0)} bpm (your zone 4 floor).</p>`;
  }

  function renderTrainingPaces() {
    const tp = state.pred.training_paces, mps = (v) => perUnit() / v;   // m/s -> s per unit
    if (!tp) { $("#train-paces").innerHTML = ""; return; }
    const rng = ([a, b]) => (Math.abs(a - b) < 1e-6 ? fmtPace(mps(a)) : `${fmtPace(mps(Math.max(a, b)))}–${fmtPace(mps(Math.min(a, b)))}`);
    const rows = [["Easy / long", tp.easy, "Most of your running. Conversational."], ["Marathon", tp.marathon, "Race pace at your current VDOT."],
      ["Threshold", tp.threshold, "Comfortably hard, about an hour's race effort. Tempo runs, cruise intervals."],
      ["Interval", tp.interval, "Hard 3–5 min reps (VO₂max)."]];
    $("#train-paces").innerHTML = `<table class="mini"><tbody>${rows.map(([n, v, w]) => `<tr><th>${n}</th><td class="n">${rng(v)} /${state.unit}</td><td class="w">${w}</td></tr>`).join("")}</tbody></table>`;
  }

  function renderMethod() {
    const P = state.pred, ref = P.reference, fmtT = (s) => fmtDur(Math.round(s));
    const bt = P.backtest.filter((b) => b.all_out && b.riegel);
    const mae = (k) => bt.length ? bt.reduce((t, b) => t + Math.abs(pctErr(b[k], b.actual)), 0) / bt.length : null;
    const mV = mae("vdot"), mR = mae("riegel");
    $("#bt-hint").textContent = bt.length ? `checked against ${plural(bt.length, "past race")}` : "";
    const sign = (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
    $("#pred-method").innerHTML = `<div class="method">
      <div><h3>Garmin</h3>
        <p>From your VO₂max and recent training. It's the main figure whenever Garmin has one, and the one your goals and the marathon pace check use.</p></div>
      <div><h3>VDOT</h3>
        <p>Your strongest effort in the last 12 weeks: <b>${ref.key === "1mi" ? "1 mile" : ref.key} in ${fmtT(ref.seconds)}</b>, within <b>${escapeHtml(ref.run)}</b> (${dfmt(parseDate(ref.date + " 12:00:00"), { day: "numeric", month: "short", year: "numeric" })}).
        Jack Daniels' formulas turn that into a fitness score of <b>${P.vdot.toFixed(1)}</b> and an equivalent time at every distance.</p></div>
      <div><h3>Riegel</h3>
        <p>The classic formula, T₂ = T₁ × (D₂/D₁)<sup>1.06</sup>, from the same effort.</p></div>
      <div><h3>How to read them</h3>
        <p>Each is what you could run all-out today, not after the rest of your plan. VDOT and Riegel assume you're as well trained for long races as for short ones,
        so they're often too fast for a half or a marathon until you've built the long runs. The spread between the three is a fair guide to the uncertainty.</p></div>
    </div>
    ${P.backtest.length ? `<h3 class="bt-h">Checked against your past races</h3>
    <p class="note">Each race predicted using only the runs before it.${mV != null ? ` Average miss: <b>${mV.toFixed(1)}%</b> for VDOT and <b>${mR.toFixed(1)}%</b> for Riegel.` : ""} Garmin's isn't here because it only keeps monthly figures. To change which runs count, use the <b>All-out effort</b> switch on a run.</p>
    <div class="table-wrap"><table class="bt"><thead><tr><th>Race</th><th>Date</th><th class="n">Actual</th><th class="n">VDOT</th><th class="n">Miss</th><th class="n">Riegel</th><th class="n">Miss</th></tr></thead><tbody>
    ${P.backtest.map((b) => `<tr class="${b.all_out ? "" : "dim"}" ${b.all_out ? "" : 'title="Much slower than your fitness at the time, so left out of the averages"'}>
      <td>${escapeHtml(b.title)}${b.all_out ? "" : " <small>not all-out</small>"}</td><td>${dfmt(parseDate(b.date + " 12:00:00"), { day: "numeric", month: "short", year: "2-digit" })}</td>
      <td class="n">${fmtT(b.actual)}</td><td class="n">${fmtT(b.vdot)}</td><td class="n">${sign(pctErr(b.vdot, b.actual))}</td>${b.riegel ? `<td class="n">${fmtT(b.riegel)}</td><td class="n">${sign(pctErr(b.riegel, b.actual))}</td>` : "<td></td><td></td>"}</tr>`).join("")}
    </tbody></table></div>` : ""}`;
  }

  // ---------- calendar heatmap (last 52 weeks, sequential blue) ----------
  function renderHeat(all) {
    const host = $("#heat"); host.innerHTML = "";
    const byDay = {};
    all.forEach((r) => { const k = dayKey(r.date); (byDay[k] ||= { m: 0, names: [] }).m += r.distance_m; byDay[k].names.push(r.label); });
    const gymDay = {};
    allSessions().forEach((x) => (gymDay[dayKey(x.date)] ||= []).push(x.label));
    $(".st-key").hidden = !Object.keys(gymDay).length;
    const end = new Date(); end.setHours(0, 0, 0, 0);
    const start = mondayOf(new Date(end - 364 * 864e5));
    const cell = 13, g = 3, L = 28, T = 18;
    const nWeeks = Math.ceil(((end - start) / 864e5 + 1) / 7);
    const svg = el("svg", { width: L + nWeeks * (cell + g), height: T + 7 * (cell + g), role: "img", "aria-label": "Daily distance calendar" }, host);
    ["Mon", "", "Wed", "", "Fri", "", "Sun"].forEach((d, i) => d && (el("text", { x: 0, y: T + i * (cell + g) + 10 }, svg).textContent = d));
    const thresholds = [5, 10, 15].map((k) => k * 1000); // m: <5k, 5-10k, 10-15k, 15k+
    let lastMonth = -1;
    for (let d = new Date(start), i = 0; d <= end; d.setDate(d.getDate() + 1), i++) {
      const w = Math.floor(i / 7), dow = i % 7, k = dayKey(d), v = byDay[k]?.m || 0;
      if (dow === 0 && d.getMonth() !== lastMonth) {
        lastMonth = d.getMonth();
        el("text", { x: L + w * (cell + g), y: 11 }, svg).textContent = d.toLocaleDateString(undefined, { month: "short" });
      }
      const lvl = v === 0 ? 0 : 1 + thresholds.filter((t) => v >= t).length;
      const gx = gymDay[k];
      const rect = el("rect", { x: L + w * (cell + g), y: T + dow * (cell + g), width: cell, height: cell, fill: `var(--seq-${lvl})`, ...(gx ? { class: "st-day" } : {}) }, svg);
      const day = new Date(d);
      const gymTxt = gx ? `<br><span class="st-txt">Strength: ${gx.join(", ")}</span>` : "";
      rect.addEventListener("mousemove", (ev) => showTip(`<b>${dfmt(day, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</b>${v ? `${dist(v)} ${state.unit}<br><span class="muted">${byDay[k].names.join(", ")}</span>` : `<span class="muted">${gx ? "No run" : "Rest day"}</span>`}${gymTxt}`, ev));
      rect.addEventListener("mouseleave", hideTip);
    }
    host.scrollLeft = host.scrollWidth;
  }

  // ---------- photos and videos on runs and gym sessions, like Strava's (media.py) ----------
  // a run's photos: those on the server, then any picked offline and waiting to upload
  const mediaOf = (key) => [...(state.media?.items?.[key] || []), ...(state.mediaQueue || []).filter((x) => x.key === key)
    .map((x) => ({ id: `q${x.id}`, qid: x.id, kind: (x.type || "").startsWith("video") ? "video" : "photo", url: x.url, pending: true }))];
  const mediaSrc = (m, big) => m.url || `/media/${big || m.kind === "video" ? m.file : m.thumb || m.file}`;
  function loadMedia() {
    return fetch("/api/media").then((r) => (r.ok ? r.json() : null)).then((b) => {
      if (!b) return;
      state.media = b; render(); mediaImportView();
      if (b.importing?.state === "running") setTimeout(loadMedia, 2000);
    }).catch(() => {});
  }
  const mediaTile = (key, m, i, more) => `<button type="button" class="m-tile${m.pending ? " pend" : ""}" data-media="${escapeHtml(key)}" data-mi="${i}" aria-label="${m.kind === "video" ? "Video" : "Photo"} ${i + 1}">${
    m.kind === "video" ? `<video src="${mediaSrc(m)}#t=0.1" muted playsinline preload="metadata"></video><i class="m-play" aria-hidden="true">▶</i>`
      : `<img src="${mediaSrc(m)}" alt="" loading="lazy">`}${more ? `<span class="m-more">+${more}</span>` : ""}${m.pending ? `<span class="m-wait">Waiting to upload</span>` : ""}</button>`;
  // on a feed card: the route map and the first photo side by side, as Strava does, or the photos alone
  function feedMedia(key, map) {
    const ms = mediaOf(key);
    if (!ms.length) return map;
    const show = map ? 1 : Math.min(ms.length, 2), extra = ms.length - show;
    return `<div class="fc-media${map ? " with-map" : ""} n${show}">${map}${ms.slice(0, show).map((m, i) => mediaTile(key, m, i, i === show - 1 && extra)).join("")}</div>`;
  }
  // in a run or session's pop-up: every photo, and adding more
  function mediaSection(key) {
    const ms = mediaOf(key);
    return `<section class="m-sec" data-key="${escapeHtml(key)}">
      <div class="m-h"><h4 class="r-h4">Photos</h4>${ms.length ? `<label class="linkish m-add">Add<input type="file" class="vh" multiple accept="image/*,video/*"></label>` : ""}</div>
      ${ms.length ? `<div class="m-grid">${ms.map((m, i) => mediaTile(key, m, i)).join("")}</div>`
        : `<label class="m-empty"><input type="file" class="vh" multiple accept="image/*,video/*"><span aria-hidden="true">+</span> Add photos or videos</label>`}
      <p class="hint m-msg" hidden></p></section>`;
  }
  function refreshMedia(key) {
    document.querySelectorAll(".m-sec").forEach((s) => { if (s.dataset.key === key) s.outerHTML = mediaSection(key); });
    document.querySelectorAll(".map").forEach((h) => { if (h._mkey === key) drawPins(h); });
    render();
  }
  function uploadMedia(key, files, sec) {
    const msg = sec.querySelector(".m-msg"), say = (t) => { msg.hidden = !t; msg.textContent = t || ""; };
    const later = (lost) => {                                          // no connection: keep them here for now
      if (lost) { state.offline ||= true; renderOffline(); }             // and keep checking, to upload them when it's back
      return queueMedia(key, files).then(() => {
      const s = document.querySelector(`.m-sec[data-key="${CSS.escape(key)}"] .m-msg`);
      if (s) { s.hidden = false; s.textContent = `Kept on this phone: ${files.length === 1 ? "it uploads" : "they upload"} when you're back online.`; }
    }).catch((e) => say(`Couldn't keep ${files.length === 1 ? "it" : "them"} on this phone: ${e.message}`)); };
    if (isOff()) { later(); return; }
    const fd = new FormData(); for (const f of files) fd.append("files", f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/media/${encodeURIComponent(key)}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) say(`Uploading ${plural(files.length, "file")}… ${Math.round((e.loaded / e.total) * 100)}%`); };
    xhr.upload.onload = () => say("Making small copies…");
    xhr.onload = () => {
      let b = {}; try { b = JSON.parse(xhr.responseText); } catch { /* not JSON: a proxy's error page */ }
      if ([502, 503, 504].includes(xhr.status)) { later(true); return; }  // the Pi can't be reached
      if (xhr.status !== 200) { say(b.error || (xhr.status === 413 ? "Too big to upload in one go: try fewer at a time." : `Couldn't upload (${xhr.status}).`)); return; }
      state.media = b; refreshMedia(key);
      if (b.errors?.length) { const s = document.querySelector(`.m-sec[data-key="${CSS.escape(key)}"] .m-msg`); if (s) { s.hidden = false; s.textContent = `Skipped: ${b.errors.join("; ")}`; } }
    };
    xhr.onerror = () => later(true);
    say(`Uploading ${plural(files.length, "file")}…`);
    xhr.send(fd);
  }
  $("#wkt-body").addEventListener("change", (e) => {
    const inp = e.target.closest(".m-sec input[type=file]"); if (!inp?.files?.length) return;
    const sec = inp.closest(".m-sec"); uploadMedia(sec.dataset.key, [...inp.files], sec); inp.value = "";
  });
  // a photo tapped anywhere (feed card or pop-up) opens it full screen, not the card
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-media]"); if (!t) return;
    e.preventDefault(); e.stopPropagation(); openViewer(t.dataset.media, +t.dataset.mi);
  }, true);
  function openViewer(key, at = 0) {
    const p = openPanel("gview");
    const draw = (i) => {
      const ms = mediaOf(key); if (!ms.length) { closePanel(p); return; }
      p.firstElementChild.innerHTML = `<header class="gv-top"><button type="button" data-a="close" aria-label="Close">✕</button>
          <span class="gv-n"></span><button type="button" data-a="more" aria-label="Options">⋯</button></header>
        <div class="gv-strip">${ms.map((m) => `<figure>${m.kind === "video" ? `<video src="${mediaSrc(m, true)}" controls playsinline preload="metadata"></video>`
          : `<img src="${mediaSrc(m, true)}" alt="">`}</figure>`).join("")}</div>`;
      const strip = p.querySelector(".gv-strip"), n = p.querySelector(".gv-n");
      const cur = () => Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth));
      const show = () => { n.textContent = ms.length > 1 ? `${cur() + 1} of ${ms.length}` : "";
        strip.querySelectorAll("video").forEach((v, k) => { if (k !== cur()) v.pause(); }); };
      requestAnimationFrame(() => { strip.scrollLeft = Math.min(i, ms.length - 1) * strip.clientWidth; show(); });
      strip.addEventListener("scroll", show, { passive: true });
      p._cur = cur; p._strip = strip;
    };
    draw(at);
    const close = () => { removeEventListener("keydown", keys); closePanel(p); };
    const keys = (e) => {
      if (e.key === "Escape") close();
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") p._strip.scrollBy({ left: (e.key === "ArrowRight" ? 1 : -1) * p._strip.clientWidth, behavior: "smooth" });
    };
    addEventListener("keydown", keys);
    p.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "close" || e.target === p) return close();
      if (a !== "more") return;
      const i = p._cur(), m = mediaOf(key)[i], what = m.kind === "video" ? "video" : "photo";
      if (m.pending) {
        if (await choose(`This ${what} hasn't uploaded yet`, "It's kept on this phone and uploads when you're back online.", [{ label: "Don't upload it", value: true, danger: true }])) {
          await dropQueued(m.qid); refreshMedia(key); renderOffline(); draw(Math.min(i, mediaOf(key).length - 1));
        }
        return;
      }
      if (isOff()) { await choose(`This ${what}`, "Photos can be changed when you're back online.", []); return; }
      const mappable = /^(run|walk):/.test(key) && findAct(key.split(":").slice(1).join(":"))?.track;
      const v = await choose(`This ${what}`, null, [i > 0 && { label: "Show it first on the card", value: "first" },
        mappable && { label: m.pin ? "Move it on the map" : "Pin it on the map", value: "pin" },
        mappable && m.pin && { label: "Take it off the map", value: "unpin" },
        { label: `Delete ${what}`, value: "del", danger: true }].filter(Boolean));
      if (v === "pin") { pinOnRoute(key, m); return; }
      if (v === "unpin") {
        try {
          const res = await fetch(`/api/media/${encodeURIComponent(key)}/${m.id}/pin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: null }) });
          const out = await res.json(); if (!res.ok) throw new Error(out.error || res.statusText);
          state.media = out; refreshMedia(key);
        } catch (err) { alert(`Couldn't change it: ${err.message}`); }
        return;
      }
      if (v === "del" && !await choose(`Delete this ${what}?`, "It's removed from Run Log. Any copy in Strava or on your phone stays.", [{ label: `Delete ${what}`, value: true, danger: true }])) return;
      if (!v) return;
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(key)}/${m.id}${v === "first" ? "/first" : ""}`, { method: v === "first" ? "POST" : "DELETE" });
        const b = await res.json(); if (!res.ok) throw new Error(b.error || res.statusText);
        state.media = b; refreshMedia(key);
        draw(v === "first" ? 0 : Math.min(i, mediaOf(key).length - 1));
      } catch (err) { alert(`Couldn't change it: ${err.message}`); }
    });
  }

  // ----- photos picked while offline: kept on this device (IndexedDB holds the files) and uploaded once back online --
  state.mediaQueue = [];                    // [{id, key, name, type, blob, url}]
  const mqDb = () => (mqDb.p ||= new Promise((ok, no) => {
    const r = indexedDB.open("runlog-media-queue", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files", { keyPath: "id", autoIncrement: true });
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  }));
  async function mqRun(mode, fn) {
    const db = await mqDb();
    return new Promise((ok, no) => {
      const tx = db.transaction("files", mode), req = fn(tx.objectStore("files"));
      tx.oncomplete = () => ok(req?.result); tx.onerror = () => no(tx.error);
    });
  }
  const mqItem = (x) => ({ ...x, url: URL.createObjectURL(x.blob) });
  async function loadMediaQueue() {
    try { state.mediaQueue = ((await mqRun("readonly", (s) => s.getAll())) || []).map(mqItem); } catch { state.mediaQueue = []; }
    if (state.mediaQueue.length) { render(); renderOffline(); flushMedia(); }
  }
  async function queueMedia(key, files) {
    for (const f of files) {
      const x = { key, name: f.name, type: f.type, at: new Date().toISOString(), blob: new Blob([await f.arrayBuffer()], { type: f.type }) };
      x.id = await mqRun("readwrite", (s) => s.add(x));
      state.mediaQueue.push(mqItem(x));
    }
    refreshMedia(key); renderOffline();
  }
  async function dropQueued(id) {
    const x = state.mediaQueue.find((q) => q.id === id); if (!x) return;
    await mqRun("readwrite", (s) => s.delete(id)).catch(() => {});
    URL.revokeObjectURL(x.url); state.mediaQueue = state.mediaQueue.filter((q) => q !== x);
  }
  let mqFlushing = false;
  async function flushMedia() {
    if (mqFlushing || isOff() || isDemo() || !state.mediaQueue.length) return;
    mqFlushing = true;
    const keys = new Set();
    try {
      for (const x of [...state.mediaQueue]) {
        const fd = new FormData(); fd.append("files", x.blob, x.name || "photo.jpg");
        let res;
        try { res = await fetch(`/api/media/${encodeURIComponent(x.key)}`, { method: "POST", body: fd }); } catch { break; }   // still offline
        if ([502, 503, 504].includes(res.status)) break;
        const b = await res.json().catch(() => ({}));
        if (res.ok) state.media = b;
        else if (res.status !== 413) alert(`A photo picked offline couldn't be added: ${b.error || res.statusText}`);
        await dropQueued(x.id); keys.add(x.key);       // added, or one the server will never take
      }
    } finally {
      mqFlushing = false;
      keys.forEach(refreshMedia); renderOffline();
    }
  }
  // ----- More → Photos from Strava: upload the export zip; its photos go onto your runs and sessions -----
  function mediaImportView() {
    const host = $("#media-import"); if (!host) return;
    const m = state.media || {}, run = m.importing, last = m.strava_import;
    const count = Object.values(m.items || {}).reduce((t, xs) => t + xs.length, 0);
    const busy = run?.state === "running";
    const un = last && Object.entries(last.unmatched || {}).map(([k, v]) => `${v} from ${k === "Unreadable" ? "files it couldn't read" : `${k.toLowerCase()}s`}`).join(", ");
    $("#media-import-hint").textContent = `${count} ${count === 1 ? "photo or video" : "photos and videos"} in Run Log`;
    host.innerHTML = `${busy ? `<p class="m-prog">Importing… ${run.done || 0} of ${run.total || "?"}<span><i style="width:${run.total ? (run.done / run.total) * 100 : 3}%"></i></span></p>` : ""}
      ${run?.state === "error" ? `<p class="m-prog down">${escapeHtml(run.error)}</p>` : ""}
      ${last && !busy ? `<p class="hint">Last import: ${escapeHtml(last.file)}, ${dfmt(new Date(last.at), { day: "numeric", month: "short", year: "numeric" })}. ${plural(last.added, "new file")} onto ${last.activities} ${last.activities === 1 ? "run or session" : "runs and sessions"}${un ? `; left out ${un} (not in Run Log)` : ""}.</p>` : ""}
      <label class="sync online-only${busy ? " busy" : ""}" id="media-zip-l"><input type="file" class="vh" accept=".zip,application/zip" id="media-zip">Upload Strava export</label>
      <p class="hint" id="media-zip-msg" hidden></p>`;
  }
  $("#media-import")?.addEventListener("change", (e) => {
    const f = e.target.closest("#media-zip")?.files?.[0]; if (!f) return;
    const say = (t) => { const s = $("#media-zip-msg"); s.hidden = !t; s.textContent = t; };
    const fd = new FormData(); fd.append("file", f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/media-import/strava");
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) say(`Uploading ${f.name}… ${Math.round((ev.loaded / ev.total) * 100)}%`); };
    xhr.onload = () => {
      let b = {}; try { b = JSON.parse(xhr.responseText); } catch { /* proxy error page */ }
      if (xhr.status !== 200) { say(b.error || (xhr.status === 413 ? "That zip is too big for the server to take in one go." : `Couldn't upload (${xhr.status}).`)); return; }
      state.media = b; mediaImportView(); setTimeout(loadMedia, 1500);
    };
    xhr.onerror = () => say("Couldn't reach the server: check your connection and try again.");
    say(`Uploading ${f.name}…`); xhr.send(fd);
  });

  // photos on a run or walk with a route that aren't on its map yet
  const toPin = (key, act) => (act.track ? (state.media?.items?.[key] || []).filter((m) => !m.pin).length : 0);
  const PIN_DONE = "Every photo is on its map.";
  // ---------- table ----------
  const TAG_FILTERS = [["all", "All", () => true], ["race", "Race", (r) => r.tags?.includes("race")],
    ["long_run", "Long run", (r) => r.tags?.includes("long_run")], ["workout", "Workout", (r) => r.tags?.includes("workout")],
    ["easy", "Easy run", (r) => r.tags?.includes("easy")], ["recovery", "Recovery", (r) => r.tags?.includes("recovery")], ["none", "No tag", (r) => !r.tags?.length],
    ["all_out", "All-out efforts", (r) => r.all_out], ["unpinned", "Unpinned photos", (r) => toPin(`run:${r.id}`, r)]];
  // ---------- the Runs feed (phones): a card a run, like Strava's, each with a picture of its route ----------
  const stravaTime = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${m}m` : `${m}m ${s % 60}s`; };
  function renderFeed(rows, f, q) {
    const host = $("#feed"); if (!host) return;
    if (!phone()) { host.innerHTML = ""; return; }
    const who = state.data?.athlete || "You";
    host.innerHTML = rows.map((r) => `<article class="fc" data-id="${escapeHtml(r.id)}" tabindex="0" role="button" aria-label="${escapeHtml(r.label)}, ${dfmt(r.date, { day: "numeric", month: "long" })}">
      <div class="fc-h"><span class="fc-av" aria-hidden="true">${escapeHtml(who[0])}</span>
        <div><b>${escapeHtml(who)}</b><span>${dfmt(r.date, { day: "numeric", month: "long", year: "numeric" })} at ${r.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}${/treadmill/.test(r.type) ? " · Treadmill" : ""}${r.source === "strava" ? " · from Strava" : ""}</span></div></div>
      <h3 class="fc-t">${escapeHtml(r.label)}</h3>
      ${r.description ? `<p class="fc-d">${escapeHtml(r.description)}</p>` : ""}
      <div class="fc-stats"><div><span>Distance</span><b>${dist(r.distance_m, 2)} ${state.unit}</b></div>
        <div><span>Pace</span><b>${noPace(r) ? "–" : `${fmtPace(paceSec(r))} /${state.unit}`}</b></div>
        <div><span>Time</span><b>${stravaTime(r.duration_s)}</b></div></div>
      ${tagPills(r) || r.shoe || r.pending ? `<div class="fc-foot">${tagPills(r)}${r.shoe ? `<span class="fc-shoe">${escapeHtml(shoeName(r.shoe))}</span>` : ""}${r.pending ? `<span class="pend">${r.pending === "conflict" ? "sync conflict" : "waiting to sync"}</span>` : ""}</div>` : ""}
      ${feedMedia(`run:${r.id}`, r.track ? `<div class="fc-map"><img alt="" data-key="${escapeHtml(r.track)}"${snaps.get(r.track) ? ` src="${snaps.get(r.track)}" class="in"` : ""}></div>` : "")}
    </article>`).join("") || `<p class="empty">${f[0] === "unpinned" ? PIN_DONE : `No ${f[0] === "all" ? "" : f[1].toLowerCase() + " "}runs ${q ? "match that" : "in this range"}.`}</p>`;
    host.querySelectorAll(".fc-map img:not([src])").forEach((img) => snapSeen.observe(img));
  }
  const feedOpen = (e) => {
    const c = e.target.closest(".fc[data-id]"); if (!c || e.target.closest("a")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = c; openRun(c.dataset.id);
  };
  $("#feed").addEventListener("click", feedOpen);
  $("#feed").addEventListener("keydown", feedOpen);
  let qt; $("#run-q").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { state.runQuery = e.target.value; render(); }, 150); });
  $("#filt-btn").addEventListener("click", () => {
    $("#filt-btn").setAttribute("aria-expanded", $("#tag-filter").classList.toggle("open"));
  });

  // Route pictures: one hidden map draws each run's route in turn and keeps a picture of it, so a long feed doesn't
  // need a live map per card. Only cards coming into view are drawn.
  const snaps = new Map();                 // track key -> picture (data URL), or null if there's no map for it
  const snapQ = []; let snapper = null, snapping = false;
  const snapSeen = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { snapSeen.unobserve(e.target); snapQ.push(e.target); }
    snapNext();
  }, { rootMargin: "600px 0px" });
  async function snapMap() {
    if (snapper) return snapper;
    await loadMapLibre();
    // drawn at the size the card shows it (and at the screen's sharpness), so roads and labels look as they do on the
    // run's own map rather than shrunk from a bigger picture
    const box = document.createElement("div"); box.className = "snap-box"; box.setAttribute("aria-hidden", "true");
    const w = Math.round(document.querySelector(".page:not([hidden]) .fc-map")?.clientWidth || $("#feed").clientWidth || innerWidth);
    box.style.width = `${w}px`; box.style.height = `${Math.round(w / 2)}px`;
    document.body.append(box);
    const dark = darkUI();
    const map = new maplibregl.Map({ container: box, style: dark ? OFM("dark") : OFM("positron"), interactive: false,
      attributionControl: false, fadeDuration: 0, preserveDrawingBuffer: true, pixelRatio: Math.min(3, devicePixelRatio || 1) });
    await new Promise((res, rej) => { map.once("load", res); map.once("error", rej); });
    tuneStyle(map, document.body, dark);
    const round = { "line-join": "round", "line-cap": "round" };
    map.addSource("r", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addSource("ends", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "r-halo", type: "line", source: "r", layout: round, paint: { "line-color": dark ? "#111111" : "#ffffff", "line-width": 6.5, "line-opacity": dark ? 0.7 : 0.9 } });
    map.addLayer({ id: "r", type: "line", source: "r", layout: round, paint: { "line-color": "#fc5200", "line-width": 3.5 } });
    map.addLayer({ id: "ends", type: "circle", source: "ends", paint: { "circle-radius": 5.5, "circle-color": ["get", "c"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
    return (snapper = map);
  }
  async function snapNext() {
    if (snapping) return; snapping = true;
    try {
      while (snapQ.length) {
        const img = snapQ.shift(), key = img.dataset.key;
        if (!snaps.has(key)) {
          let url = null;
          try {
            const res = await fetch(`/api/tracks/${encodeURIComponent(key)}`); if (!res.ok) throw new Error();
            const pts = await res.json();
            if (pts.length > 1) {
              const map = await snapMap(), ll = pts.map((p) => [p[1], p[0]]);
              map.getSource("r").setData({ type: "Feature", geometry: { type: "LineString", coordinates: ll } });
              map.getSource("ends").setData({ type: "FeatureCollection", features: [[ll.at(-1), "#191919"], [ll[0], "#1fa45a"]]
                .map(([c, col]) => ({ type: "Feature", properties: { c: col }, geometry: { type: "Point", coordinates: c } })) });
              const xs = ll.map((p) => p[0]), ys = ll.map((p) => p[1]);
              map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 24, duration: 0 });
              await new Promise((ok) => { const t = setTimeout(ok, 8000); map.once("idle", () => { clearTimeout(t); ok(); }); });
              url = map.getCanvas().toDataURL("image/jpeg", 0.8);
            }
          } catch { url = null; }
          snaps.set(key, url);
        }
        // every card showing this route (the feed may have been redrawn meanwhile)
        document.querySelectorAll(`.fc-map img[data-key="${CSS.escape(key)}"]`).forEach((im) => {
          const u = snaps.get(key);
          if (u) { im.src = u; im.classList.add("in"); } else im.closest(".fc-map")?.remove();
        });
      }
    } finally { snapping = false; }
  }

  // ---------- phone home: at a glance, the last 12 weeks, runs to name, You ----------
  const phone = () => matchMedia("(max-width: 700px)").matches;
  function toName() {
    return (state.data?.new_runs || []).map((n) => ({ n, r: findAct(n.id) })).filter((x) => x.r);
  }
  // a row of chips at the top of Plan and Runs: the next workout, runs waiting for a title, race day
  function renderGlance() {
    const today = dayKey(new Date()), days = state.schedDays || [];
    const ni = days.findIndex((x) => x.k >= today && x.w && !x.w.rest && !x.runs.length && !isSkipped(x.w));
    const chips = [];
    if (ni >= 0) {
      const x = days[ni], when = x.k === today ? "today" : dfmt(new Date(x.k + "T00:00"), { weekday: "short" });
      chips.push(`<button type="button" class="chip-b" data-go="day" data-i="${ni}"><b>${escapeHtml(x.w.name)}</b> ${when}${x.w.est_m ? ` · ≈${dist(x.w.est_m)} ${state.unit}` : ""}</button>`);
    }
    const q = toName(), n = q.length, walks = q.filter((x) => x.r.walk).length;
    const what = !walks ? (n === 1 ? "run" : "runs") : walks === n ? (n === 1 ? "walk" : "walks") : "runs and walks";
    if (n) chips.push(`<button type="button" class="chip-b warn" data-go="name"><b>${n}</b> ${what} to name</button>`);
    for (const how of ["walk", "run"]) {                  // badges for somewhere new
      const m = newBadges(how).length;
      if (m) chips.push(`<button type="button" class="chip-b warn" data-go="badge" data-how="${how}"><b>${m}</b> new ${m === 1 ? BADGE_HOW[how].one : BADGE_HOW[how].some}</button>`);
    }
    const p = state.plan;
    if (p?.end) {
      const togo = Math.round((new Date(p.end + "T00:00") - new Date(today + "T00:00")) / 864e5);
      if (togo >= 0) chips.push(`<button type="button" class="chip-b" data-go="plan"><b>${togo}</b> days to race day</button>`);
    }
    // a year in review that's ready: for its first 4 weeks
    const ry = (state.review?.years || []).filter((y) => y.ready).at(-1);
    if (ry && (new Date(today + "T00:00") - new Date(ry.ready_on + "T00:00")) / 864e5 < 28)
      chips.push(`<button type="button" class="chip-b warn" data-go="review" data-n="${ry.n}">Your <b>${ry.name.toLowerCase()}</b> in review</button>`);
    document.querySelectorAll(".glance:not(#s-glance):not(#w-glance)").forEach((host) => { host.innerHTML = chips.join(""); host.hidden = !chips.length; });
  }
  document.querySelectorAll(".glance:not(#s-glance):not(#w-glance)").forEach((host) => host.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]"); if (!b) return;
    if (b.dataset.go === "review") { location.hash = `#/review/${b.dataset.n}`; return; }
    if (b.dataset.go === "badge") {                      // a few one at a time; lots (the first time) on their page, to unpack together
      const q = newBadges(b.dataset.how);
      if (q.length > 5) location.hash = `#/badges/${b.dataset.how}`; else if (q.length) openBadge(q[0], q.slice(1));
      return;
    }
    if (b.dataset.go === "name") {                       // the runs waiting for a title, oldest first, in the naming pop-up
      const q = toName(); if (q.length) openNewRun(q[0].n, q.length);
      return;
    }
    if (location.hash !== "#/schedule") location.hash = "#/schedule";   // from Runs: over to Plan first
    requestAnimationFrame(() => {
      if (b.dataset.go === "day") document.querySelector(`#plan-week [data-day="${b.dataset.i}"]`)?.click();
      else $("#plan").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }));

  // the last 12 weeks as a line with a dot a week, the picked week's totals above it: distance on Runs, gym time on
  // Strength
  const timeStat = (s) => (s ? mins(s).replace(" min", "<small>m</small>").replace(" h ", "<small>h</small> ") : "0<small>m</small>");
  function renderW12(all) {
    weekCard($("#w12"), all, { key: "w12Sel", label: "Distance each week, last 12 weeks",
      add: (w, r) => { w.m += r.distance_m; w.s += r.duration_s || 0; w.e += r.elevation_m || 0; },
      v: (w) => w.m / perUnit(), tick: (v) => `${+v.toFixed(0)} ${state.unit}`,
      avg: (ws) => `avg ${(ws.reduce((t, x) => t + x.m, 0) / 12 / perUnit()).toFixed(1)} ${state.unit}/week`,
      stats: (w) => `<div><span>Distance</span><b>${dist(w.m)} <small>${state.unit}</small></b></div>
        <div><span>Time</span><b>${timeStat(w.s)}</b></div>
        <div><span>Elevation</span><b>${elev(w.e).replace(/ (m|ft)$/, " <small>$1</small>")}</b></div>` });
  }
  // calories burned on runs alone (Garmin's figure for each run), a week at a time
  const kcal = (n) => Math.round(n).toLocaleString();
  function renderCal12(all) {
    weekCard($("#cal12"), all, { key: "cal12Sel", label: "Calories burned running each week, last 12 weeks",
      add: (w, r) => { w.c = (w.c || 0) + (r.calories || 0); w.s += r.duration_s || 0; },
      v: (w) => w.c || 0, tick: (v) => v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${v}`,
      avg: (ws) => `avg ${kcal(ws.reduce((t, x) => t + (x.c || 0), 0) / 12)} kcal/week`,
      stats: (w) => `<div><span>Calories</span><b>${kcal(w.c || 0)} <small>kcal</small></b></div>
        <div><span>Runs</span><b>${w.n}</b></div>
        <div><span>Per hour</span><b>${w.s ? kcal((w.c || 0) / (w.s / 3600)) : "–"}${w.s ? " <small>kcal</small>" : ""}</b></div>` });
  }
  function weekCard(host, all, o) {
    if (!host || host.offsetParent === null) return;
    const now = new Date(), mon = mondayOf(now);      // o.months: a point a month (Walks) rather than a week
    const weeks = [...Array(12)].map((_, i) => { const s = o.months ? new Date(now.getFullYear(), now.getMonth() - 11 + i, 1) : new Date(mon);
      if (!o.months) s.setDate(s.getDate() - 7 * (11 - i)); return { start: s, m: 0, s: 0, e: 0, n: 0 }; });
    for (const r of all) {
      const i = o.months ? (r.date.getFullYear() - weeks[0].start.getFullYear()) * 12 + r.date.getMonth() - weeks[0].start.getMonth()
        : Math.round((mondayOf(r.date) - weeks[0].start) / (7 * 864e5));
      if (i >= 0 && i < 12) { o.add(weeks[i], r); weeks[i].n++; }
    }
    const sel = state[o.key] ?? 11, w = weeks[sel];
    host.innerHTML = `<div class="w12-h"><span>${o.months ? (sel === 11 ? "This month" : dfmt(w.start, { month: "long", year: "numeric" })) : sel === 11 ? "This week" : `Week of ${dfmt(w.start)}`}</span><span class="hint">${o.avg(weeks)}</span></div>
      <div class="w12-stats">${o.stats(w)}</div>`;
    const W = Math.max(280, host.clientWidth - 32), H = 104, P = { l: 6, r: 46, t: 10, b: 20 };   // fits a card as tall as Plan's
    const max = niceMax(Math.max(...weeks.map(o.v), 1));
    const X = (i) => P.l + 8 + (i * (W - P.l - P.r - 16)) / 11, Y = (v) => P.t + (H - P.t - P.b) * (1 - v / max);
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "w12-chart", role: "img", "aria-label": o.label }, host);
    for (const v of [0, max / 2, max]) {
      el("line", { x1: P.l, x2: W - P.r + 4, y1: Y(v), y2: Y(v), class: "gridline" }, svg);
      el("text", { x: W - P.r + 8, y: Y(v) + 4 }, svg).textContent = v ? o.tick(v) : "";
    }
    const pts = weeks.map((x, i) => [X(i), Y(o.v(x))]);
    el("path", { class: "w12-area", d: `M${pts[0][0]},${Y(0)}L${pts.map((p) => p.join(",")).join("L")}L${pts[11][0]},${Y(0)}Z` }, svg);
    el("line", { class: "w12-guide", x1: pts[sel][0], x2: pts[sel][0], y1: P.t - 6, y2: Y(0) }, svg);
    el("polyline", { class: "w12-line", points: pts.map((p) => p.join(",")).join(" ") }, svg);
    weeks.forEach((x, i) => {
      el("circle", { class: `w12-dot${i === sel ? " on" : ""}`, cx: pts[i][0], cy: pts[i][1], r: i === sel ? 5.5 : 3.5 }, svg);
      const newMonth = (j) => j > 0 && weeks[j].start.getMonth() !== weeks[j - 1].start.getMonth();
      if (o.months ? i % 2 === 1 : newMonth(i) || (i === 0 && !newMonth(1) && !newMonth(2)))   // the first week's month only if it has room
        el("text", { x: pts[i][0], y: H - 5, "text-anchor": "middle" }, svg).textContent = dfmt(x.start, { month: "short" });
      const hit = el("rect", { class: "hit", x: pts[i][0] - (W / 24), y: 0, width: W / 12, height: H }, svg);
      const pick = () => { if (state[o.key] !== i) { state[o.key] = i; weekCard(host, all, o); } };
      hit.addEventListener("click", pick); hit.addEventListener("mouseenter", pick);
    });
  }

  // ---------- Plan's swipeable cards: streak, training load now and over the next 7 days, VO2max, marathon ----------
  // Garmin's VO2max ratings (its published chart, from the Cooper Institute): the lower edge of fair, good, excellent
  // and superior for each age group, by sex
  const VO2_NORMS = {
    MALE: [[29, 41.7, 45.4, 51.1, 55.4], [39, 40.5, 44.0, 48.3, 54.0], [49, 38.5, 42.4, 46.4, 52.5], [59, 35.6, 39.2, 43.4, 48.9], [69, 32.3, 35.5, 39.5, 45.7], [200, 29.4, 32.3, 36.7, 42.1]],
    FEMALE: [[29, 36.1, 39.5, 43.9, 49.6], [39, 34.4, 37.8, 42.4, 47.4], [49, 33.0, 36.3, 39.7, 45.3], [59, 30.1, 33.0, 36.7, 41.1], [69, 27.5, 30.0, 33.0, 37.8], [200, 25.9, 28.1, 30.9, 36.7]],
  };
  const VO2_BANDS = [["Poor", "#e5484d"], ["Fair", "#f18f2c"], ["Good", "#3fb950"], ["Excellent", "#338ced"], ["Superior", "#a678ef"]];
  const vo2Sex = () => state.pred?.fitness?.sex || localStorage.getItem("vo2sex");
  // a half-circle gauge in five equal bands, like Garmin's, with a marker at v (placed within its band)
  function vo2Gauge(v, edges) {
    const W = 200, R = 80, cx = 100, cy = 92, sw = 13;
    const at = (f) => { const a = Math.PI * (1 - f); return [cx + R * Math.cos(a), cy - R * Math.sin(a)]; };
    const arc = (f0, f1) => { const [x0, y0] = at(f0), [x1, y1] = at(f1); return `M${x0.toFixed(1)},${y0.toFixed(1)}A${R},${R} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)}`; };
    const gap = 0.012;
    let segs;
    if (edges) {
      segs = VO2_BANDS.map(([, c], i) => `<path d="${arc(i / 5 + (i ? gap : 0), (i + 1) / 5 - (i < 4 ? gap : 0))}" stroke="${c}" />`).join("");
    } else segs = `<path d="${arc(0, 1)}" stroke="var(--grid)" />`;
    let f = 0.5;
    if (edges) {
      const lo = edges[0] - (edges[1] - edges[0]) * 1.5, hi = edges[3] + (edges[3] - edges[2]) * 1.5, e = [lo, ...edges, hi];
      const k = e.findIndex((x, j) => j > 0 && v < x), i = k < 0 ? 4 : k - 1;   // which band v is in
      f = Math.min(0.995, Math.max(0.005, (i + Math.min(1, Math.max(0, (v - e[i]) / (e[i + 1] - e[i])))) / 5));
    }
    const [mx, my] = at(f);
    return `<svg viewBox="0 0 ${W} 100" class="gauge" aria-hidden="true"><g fill="none" stroke-width="${sw}">${segs}</g>
      ${edges ? `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" class="gauge-mk" />` : ""}</svg>`;
  }
  function vo2Band(v, edges) { const i = edges.findIndex((x) => v < x); return VO2_BANDS[i < 0 ? 4 : i]; }

  // the prediction shown for a distance ("5k", "10k", "half", "marathon"): Garmin's when it has one, else VDOT's
  // (predictions.py), with what it was about 3 months ago
  function mainPred(P, key) {
    const g = P?.garmin?.[key], v = P?.predictions?.[key]?.vdot;
    if (!g && !v) return null;
    const back = Date.now() - 90 * 864e5;
    return g ? { t: g, garmin: true, ago: (P.garmin_history || []).filter((h) => h[key] && h.date && new Date(h.date + "T12:00") <= back).at(-1)?.[key] || null }
      : { t: v, garmin: false, ago: P.history?.length > 3 ? P.history[P.history.length - 4]?.[key] || null : null };
  }
  function weekStreak(all, gym = false) {   // weeks in a row with a run or a gym session (or just the gym); this week counts once it has one
    const weeks = new Set([...(gym ? [] : all.map((r) => r.date)), ...allSessions().map((x) => x.date)].map((d) => dayKey(mondayOf(d))));
    const w = mondayOf(new Date());
    if (!weeks.has(dayKey(w))) w.setDate(w.getDate() - 7);
    let n = 0;
    while (weeks.has(dayKey(w))) { n++; w.setDate(w.getDate() - 7); }
    return n;
  }
  // weeks in a row with a run or a gym session, with this week's days (and what's planned on those still to come);
  // on Strength, gym sessions alone
  function streakCard(all, inner = false, gym = false) {
    const today = dayKey(new Date()), mon = mondayOf(new Date());
    const ranOn = new Set(all.map((r) => dayKey(r.date))), gymOn = new Set(allSessions().map((x) => dayKey(x.date)));
    const wk = [...Array(7)].map((_, i) => { const d = new Date(mon); d.setDate(d.getDate() + i); return d; });
    const n = weekStreak(all, gym), acts = wk.filter((d) => (!gym && ranOn.has(dayKey(d))) || gymOn.has(dayKey(d))).length;
    // what's planned each day this week that you haven't done yet: its estimated distance goes in that day's circle
    const plannedOn = new Map(gym ? [] : (state.schedDays || []).slice(0, 7)
      .filter((x) => x.w && !x.w.rest && x.w.est_m && !isSkipped(x.w) && x.k >= today).map((x) => [x.k, x.w.est_m]));
    const short = (m) => dist(m, m / perUnit() < 10 ? 1 : 0);
    const html = `<div class="g-h">Streak</div>
      <div class="g-big g-streak"><svg class="flame${n && acts ? " lit" : ""}" viewBox="0 0 24 24" aria-label="${n && acts ? "Streak going this week" : "No activity yet this week"}"><path d="M12 2.5c.6 3.2 2.4 4.9 4 6.7 1.7 1.9 3 3.9 3 6.6a7 7 0 0 1-14 0c0-2.6 1.3-4.6 2.8-6.1.2 1.6.9 2.8 2 3.4-.4-3.9.6-7.4 2.2-10.6Z"/><path class="core" d="M12 21a3 3 0 0 1-3-3c0-1.7 1.2-2.8 2.2-3.9.2 1 .7 1.6 1.4 1.9.2-.9.6-1.7 1.3-2.4.7 1.2 1.1 2.6 1.1 4.4a3 3 0 0 1-3 3Z"/></svg>${n} <small>week${n === 1 ? "" : "s"}</small></div>
      <div class="g-sub">${gym ? (acts ? `In the gym ${acts} day${acts === 1 ? "" : "s"} this week` : "Nothing yet this week: a gym session keeps it going")
        : acts ? `${acts} active day${acts === 1 ? "" : "s"} this week` : "Nothing yet this week: a run or gym session keeps it going"}</div>
      <div class="g-days">${wk.map((d) => { const k = dayKey(d), plan = !ranOn.has(k) && plannedOn.get(k);
        // on Strength a gym day gets the tick (and runs don't count)
        const run = gym ? gymOn.has(k) : ranOn.has(k), gymDay = !gym && gymOn.has(k);
        return `<span class="${run ? "run" : gymDay ? "gym" : plan ? "plan" : ""}${k === today ? " today" : ""}${k > today ? " future" : ""}"
          ${plan ? `title="≈${dist(plan)} ${state.unit} planned"` : ""}><i>${run ? "✓" : gymDay ? "•" : plan ? short(plan) : ""}</i>${dfmt(d, { weekday: "narrow" })}</span>`; }).join("")}</div>`;
    return inner ? html : `<div class="gcard">${html}</div>`;
  }
  function renderGlide(all) {
    const host = $("#glide"); if (!host || host.offsetParent === null) return;
    const today = dayKey(new Date()), mon = mondayOf(new Date());
    const cards = [streakCard(all), goalCard()];
    // training load: now, and over the next 7 days as planned
    const L = state.weekLoads || {};
    if (L.now) cards.push(`<div class="gcard"><div class="g-h">Training load now</div>
      <div class="g-big">${L.now.v.toFixed(2)} <small class="z-${acwrZone(L.now.v)[0]}">${acwrZone(L.now.v)[1]}</small></div>
      ${loadMeter(L.now.v)}
      <div class="g-sub">Last 7 days: ${dist(L.now.a)} ${state.unit}, against ${dist(L.now.c)} ${state.unit} in your average week of the last 4.${L.week ? ` ≈${L.week.v.toFixed(2)} by Sunday if you do this week's plan.` : ""}</div></div>`);
    if (L.next) cards.push(`<div class="gcard"><div class="g-h">Next 7 days</div>
      <div class="g-big">≈${L.next.v.toFixed(2)} <small class="z-${acwrZone(L.next.v)[0]}">${acwrZone(L.next.v)[1]}</small></div>
      ${loadMeter(L.next.v, L.now?.v)}
      <div class="g-sub">By ${L.next.end}: ≈${dist(L.next.a)} ${state.unit} (today and your planned workouts), against ≈${dist(L.next.c)} ${state.unit} a week.</div></div>`);
    // VO2max, on Garmin's scale for your age
    const F = state.pred?.fitness || {}, vo2 = series(F.vo2max).at(-1), age = F.fitness_age?.chronologicalAge, sex = vo2Sex();
    if (vo2) {
      const row = sex && age ? VO2_NORMS[sex]?.find((r) => age <= r[0]) : null, edges = row ? row.slice(1) : null;
      const band = edges ? vo2Band(vo2.v, edges) : null;
      cards.push(`<a class="gcard" href="#/overview"><div class="g-h">VO₂max</div>
        <div class="g-gauge">${vo2Gauge(vo2.v, edges)}<div class="g-gv"><b>${vo2.v.toFixed(1)}</b>${band ? `<span style="color:${band[1]}">${band[0]}</span>` : ""}</div></div>
        <div class="g-sub">${edges ? `For ${sex === "MALE" ? "men" : "women"} aged ${age}, on Garmin's scale · ${dfmt(new Date(vo2.t))}` : "Choose men's or women's ratings in More to see where this sits"}</div></a>`);
    }
    // marathon prediction
    const P = state.pred, mm = mainPred(P, "marathon");
    if (mm) {
      const { t, ago, garmin } = mm, d = ago ? t - ago : null, race = state.plan?.end;
      cards.push(`<a class="gcard" href="#/predictions"><div class="g-h">Marathon prediction · ${garmin ? "Garmin" : "VDOT"}</div>
        <div class="g-big">${fmtDur(Math.round(t))}</div>
        <div class="g-sub">${fmtPace(t / (42195 / perUnit()))} /${state.unit}${garmin && P.predictions?.marathon ? ` · VDOT says ${fmtDur(Math.round(P.predictions.marathon.vdot))}` : ""}</div>
        <div class="g-sub">${d == null || Math.abs(d) < 60 ? "About the same as 3 months ago" : `<span class="${d < 0 ? "up" : "down"}">${fmtDur(Math.round(Math.abs(d)))} ${d < 0 ? "faster" : "slower"}</span> than 3 months ago`}${race ? ` · race day ${dfmt(new Date(race + "T00:00"), { day: "numeric", month: "short" })}` : ""}</div></a>`);
    }
    // marathon pace check: your goal time against the prediction
    const pc = paceCheck(), race = raceName();
    if (pc) cards.push(`<div class="gcard g-pc" role="button" tabindex="0" data-pace="1"><div class="g-h">Marathon pace check</div>
      ${pc.status ? `<div class="g-big pc-${pc.status[0]}">${pc.status[1]}</div>` : `<div class="g-big">${fmtDur(pc.G)}</div>`}
      <div class="g-sub">Goal ${fmtDur(pc.G)} · ${fmtPace(pc.gp)} /${state.unit}</div>
      ${pc.t ? `<div class="g-sub">Predicted ${fmtDur(Math.round(pc.t))}${pc.garmin ? " (Garmin)" : ""} · ${gapText(pc)}</div>` : ""}</div>`);
    const x = host.scrollLeft;
    host.innerHTML = cards.join("");
    host.scrollLeft = x;
    glideDots(host, $("#glide-dots"));
  }

  // ---------- goals (goals.py): one after another, e.g. run 16 km, then finish a marathon, then a marathon under 4:30 ----------
  const GOAL_DISTANCES = [[5000, "5 km"], [10000, "10 km"], [16000, "16 km"], [21097.5, "Half marathon"], [42195, "Marathon"]];
  const EFFORT_AT = { 1609.344: "1mi", 5000: "5k", 10000: "10k", 21097.5: "half", 42195: "marathon" };
  function loadGoals() {
    let fresh = false;
    if (!state.goals) savedCopy("/api/goals").then((b) => { if (b && !fresh) { state.goals = b.goals; render(); } });
    return fetch("/api/goals").then((r) => (r.ok ? r.json() : null)).then((b) => { if (b) { fresh = true; state.goals = b.goals; render(); } }).catch(() => {});
  }
  const goalPost = async (op, body) => {
    if (isOff()) throw new Error("Goals can be changed when you're back online");
    const res = await fetch(`/api/goals/${op}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json(); if (!res.ok) throw new Error(out.error || res.statusText);
    state.goals = out.goals; render(); loadGoals();      // fetched again so the copy saved on this device is up to date
    return out.goals;
  };
  const currentGoal = () => (state.goals || []).find((g) => !g.hit) || null;
  const goalSince = (g) => new Date(g.since);
  // your time for a goal's distance on a run: its best effort at that distance, or the whole run when it's about that long
  const timeAt = (r, d) => { const ts = [], k = EFFORT_AT[d];
    if (noPace(r)) return null;                                   // hand-entered, or left out of pace stats (bad GPS)
    if (k && r.efforts?.[k]) ts.push(r.efforts[k]);
    if (Math.abs(r.distance_m / d - 1.01) <= 0.04 && r.duration_s) ts.push(r.duration_s);   // a race: its finish time
    return ts.length ? Math.min(...ts) : null; };
  // where you are with a goal: the longest run since you set it, or your best time at the distance and the prediction
  function goalProgress(g) {
    const since = goalSince(g), runs = allRuns().filter((r) => r.date > since && !r.manual);
    const longest = runs.reduce((m, r) => (!m || r.distance_m > m.distance_m ? r : m), null);
    let best = null;
    if (g.time_s) for (const r of runs) { const t = timeAt(r, g.distance_m); if (t && (!best || t < best.t)) best = { t, r }; }
    const k = EFFORT_AT[g.distance_m], P = state.pred;
    const pred = !g.time_s ? null : k ? mainPred(P, k)?.t ?? null : null;
    return { longest, best, pred, days: Math.round((Date.now() - since) / 864e5) };
  }
  // a trophy that fills with gold from the bottom as you get closer; full, with sparkles, once it's hit
  let trophyN = 0;
  function trophySvg(p, hit = false) {
    const id = `tr${++trophyN}`, top = 6, rim = 42, y = rim - Math.max(0, Math.min(1, p)) * (rim - top);   // the cup fills; the stand is always gold
    const shape = `<path d="M14 6H50V22C50 34 42 42 32 42S14 34 14 22Z"/><rect x="28" y="41" width="8" height="12"/><rect x="18" y="52" width="28" height="8" rx="2"/><rect x="14" y="59" width="36" height="9" rx="2.5"/>`;
    return `<svg class="trophy${hit ? " hit" : ""}" viewBox="0 0 64 72" aria-hidden="true">
      <defs><linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe27a"/><stop offset=".55" stop-color="#f7b500"/><stop offset="1" stop-color="#d98a00"/></linearGradient>
        <clipPath id="${id}c"><rect x="0" y="${y.toFixed(1)}" width="64" height="72"/><rect x="0" y="${rim}" width="64" height="30"/></clipPath></defs>
      <path class="tr-handle" d="M15 11H7V16C7 23 11 28 17 29M49 11H57V16C57 23 53 28 47 29"/>
      <g class="tr-empty">${shape}</g>
      <g clip-path="url(#${id}c)" fill="url(#${id}g)">${shape}</g>
      <path class="tr-shine" d="M20 11V21C20 27 23 32 27 35"/>
      ${hit ? `<g class="tr-spark"><path d="M5 3l1.5 3.5L10 8l-3.5 1.5L5 13l-1.5-3.5L0 8l3.5-1.5Z"/><path d="M57 30l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1Z"/><path d="M58 0l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1Z"/></g>` : ""}
    </svg>`;
  }
  // how close you are, 0–1: for a distance, your longest run since you set it; for a time, the prediction (or your
  // best time) against the target, empty at 10% slower and full when it's inside it
  const goalCloseness = (g, p) => {
    if (!g.time_s) return Math.min(1, (p.longest?.distance_m || 0) / g.distance_m);
    const t = p.pred || p.best?.t; if (!t) return 0;
    return Math.max(0, Math.min(1, 1 - (t - g.time_s) / (0.1 * g.time_s)));
  };
  const closeWord = (c) => (c >= 1 ? "Within reach" : c >= 0.95 ? "Nearly there" : c >= 0.75 ? "Getting close" : c >= 0.4 ? "On the way" : "Early days");
  function goalCard() {
    if (!state.goals) return "";                    // not here yet: no card, rather than one saying there's no goal
    const g = currentGoal(), last = (state.goals || []).filter((x) => x.hit).at(-1);
    const recent = last && (Date.now() - parseDate(last.hit.start)) / 864e5 < 14 ? last : null;
    const hitLine = recent ? `<div class="g-sub"><span class="up">Hit ${dfmt(parseDate(recent.hit.start), { day: "numeric", month: "short" })}:</span> ${escapeHtml(recent.label)}</div>` : "";
    const card = (svg, inner) => `<div class="gcard g-goal" role="button" tabindex="0" data-goals="1"><div class="g-goal-row">${svg}<div class="g-goal-txt">${inner}</div></div></div>`;
    if (!g) return card(trophySvg(recent ? 1 : 0, !!recent), `<div class="g-h">Goal</div>
      <div class="g-goal-t">${recent ? "Goal hit!" : "Set a goal"}</div>${hitLine}
      <div class="g-sub">${recent ? "What's next? Tap to set your next goal." : "Pick something to aim for, like 10 km, a half or a marathon under a time."}</div>`);
    const p = goalProgress(g), u = state.unit, c = goalCloseness(g, p);
    let body;
    if (!g.time_s) {
      body = `<div class="g-sub">Longest since you set it: <b>${dist(p.longest?.distance_m || 0)}</b> of ${+dist(g.distance_m)} ${u}</div>`;
    } else {
      body = `<div class="g-sub">Target ${goalTimeText(g.time_s, g.distance_m)} · ${fmtPace(g.time_s / (g.distance_m / perUnit()))} /${u}</div>
        ${p.pred ? `<div class="g-sub">Predicted ${fmtDur(Math.round(p.pred))} · <span class="${p.pred <= g.time_s ? "up" : "down"}">${fmtDur(Math.round(Math.abs(p.pred - g.time_s)))} ${p.pred <= g.time_s ? "inside it" : "to find"}</span></div>`
          : p.best ? `<div class="g-sub">Best since you set it: ${fmtDur(Math.round(p.best.t))}</div>` : ""}`;
    }
    return card(trophySvg(c), `<div class="g-h">Goal · set ${p.days === 0 ? "today" : plural(p.days, "day") + " ago"}</div>
      <div class="g-goal-t">${escapeHtml(g.label)}</div>
      <div class="g-close"><b>${Math.floor(c * 100)}%</b> ${closeWord(c)}</div>${body}${hitLine}`);
  }
  function openGoals() {
    const p = openPanel("ggoals"), sheet = p.firstElementChild;
    let editing = null, msg = "";
    const draw = () => {
      const gs = state.goals || [], cur = currentGoal(), u = state.unit;
      const lastHit = gs.filter((g) => g.hit).at(-1);
      const item = (g) => `<button type="button" class="gl-item${g === cur ? " cur" : ""}${g.hit ? " hit" : ""}" data-edit="${g.id}">
          <span class="gl-dot" aria-hidden="true">${g.hit ? "✓" : g === cur ? "●" : "○"}</span>
          <span><b>${escapeHtml(g.label)}</b><small>${g.hit ? `Hit ${dfmt(parseDate(g.hit.start), { day: "numeric", month: "short", year: "numeric" })} · ${escapeHtml(g.hit.title || "Run")} · ${dist(g.hit.distance_m, 1)} ${u}${g.hit.time_s ? ` in ${fmtDur(g.hit.time_s)}` : g.hit.duration_s ? ` in ${fmtDur(g.hit.duration_s)}` : ""}`
            : `${g === cur ? "Current goal · " : "Next · "}set ${dfmt(goalSince(g), { day: "numeric", month: "short", year: "numeric" })}`}</small></span></button>`;
      const e = editing && editing !== "new" ? gs.find((g) => g.id === editing) : null;
      const d0 = e ? e.distance_m : 10000, known = GOAL_DISTANCES.some(([d]) => d === d0);
      const form = !editing ? "" : `<form class="gl-form"${e ? ` data-since="${escapeHtml(e.since)}"` : ""}>
          <h4 class="r-h4">${e ? "Change this goal" : "New goal"}</h4>
          <label>Distance</label>
          <div class="seg gl-dist" role="group">${GOAL_DISTANCES.map(([d, n]) => `<button type="button" data-d="${d}" class="${d === d0 ? "on" : ""}">${n}</button>`).join("")}<button type="button" data-d="other" class="${known ? "" : "on"}">Other</button></div>
          <div class="gl-other"${known ? " hidden" : ""}><input id="gl-km" inputmode="decimal" placeholder="km" value="${known ? "" : +(d0 / 1000).toFixed(2)}"> km</div>
          <label for="gl-time">In under <small>(optional: leave empty to just finish it)</small></label>
          <input id="gl-time" inputmode="numeric" autocomplete="off" placeholder="${goalTimeHint(d0)}" value="${goalTimeText(e?.time_s, d0)}">
          <label for="gl-since">Counting runs from</label>
          <div class="gl-since"><input id="gl-since" type="date" value="${e ? e.since.slice(0, 10) : dayKey(new Date())}">
            ${!e && lastHit ? `<button type="button" class="linkish" data-a="after">When I hit my last goal</button>` : ""}</div>
          <div class="gl-btns"><button type="submit" class="primary">${e ? "Save" : "Add goal"}</button><button type="button" class="linkish" data-a="cancel">Cancel</button>
            ${e ? `<button type="button" class="linkish danger" data-a="remove">Remove goal</button>` : ""}</div>
        </form>`;
      sheet.innerHTML = `<header class="gp-top"><button type="button" data-a="close">Close</button><h3>Goals</h3><button type="button" data-a="new">Add</button></header>
        <div class="gl-body">${msg ? `<p class="hint gl-msg">${escapeHtml(msg)}</p>` : ""}
          ${editing === "new" ? form : ""}
          ${gs.length ? `<div class="gl-list">${gs.map((g) => item(g) + (editing === g.id ? form : "")).join("")}</div>`
            : editing ? "" : `<p class="hint">No goals yet. Add one, like running 16 km, finishing a marathon, or a marathon under 4:30. When a run hits it, it's ticked off and the next one becomes your goal.</p>`}
          <p class="hint">A goal is hit by the first run after the date it counts from that goes the distance (and, with a time, does it in under that time: the whole run, or your best stretch of that distance in a longer one).</p></div>`;
      sheet._after = lastHit ? lastHit.hit.start.replace(" ", "T") : null;
    };
    const formValues = () => {
      const f = sheet.querySelector(".gl-form"), on = f.querySelector(".gl-dist .on").dataset.d;
      const d = on === "other" ? parseFloat($("#gl-km").value) * 1000 : +on;
      if (!d || !(d >= 400)) throw new Error("Choose a distance");
      const tv = $("#gl-time").value.trim(), t = tv ? parseGoal(tv, d) : null;
      if (tv && !t) throw new Error(d >= LONG_GOAL ? "Type a time like 4:30 (hours and minutes)" : "Type a time like 25:00 (minutes and seconds)");
      const since = f.dataset.since || $("#gl-since").value;
      return { distance_m: d, time_s: t, since };
    };
    p.addEventListener("click", async (ev) => {
      const a = ev.target.closest("[data-a]")?.dataset.a, dd = ev.target.closest("[data-d]"), ed = ev.target.closest("[data-edit]");
      if (a === "close" || ev.target === p) return closePanel(p);
      if (dd) { sheet.querySelectorAll(".gl-dist button").forEach((b) => b.classList.toggle("on", b === dd)); sheet.querySelector(".gl-other").hidden = dd.dataset.d !== "other";
        $("#gl-time").placeholder = goalTimeHint(dd.dataset.d === "other" ? parseFloat($("#gl-km").value) * 1000 || 0 : +dd.dataset.d); return; }
      if (a === "new") { editing = "new"; msg = ""; return draw(); }
      if (a === "cancel") { editing = null; return draw(); }
      if (a === "after") { const f = sheet.querySelector(".gl-form"); f.dataset.since = sheet._after; $("#gl-since").value = sheet._after.slice(0, 10); return; }
      if (a === "remove") { try { await goalPost("remove", { id: editing }); editing = null; msg = ""; } catch (err) { msg = err.message; } return draw(); }
      if (ed) { editing = editing === ed.dataset.edit ? null : ed.dataset.edit; msg = ""; draw(); }
    });
    p.addEventListener("input", (ev) => {
      if (ev.target.id === "gl-since") delete sheet.querySelector(".gl-form").dataset.since;
      if (ev.target.id === "gl-time") ev.target.value = timeDigits(ev.target.value);
      if (ev.target.id === "gl-km") $("#gl-time").placeholder = goalTimeHint(parseFloat(ev.target.value) * 1000 || 0);
    });
    p.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const v = formValues();
        await goalPost(editing === "new" ? "add" : "update", editing === "new" ? v : { id: editing, ...v });
        editing = null; msg = "";
      } catch (err) { msg = err.message; }
      draw();
    });
    draw();
  }
  const goalsOpen = (e) => {
    if (!e.target.closest("[data-goals]")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); openGoals();
  };
  $("#glide").addEventListener("click", goalsOpen); $("#glide").addEventListener("keydown", goalsOpen);
  $("#you-goals").addEventListener("click", (e) => { e.preventDefault(); openGoals(); });

  // ---------- marathon pace check: your goal time against the prediction and how recent training compares ----------
  const raceName = () => (state.plan?.name || "").replace(/\s*(training\s*)?plan$/i, "").trim();
  const SESSION_RE = /tempo|interval|threshold|vo2|fartlek|marathon pace|\bmp\b|progression|race|parkrun/i;
  const paceGoal = () => { const g = (state.goals || []).find((x) => !x.hit && x.time_s && Math.abs(x.distance_m - 42195) < 1);
    return g && { ...g, marathon_s: g.time_s }; };
  function paceCheck() {
    const g = paceGoal(); if (!g) return null;
    const G = g.marathon_s, gp = G / (42195 / perUnit()), mm = mainPred(state.pred, "marathon"), race = state.plan?.end;
    const today = new Date(dayKey(new Date()) + "T00:00"), raceDay = race ? new Date(race + "T00:00") : null;
    const weeks = raceDay && raceDay > today ? Math.round((raceDay - today) / 6048e5) : 0;
    const t = mm?.t || null, gap = t ? t - G : null;
    // fitness usually keeps improving through a build: a gap of up to 0.3% of the goal a week left (at most 4%) is within reach
    const reach = G * Math.min(0.04, 0.003 * weeks);
    const status = gap == null ? null : gap <= 0 ? ["up", "Ahead of goal"] : gap <= reach ? ["ok", "On track"] : ["down", "Behind goal"];
    const since = new Date(today); since.setDate(since.getDate() - 42);
    const recent = allRuns().filter((r) => r.date >= since && !noPace(r)), name = (r) => r.title || r.name || "";
    const long = recent.filter((r) => r.tags?.includes("long_run") || /long/i.test(name(r)) || r.distance_m >= 16000).slice(-4).reverse();
    // a session's own best: its fastest 5 km, or mile when it's shorter
    const fast = (r) => (r.efforts?.["5k"] ? [r.efforts["5k"] / (5000 / perUnit()), "5 km"] : r.efforts?.["1mi"] ? [r.efforts["1mi"] / (MI / perUnit()), "mile"] : null);
    const sessions = recent.filter((r) => (r.tags?.some((x) => x === "workout" || x === "race") || r.all_out || SESSION_RE.test(name(r))) && fast(r))
      .slice(-4).reverse().map((r) => ({ r, pace: fast(r)[0], over: fast(r)[1] }));
    const best = {};
    for (const k of ["5k", "10k", "half"]) for (const r of recent) {
      const s = r.efforts?.[k]; if (s && (!best[k] || s < best[k].s)) best[k] = { s, r };
    }
    const longest = recent.reduce((m, r) => (!m || r.distance_m > m.distance_m ? r : m), null);
    return { G, gp, t, gap, weeks, status, garmin: mm?.garmin, long, sessions, best, longest, goal: g, raceDay };
  }
  const gapText = (pc) => (pc.gap <= 0 ? `${fmtDur(Math.round(-pc.gap))} faster than your goal`
    : `${fmtDur(Math.round(pc.gap))} to find${pc.weeks ? ` in ${plural(pc.weeks, "week")}` : ""}`);
  const paceOf = (mps) => perUnit() / mps;                         // m/s to seconds a km (or mile)
  const vsGoal = (pace, gp) => { const d = Math.round(pace - gp);
    return Math.abs(d) < 3 ? "at goal pace" : `${Math.abs(d)} s/${state.unit} ${d < 0 ? "faster" : "slower"}`; };
  // goal times are typed as digits on a phone's number pad: the colons go in as you type (430 → 4:30, 42959 → 4:29:59).
  // Two parts are hours and minutes for a half marathon or longer (4:30), minutes and seconds for shorter (25:00).
  const LONG_GOAL = 21000;
  const timeDigits = (v) => { const d = String(v).replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 6);
    return d.length <= 2 ? d : d.length <= 4 ? `${d.slice(0, -2)}:${d.slice(-2)}` : `${d.slice(0, -4)}:${d.slice(-4, -2)}:${d.slice(-2)}`; };
  const goalTimeText = (s, d) => (!s ? "" : d >= LONG_GOAL && s % 60 === 0 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : fmtDur(s));
  const goalTimeHint = (d) => (d >= LONG_GOAL ? "h:mm" : "mm:ss");
  const parseGoal = (v, d = 42195) => {
    const p = String(v).trim().split(":").map((x) => x.trim());
    if (!p.every((x) => /^\d+$/.test(x)) || p.length > 3) return null;
    const n = p.map(Number);
    if (n.slice(1).some((x) => x >= 60)) return null;
    const s = n.length === 3 ? n[0] * 3600 + n[1] * 60 + n[2] : n.length === 2 ? (d >= LONG_GOAL ? n[0] * 3600 + n[1] * 60 : n[0] * 60 + n[1])
      : d >= LONG_GOAL ? n[0] * 3600 : n[0] * 60;
    return s || null;
  };
  function openPaceCheck() {
    const p = openPanel("gpace"), sheet = p.firstElementChild;
    const draw = (msg = "") => {
      const pc = paceCheck(), race = raceName(), u = state.unit;
      const row = (a, b, c = "") => `<div class="pc-row"><div>${a}</div><div class="n">${b}${c ? `<small>${c}</small>` : ""}</div></div>`;
      const runLine = (r) => `${dfmt(r.date, { weekday: "short", day: "numeric", month: "short" })} · ${escapeHtml(r.title || r.name || "Run")}`;
      let body = "";
      if (pc) {
        const [lo, hi] = [pc.gp * 1.1, pc.gp * 1.2], th = pc.goal.paces?.threshold;
        body = `<section class="pc-sec">
            ${pc.status ? `<div class="pc-big pc-${pc.status[0]}">${pc.status[1]}</div>` : ""}
            ${row("Goal", fmtDur(pc.G), `${fmtPace(pc.gp)} /${u}`)}
            ${pc.t ? row(`Predicted now${pc.garmin ? " · Garmin" : ""}`, fmtDur(Math.round(pc.t)), `${fmtPace(pc.t / (42195 / perUnit()))} /${u}`) : ""}
            ${pc.raceDay ? row("Race day", dfmt(pc.raceDay, { weekday: "short", day: "numeric", month: "short", year: "numeric" }), pc.weeks ? plural(pc.weeks, "week") + " to go" : "") : ""}
            <p class="hint">${pc.t ? `${pc.gap <= 0 ? "The prediction is already faster than your goal." : `${gapText(pc)}.`} Fitness usually keeps improving through a build, so a gap of up to 0.3% of your goal for each week left (at most 4%) counts as on track.` : "There's no marathon prediction yet: it needs a few recent runs."}</p></section>
          <section class="pc-sec"><h4 class="r-h4">Long runs, last 6 weeks</h4>
            ${pc.long.map((r) => row(runLine(r), `${dist(r.distance_m)} ${u} · ${fmtPace(paceSec(r))} /${u}`, vsGoal(paceSec(r), pc.gp))).join("") || `<p class="hint">No long runs in the last 6 weeks.</p>`}
            <p class="hint">Long runs are usually 10–20% slower than marathon pace: ${fmtPace(lo)}–${fmtPace(hi)} /${u} for your goal.
              ${pc.longest ? `Your longest in 6 weeks is ${dist(pc.longest.distance_m)} ${u}; most plans build to 29–32 km (18–20 miles) by 3 to 5 weeks before race day.` : ""}</p></section>
          <section class="pc-sec"><h4 class="r-h4">Faster sessions, last 6 weeks</h4>
            ${pc.sessions.map((x) => row(runLine(x.r), `${fmtPace(x.pace)} /${u}`, `fastest ${x.over} · ${vsGoal(x.pace, pc.gp)}`)).join("") || `<p class="hint">No tempo, interval or race sessions in the last 6 weeks.</p>`}
            ${th ? `<p class="hint">Threshold (tempo) pace for your goal is ${fmtPace(paceOf(th[1]))}–${fmtPace(paceOf(th[0]))} /${u}, and marathon pace ${fmtPace(pc.gp)} /${u}.</p>` : ""}</section>
          <section class="pc-sec"><h4 class="r-h4">What the goal needs</h4>
            ${[["5k", "5 km"], ["10k", "10 km"], ["half", "Half marathon"]].map(([k, n]) => pc.goal.equiv?.[k] ? row(n, fmtDur(pc.goal.equiv[k]),
              pc.best[k] ? `your fastest in 6 weeks ${fmtDur(Math.round(pc.best[k].s))}` : "none in 6 weeks") : "").join("")}
            <p class="hint">The times a ${fmtDur(pc.G)} marathon matches at other distances (Daniels' tables), against your fastest stretch of each in the last 6 weeks. Those come from training runs rather than all-out races, so being slower here isn't a worry on its own.</p></section>`;
      }
      sheet.innerHTML = `<header class="gp-top"><button type="button" data-a="close">Close</button><h3>Marathon pace check</h3><span></span></header>
        <div class="pc-body"><form class="pc-goal">
          <label for="pc-in">Your goal time${race ? ` for ${escapeHtml(race)}` : ""}</label>
          <div><input id="pc-in" inputmode="numeric" autocomplete="off" placeholder="h:mm" value="${paceGoal() ? goalTimeText(paceGoal().time_s, 42195) : ""}">
            <button type="submit" class="primary">Save</button>${paceGoal() ? `<button type="button" class="linkish" data-a="clear">Remove</button>` : ""}</div>
          <p class="hint pc-msg"${msg ? "" : " hidden"}>${escapeHtml(msg)}</p></form>${body}</div>`;
    };
    const save = async (t) => {
      if (isOff()) return draw("Goals can be changed when you're back online.");
      // it's one of your goals (see Goals): this changes or removes it, or adds it after your others
      try {
        const g = paceGoal();
        if (t == null) await goalPost("remove", { id: g.id });
        else if (g) await goalPost("update", { id: g.id, time_s: t });
        else await goalPost("add", { distance_m: 42195, time_s: t });
        draw();
      } catch (err) { draw(`Couldn't save it: ${err.message}`); }
    };
    p.addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "close" || e.target === p) closePanel(p);
      else if (a === "clear") save(null);
    });
    p.addEventListener("input", (e) => { if (e.target.id === "pc-in") e.target.value = timeDigits(e.target.value); });
    p.addEventListener("submit", (e) => {
      e.preventDefault();
      const t = parseGoal($("#pc-in").value, 42195);
      if (!t) draw("Type a time like 4:30 (hours and minutes).");
      else save(t);
    });
    draw();
  }
  const paceOpen = (e) => {
    if (!e.target.closest("[data-pace]")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); openPaceCheck();
  };
  $("#glide").addEventListener("click", paceOpen); $("#glide").addEventListener("keydown", paceOpen);

  // the dots under a swipeable row: one a card, the one in view filled
  function glideDots(host, dots) {
    const cards = [...host.querySelectorAll(".gcard")].filter((c) => c.offsetParent !== null), c = cards[0];
    if (dots.children.length !== cards.length) dots.innerHTML = cards.map(() => "<i></i>").join("");
    dots.hidden = cards.length < 2;
    if (!c) return;
    const i = Math.round(host.scrollLeft / (c.offsetWidth + 10));
    dots.querySelectorAll("i").forEach((d, j) => d.classList.toggle("on", j === i));
  }
  $("#glide").addEventListener("scroll", () => glideDots($("#glide"), $("#glide-dots")), { passive: true });
  $("#runs-glide").addEventListener("scroll", () => glideDots($("#runs-glide"), $("#runs-dots")), { passive: true });

  // Runs' swipeable cards: weekly distance (renderW12), calories a week (renderCal12), then race predictions, as on the
  // predictions page
  function renderPredCard() {
    const host = $("#pred-card"), P = state.pred;
    if (!host || !P?.predictions?.marathon) { if (host) host.hidden = true; return; }
    const rows = PRED_DISTANCES.map(([key, name, metres]) => {
      const t = mainPred(P, key)?.t;
      return t ? `<div class="g-pred"><span>${name}</span>
        <span class="g-pace">${fmtPace(t / (metres / perUnit()))} /${state.unit}</span><b>${fmtDur(Math.round(t))}</b></div>` : "";
    }).join("");
    host.innerHTML = `<div class="g-h">Race predictions</div><div class="g-preds">${rows}</div>
      <div class="g-sub">${P.garmin ? "Garmin's predictions, from your VO₂max and training" : `VDOT ${P.vdot.toFixed(1)}, from your best recent effort`}</div>`;
    host.hidden = false;
    glideDots($("#runs-glide"), $("#runs-dots"));
  }
  // More: who, and the pages that aren't Plan or Runs
  function renderYou(all) {
    const host = $("#you-top"); if (!host) return;
    const synced = state.data.synced_at ? new Date(state.data.synced_at) : null;
    $("#sex-row").hidden = !!state.pred?.fitness?.sex;   // known from your Garmin profile once synced
    host.innerHTML = `<h2>${escapeHtml(state.data.athlete || "You")}</h2>
      <p class="hint">${all.length} runs · ${dist(all.reduce((t, r) => t + r.distance_m, 0), 0)} ${state.unit} in all${synced ? ` · synced ${synced.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}</p>`;
  }

  // a search looks through all your runs (not just the date range): title, notes, tags, shoe, kind of run and date
  const searchText = (r) => [r.label, r.title, r.name, r.description, ...(r.tags || []).map(tagLabel), r.shoe && shoeName(r.shoe),
    r.type?.replace(/_/g, " "), dfmt(r.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })].filter(Boolean).join(" ").toLowerCase();
  function renderTable(inRange) {
    const q = (state.runQuery || "").trim().toLowerCase();
    const found = q ? allRuns().filter((r) => q.split(/\s+/).every((w) => searchText(r).includes(w))) : inRange;
    // photos to pin are looked for in all your runs, not just the date range
    const pool = (k) => (k === "unpinned" && !q ? allRuns() : found);
    const f = TAG_FILTERS.find(([k]) => k === state.tagFilter) || TAG_FILTERS[0], runs = pool(f[0]);
    $("#tag-filter").innerHTML = TAG_FILTERS.map(([k, name, test]) => {
      const n = pool(k).filter(test).length;
      return `<button data-tag="${k}" class="${k === f[0] ? "on" : ""}" ${n || k === f[0] ? "" : "disabled"}>${name} <span>${n}</span></button>`;
    }).join("");
    $("#filt-n").hidden = f[0] === "all"; $("#filt-n").textContent = "1";
    $("#filt-btn").classList.toggle("on", f[0] !== "all");
    const rows = runs.filter(f[2]).reverse();
    const pins = f[0] === "unpinned" && rows.reduce((t, r) => t + toPin(`run:${r.id}`, r), 0);
    $("#runs-hint").textContent = pins !== false ? `${plural(pins, "photo")} to pin on ${plural(rows.length, "run")}${q ? ` matching “${state.runQuery.trim()}”` : ""}, newest first`
      : `${rows.length} run${rows.length === 1 ? "" : "s"} ${q ? `matching “${state.runQuery.trim()}”` : "in range"}${f[0] === "all" ? "" : ` tagged ${f[1].toLowerCase()}`}, newest first`;
    renderFeed(rows, f, q);
    $("#runs tbody").innerHTML = rows.map((r) => `<tr data-id="${escapeHtml(r.id)}" tabindex="0" class="clickable">
      <td>${dfmt(r.date, { weekday: "short", day: "numeric", month: "short" })}</td>
      <td class="name">${r.strava_id ? `<a href="https://www.strava.com/activities/${encodeURIComponent(r.strava_id)}" target="_blank" rel="noopener" title="Open in Strava">${r.label}</a>` : r.label}${tagPills(r) ? ` <span class="pills inline">${tagPills(r)}</span>` : ""}${r.description ? `<p class="desc">${escapeHtml(r.description)}</p>` : ""}<small>${r.type.replace(/_/g, " ")}${r.source === "strava" ? " · from Strava" : ""}${r.manual ? " · manual entry" : r.pace_excluded ? " · excluded from pace" : ""}${r.shoe ? ` · ${escapeHtml(shoeName(r.shoe))}` : ""}${r.pending ? ` · <span class="pend">${r.pending === "conflict" ? "sync conflict" : "waiting to sync"}</span>` : ""}</small></td>
      <td class="n">${dist(r.distance_m, 2)} ${state.unit}</td>
      <td class="n">${fmtDur(r.duration_s)}</td>
      <td class="n">${fmtPace(paceSec(r))} /${state.unit}</td>
      <td class="n">${r.avg_hr ? Math.round(r.avg_hr) + " bpm" : "–"}</td>
      <td class="n">${elev(r.elevation_m || 0)}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">${f[0] === "unpinned" ? PIN_DONE : `No ${f[0] === "all" ? "" : f[1].toLowerCase() + " "}runs in this range.`}</td></tr>`;
  }
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- strength (Hevy + Garmin) ----------
  const LB = 2.20462;
  const wUnit = () => (state.unit === "km" ? "kg" : "lb");
  const wt = (kg) => (state.unit === "km" ? kg : kg * LB);
  const wtTxt = (kg, dp = 1) => `${+wt(kg).toFixed(dp)} ${wUnit()}`;
  const volTxt = (kg) => `${Math.round(wt(kg)).toLocaleString()} ${wUnit()}`;
  const e1rm = (s) => (s.kg > 0 && s.reps > 0 && s.reps <= 12 ? s.kg * (1 + s.reps / 30) : 0);   // Epley; high reps say little about a max
  const working = (s) => s.type !== "warmup";
  const isCardio = (e) => e.group === "Cardio";
  const plural = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;
  const garminLink = (id, txt) => `<a href="https://connect.garmin.com/modern/activity/${encodeURIComponent(id)}" target="_blank" rel="noopener">${txt}</a>`;
  const allSessions = () => (state.data?.strength?.sessions || []).filter((s) => s.start)
    .map((s) => ({ ...s, date: parseDate(s.start), label: escapeHtml(s.title || "Strength") }));
  const sessionKind = (s) => (s.hevy && s.garmin_id ? ["both", `${s.source === "app" ? "Run Log" : "Hevy"} + watch`] : s.hevy ? ["hevy", `${s.source === "app" ? "Run Log" : "Hevy"} only`]
    : s.garmin_id ? ["watch", "Watch only"] : ["echo", "Hevy's copy in Garmin"]);

  // Every exercise's history across all sessions: [{date, session, sets}], oldest first.
  function exerciseHistory(sessions) {
    const map = new Map();
    for (const s of sessions) for (const e of s.exercises || []) {
      if (isCardio(e)) continue;
      const sets = (e.sets || []).filter(working);
      if (!sets.length) continue;
      const h = map.get(e.name) || { name: e.name, group: e.group, log: [] };
      const best = Math.max(0, ...sets.map(e1rm));
      const top = sets.reduce((a, b) => ((b.kg || 0) > (a.kg || 0) || ((b.kg || 0) === (a.kg || 0) && (b.reps || 0) > (a.reps || 0)) ? b : a), sets[0]);
      h.log.push({ date: s.date, id: s.id, sets, best, top, reps: Math.max(0, ...sets.map((x) => x.reps || 0)), hold: Math.max(0, ...sets.map((x) => (x.reps ? 0 : x.s || 0))) });
      map.set(e.name, h);
    }
    for (const h of map.values()) {
      h.weighted = h.log.some((l) => l.top.kg > 0);
      h.timed = !h.weighted && !h.log.some((l) => l.reps) && h.log.some((l) => l.hold);   // planks and other holds
    }
    return [...map.values()].sort((a, b) => b.log.length - a.log.length || a.name.localeCompare(b.name));
  }

  function renderStrengthKpis(cur, prev, weeks) {
    const sum = (a, k) => a.reduce((t, s) => t + (s[k] || 0), 0);
    const pct = (a, b) => {
      if (!b) return prev.length ? "" : "no earlier data to compare";
      const p = Math.round(((a - b) / b) * 100);
      return `${p >= 0 ? "▲" : "▼"} ${Math.abs(p)}% vs previous`;
    };
    const hr = cur.filter((s) => s.avg_hr);
    const avgHr = hr.length ? Math.round(hr.reduce((t, s) => t + s.avg_hr * s.duration_s, 0) / sum(hr, "duration_s")) : null;
    const vol = sum(cur, "volume_kg");
    const tiles = [
      ["Sessions", cur.length, "", pct(cur.length, prev.length)],
      ["Per week", weeks ? (cur.length / weeks).toFixed(1) : "–", "", `over ${plural(weeks, "week")}`],
      ["Time", hours(sum(cur, "duration_s")), "h", pct(sum(cur, "duration_s"), sum(prev, "duration_s"))],
      ["Volume", (wt(vol) / 1000).toFixed(1), state.unit === "km" ? "t" : "k lb", pct(vol, sum(prev, "volume_kg"))],
      ["Working sets", sum(cur, "sets"), "", pct(sum(cur, "sets"), sum(prev, "sets"))],
      ["Avg heart rate", avgHr ?? "–", avgHr ? "bpm" : "", hr.length ? `${hr.length} of ${cur.length} with the watch` : "no watch sessions in range"],
    ];
    $("#s-kpis").innerHTML = tiles.map(([l, v, u, d]) =>
      `<div class="kpi"><div class="label">${l}</div><div class="value">${v}<small>${u}</small></div><div class="delta">${d || "&nbsp;"}</div></div>`).join("");
  }

  // Minutes in the gym per week, split into sessions with heart rate (watch) and Hevy-only ones.
  function renderStrengthWeekly(cur) {
    const host = $("#s-weekly"); host.innerHTML = "";
    const weeks = new Map();
    // start at your first session if that's later than the range, so a year view isn't mostly empty
    const from = cur.length ? new Date(Math.max(rangeStart(), mondayOf(cur[0].date) - 7 * 864e5)) : rangeStart();
    for (let d = mondayOf(from); d <= new Date(); d.setDate(d.getDate() + 7)) weeks.set(dayKey(d), { start: new Date(d), hr: 0, plain: 0, n: 0, vol: 0, sets: 0, names: [] });
    for (const s of cur) {
      const w = weeks.get(dayKey(mondayOf(s.date))); if (!w) continue;
      w[s.garmin_id ? "hr" : "plain"] += s.duration_s / 60; w.n++; w.vol += s.volume_kg || 0; w.sets += s.sets || 0; w.names.push(s.label);
    }
    const data = [...weeks.values()];
    const active = data.filter((w) => w.n).length;
    $("#s-weekly-hint").textContent = cur.length ? `${plural(cur.length, "session")} in ${plural(active, "week")} · avg ${Math.round(cur.reduce((t, x) => t + x.duration_s, 0) / 60 / weeksIn(cur))} min/week since your first` : "";
    if (!cur.length) { host.innerHTML = `<div class="empty">No strength sessions in this range.</div>`; return; }
    const W = host.clientWidth || 900, H = 200, P = { l: 36, r: 8, t: 10, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Strength minutes per week" }, host);
    const peak = Math.max(...data.map((w) => w.hr + w.plain), 1);
    const step = [15, 30, 60, 90, 120].find((m) => peak / m <= 4) || 180, max = Math.ceil(peak / step) * step;   // minutes, on whole steps
    const y = (v) => P.t + (H - P.t - P.b) * (1 - v / max);
    for (let v = 0; v <= max; v += step) {
      el("line", { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), class: "gridline" }, svg);
      el("text", { x: P.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = v >= 60 && v % 60 === 0 ? `${v / 60}h` : `${v}m`;
    }
    const slot = (W - P.l - P.r) / data.length, gap = Math.max(2, slot * 0.22), bw = slot - gap;
    const labelEvery = Math.ceil(data.length / Math.floor((W - P.l) / 60));
    data.forEach((w, i) => {
      const x = P.l + i * slot + gap / 2, base = y(0), mid = y(w.hr), top = y(w.hr + w.plain);
      if (w.hr) el("rect", { class: "st-bar", x, y: mid, width: bw, height: base - mid }, svg);
      if (w.plain) el("rect", { class: "st-bar plain", x, y: top, width: bw, height: mid - top - (w.hr ? 1 : 0) }, svg);
      if (i % labelEvery === 0) el("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }, svg).textContent = dfmt(w.start);
      const hit = el("rect", { class: "hit", x: P.l + i * slot, y: P.t, width: slot, height: H - P.t - P.b }, svg);
      hit.addEventListener("mousemove", (ev) => showTip(`<b>Week of ${dfmt(w.start, { day: "numeric", month: "short", year: "numeric" })}</b>${w.n
        ? `${plural(w.n, "session")} · ${Math.round(w.hr + w.plain)} min<br>${w.sets} sets · ${volTxt(w.vol)}<br><span class="muted">${w.names.join(", ")}</span>` : '<span class="muted">No strength sessions</span>'}`, ev));
      hit.addEventListener("mouseleave", hideTip);
    });
  }

  // One exercise over time: estimated 1-rep max and heaviest set (or best reps for bodyweight moves).
  function renderProgress(hist) {
    const sel = $("#s-ex"), host = $("#s-prog"); host.innerHTML = "";
    if (!hist.length) { sel.hidden = true; $("#s-prog-legend").innerHTML = ""; host.innerHTML = `<div class="empty">Import your Hevy workouts to chart your lifts.</div>`; return; }
    sel.hidden = false;
    if (!hist.some((h) => h.name === state.exercise)) state.exercise = (hist.find((h) => h.weighted && h.log.length > 1) || hist[0]).name;
    sel.innerHTML = hist.map((h) => `<option value="${escapeHtml(h.name)}"${h.name === state.exercise ? " selected" : ""}>${escapeHtml(h.name)} (${h.log.length})</option>`).join("");
    const h = hist.find((x) => x.name === state.exercise);
    const weighted = h.weighted;
    const lines = weighted
      ? [["e1", "Estimated 1-rep max", (l) => (l.best ? wt(l.best) : null)], ["top", "Heaviest set", (l) => wt(l.top.kg || 0)]]
      : h.timed ? [["e1", "Longest hold", (l) => l.hold]] : [["e1", "Most reps in a set", (l) => l.reps]];
    $("#s-prog-legend").innerHTML = lines.map(([k, name]) => `<span><i class="line ${k === "e1" ? "st" : "s1"}"></i>${name}</span>`).join("")
      + `<span class="muted">${weighted ? wUnit() : h.timed ? "seconds" : "reps"} · all time</span>`;
    const W = host.clientWidth || 440, H = 220, P = { l: 40, r: 12, t: 12, b: 24 };
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${h.name} progress` }, host);
    const vals = h.log.flatMap((l) => lines.map(([, , f]) => f(l))).filter((v) => v != null && v > 0);
    const hi = niceMax(Math.max(...vals, 1)), lo0 = Math.min(...vals, hi);
    const lo = Math.max(0, Math.floor((lo0 - (hi - lo0) * 0.25) / (hi / 10)) * (hi / 10));
    const t0 = h.log[0].date.getTime(), t1 = Math.max(h.log.at(-1).date.getTime(), t0 + 864e5 * 7);
    const x = (d) => (h.log.length === 1 ? (P.l + W - P.r) / 2 : P.l + (W - P.l - P.r) * ((d.getTime() - t0) / (t1 - t0)));
    const y = (v) => P.t + (H - P.t - P.b) * (1 - (v - lo) / (hi - lo || 1));
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) / 4) * i;
      el("line", { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), class: "gridline" }, svg);
      el("text", { x: P.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = +v.toFixed(v < 10 ? 1 : 0);
    }
    const ticks = Math.min(h.log.length, Math.max(2, Math.floor((W - P.l) / 80)));
    for (let i = 0; i < ticks; i++) {
      const d = new Date(t0 + ((t1 - t0) * i) / Math.max(1, ticks - 1));
      el("text", { x: x(d), y: H - 6, "text-anchor": i === 0 ? "start" : i === ticks - 1 ? "end" : "middle" }, svg).textContent = dfmt(d);
    }
    lines.slice().reverse().forEach(([k, , f]) => {
      const pts = h.log.map((l) => [l, f(l)]).filter(([, v]) => v > 0);
      if (pts.length > 1) el("path", { class: `st-line ${k}`, d: pts.map(([l, v], i) => `${i ? "L" : "M"}${x(l.date).toFixed(1)},${y(v).toFixed(1)}`).join("") }, svg);
      pts.forEach(([l, v]) => el("circle", { class: `st-dot ${k}`, cx: x(l.date), cy: y(v), r: 3.5 }, svg));
    });
    h.log.forEach((l, i) => {
      const prevX = i ? x(h.log[i - 1].date) : P.l, nextX = i < h.log.length - 1 ? x(h.log[i + 1].date) : W - P.r, cx = x(l.date);
      const hit = el("rect", { class: "hit", x: (prevX + cx) / 2, y: P.t, width: Math.max(4, (nextX - prevX) / 2), height: H - P.t - P.b }, svg);
      const setsTxt = l.sets.map((s) => (s.kg ? `${+wt(s.kg).toFixed(1)}×${s.reps ?? "–"}` : s.reps ? `${s.reps} reps` : s.s ? fmtDur(s.s) : "–")).join(", ");
      hit.addEventListener("mousemove", (ev) => showTip(`<b>${dfmt(l.date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</b>${weighted && l.best ? `≈${wtTxt(l.best)} 1-rep max<br>` : ""}<span class="muted">${setsTxt}${weighted ? ` ${wUnit()}` : ""}</span>`, ev));
      hit.addEventListener("mouseleave", hideTip);
      hit.addEventListener("click", () => openSession(l.id));
    });
  }

  function renderGroups(cur) {
    const sets = {}; let cardio = 0;
    for (const s of cur) for (const e of s.exercises || []) {
      if (isCardio(e)) { cardio += (e.sets || []).reduce((t, x) => t + (x.s || 0), 0); continue; }
      sets[e.group] = (sets[e.group] || 0) + (e.sets || []).filter(working).length;
    }
    const rows = Object.entries(sets).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...rows.map((r) => r[1]));
    const hevyN = cur.filter((s) => s.hevy).length;
    $("#s-groups").innerHTML = rows.length ? `<div class="groups">${rows.map(([g, n]) => `
      <div class="g-row"><span class="g-name">${escapeHtml(g)}</span><span class="g-bar"><i style="width:${(n / max) * 100}%"></i></span>
        <span class="g-n">${n}<small>${hevyN ? ` · ${(n / Math.max(1, cur.length ? weeksIn(cur) : 1)).toFixed(1)}/wk` : ""}</small></span></div>`).join("")}</div>
      ${cardio ? `<p class="foot">Plus ${mins(cardio)} of gym cardio (elliptical, bike and the like).</p>` : ""}
      <p class="foot">Groups come from each exercise's name, so a compound lift counts once, for its main muscle.</p>`
      : `<div class="empty">${cur.length ? "None of the sessions in range have Hevy sets." : "No strength sessions in this range."}</div>`;
  }
  // weeks from the first session in range to now, at least 1
  const weeksIn = (cur) => Math.max(1, Math.ceil((tomorrow() - mondayOf(cur[0].date)) / (7 * 864e5)));

  function renderPrs(hist) {
    $("#s-prs").innerHTML = hist.length ? `<tr><th>Exercise</th><th>Best set</th><th>Est. 1-rep max</th><th>When</th><th class="n">Sessions</th></tr>` + hist.map((h) => {
      const withBest = h.log.filter((l) => l.best);
      const pr = h.weighted && withBest.length ? withBest.reduce((a, b) => (b.best > a.best ? b : a)) : null;
      const rep = !h.weighted ? h.log.reduce((a, b) => (h.timed ? b.hold > a.hold : b.reps > a.reps) ? b : a) : null;
      const heavy = h.weighted ? h.log.reduce((a, b) => ((b.top.kg || 0) > (a.top.kg || 0) ? b : a)) : null;
      const when = pr || rep || heavy;
      const best = h.weighted ? `${wtTxt(heavy.top.kg)} × ${heavy.top.reps ?? "–"}` : h.timed ? `${fmtDur(rep.hold)} hold` : `${rep.reps} reps`;
      return `<tr data-ex="${escapeHtml(h.name)}" tabindex="0" class="clickable${h.name === state.exercise ? " on" : ""}">
        <td>${escapeHtml(h.name)} <span class="pill">${escapeHtml(h.group)}</span></td><td class="n">${best}</td>
        <td class="n">${pr ? `≈${wtTxt(pr.best)}` : "–"}</td><td class="w">${dfmt(when.date, { day: "numeric", month: "short", year: "numeric" })}</td>
        <td class="n">${h.log.length}</td></tr>`;
    }).join("") : `<tr><td class="empty">No lifts yet: upload your Hevy export below.</td></tr>`;
  }

  function renderSessionsTable(cur) {
    const rows = cur.slice().reverse();
    $("#s-table-hint").textContent = rows.length ? `${plural(rows.length, "session")} in range, newest first · click one for sets and heart rate` : "";
    $("#s-table tbody").innerHTML = rows.map((s) => {
      const [k, kTxt] = sessionKind(s);
      return `<tr data-sid="${escapeHtml(s.id)}" tabindex="0" class="clickable">
        <td>${dfmt(s.date, { weekday: "short", day: "numeric", month: "short" })}</td>
        <td class="name">${s.label} <span class="pills inline"><span class="pill k-${k}">${kTxt}</span></span>
          ${s.exercises?.length ? `<small>${escapeHtml([...new Set(s.exercises.map((e) => e.group))].filter((g) => g !== "Cardio").join(" · "))}</small>` : ""}</td>
        <td class="n">${mins(s.duration_s)}</td>
        <td class="n">${s.exercises?.length || "–"}</td>
        <td class="n">${s.sets || "–"}</td>
        <td class="n">${s.volume_kg ? volTxt(s.volume_kg) : "–"}</td>
        <td class="n">${s.avg_hr ? Math.round(s.avg_hr) + " bpm" : "–"}</td></tr>`;
    }).join("") || `<tr><td colspan="7" class="empty">No strength sessions in this range.</td></tr>`;
    renderSessionFeed(rows);
  }

  // watch sessions since your last Hevy import, so with no sets yet
  function hevyWaiting() {
    const ss = allSessions(), last = state.data?.strength?.hevy?.imported_at && ss.filter((s) => s.hevy).at(-1);
    return ss.filter((s) => !s.hevy && s.date > (last?.date || 0)).length;
  }
  function renderImportCard() {
    const h = state.data?.strength?.hevy || {}, demo = state.data?.source === "demo";
    const when = h.imported_at && dfmt(parseDate(h.imported_at), { day: "numeric", month: "short", year: "numeric" });
    $("#s-import-hint").textContent = h.imported_at
      ? `${plural(h.workouts, "workout")} from ${h.file || "your export"}, imported ${when} · ${h.matched} matched to a watch activity`
      : "not imported yet";
    const unmatched = hevyWaiting();
    $("#s-import").classList.toggle("nudge", !!unmatched);
    $("#s-import-hint").textContent += unmatched ? ` · ${plural(unmatched, "Garmin session")} with no Hevy sets yet` : "";
    // the same, shorter, on its row in More on a phone
    $("#you-hevy-row").classList.toggle("nudge", !!unmatched);
    $("#you-hevy").innerHTML = `${h.imported_at ? `${plural(h.workouts, "workout")}, imported ${when}` : "Not imported yet"}${unmatched ? ` · <span class="down">${plural(unmatched, "session")} waiting for sets</span>` : ""}`;
    document.querySelectorAll(".s-upload").forEach((l) => { l.hidden = demo; });
  }
  // chips at the top of Strength: your last session, this week's, and any waiting for their Hevy sets
  function renderSGlance(all) {
    const host = $("#s-glance"), chips = [], last = all.at(-1);
    if (last) {
      const ago = Math.round((new Date(dayKey(new Date()) + "T00:00") - new Date(dayKey(last.date) + "T00:00")) / 864e5);
      chips.push(`<button type="button" class="chip-b" data-sid="${escapeHtml(last.id)}"><b>${last.label}</b> ${ago === 0 ? "today" : ago === 1 ? "yesterday" : `${ago} days ago`}</button>`);
    }
    const wk = all.filter((s) => s.date >= mondayOf(new Date())).length;
    chips.push(`<button type="button" class="chip-b" data-card="1"><b>${wk}</b> session${wk === 1 ? "" : "s"} this week</button>`);
    const waiting = hevyWaiting();
    if (waiting) chips.push(`<button type="button" class="chip-b warn" data-go="#/hevy"><b>${waiting}</b> waiting for Hevy sets</button>`);
    host.innerHTML = chips.join("");
  }
  $("#s-glance").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.sid) { state.lastTile = b; openSession(b.dataset.sid); return; }
    if (b.dataset.go) { location.hash = b.dataset.go; return; }
    const g = $("#s-glide"), cards = g.querySelectorAll(".gcard");   // over to that card
    g.scrollTo({ left: cards[+b.dataset.card].offsetLeft - cards[0].offsetLeft, behavior: "smooth" });
  });

  function renderStrength() {
    const all = allSessions();
    const start = rangeStart(), end = tomorrow();
    const cur = all.filter((s) => s.date >= start && s.date < end);
    const prevStart = new Date(start); prevStart.setDate(prevStart.getDate() - Math.round((end - start) / 864e5));
    const prev = all.length && all[0].date <= new Date(prevStart.getTime() + 7 * 864e5) ? all.filter((s) => s.date >= prevStart && s.date < start) : [];
    const weeks = cur.length ? weeksIn(cur) : 0;
    const hist = exerciseHistory(all);
    renderStrengthKpis(cur, prev, weeks); renderStrengthWeekly(cur); renderProgress(hist); renderGroups(cur); renderPrs(hist);
    renderSessionsTable(cur); renderImportCard(); renderStrengthGlide(all);
  }
  // ---------- what to do at the gym next, for a runner ----------
  // Working sets a week each muscle is worth for running (legs, hips and core first; upper body for posture and arm
  // drive, so a lighter target and half the weight when ranking).
  const RUNNER_TARGET = { glutes: [6, 1], hamstrings: [6, 1], quads: [6, 1], calves: [6, 1], abs: [4, 1], obliques: [3, 0.8],
    shins: [2, 0.8], adductors: [2, 0.6], lowerback: [2, 0.6], lats: [3, 0.5], chest: [3, 0.4], shoulders: [3, 0.5],
    traps: [2, 0.4], biceps: [2, 0.3], triceps: [2, 0.3] };
  const LEGS = new Set(["glutes", "hamstrings", "quads", "calves", "adductors", "shins"]);
  const HARD_RUN = (w) => w && !w.rest && (w.key || w.long);
  function nextSessionIdeas() {
    const now = new Date(), day = 864e5, sessions = allSessions().filter((s) => (s.exercises || []).length);
    const last7 = muscleSets(sessions.filter((s) => now - s.date < 7 * day));
    const last2 = muscleSets(sessions.filter((s) => now - s.date < 2 * day));
    const since = {};
    for (const s of sessions) for (const m of Object.keys(muscleSets([s]))) since[m] = (now - s.date) / day;
    // how due each muscle is: short of its weekly sets, and how long since you last worked it; nothing while it
    // recovers from a session in the last two days
    const need = {};
    for (const [m, [target, weight]] of Object.entries(RUNNER_TARGET)) {
      if ((last2[m] || 0) >= 2) { need[m] = 0; continue; }
      const short = Math.max(0, target - (last7[m] || 0)) / target, days = Math.min(since[m] ?? 10, 10) / 10;
      need[m] = weight * (0.7 * short + 0.3 * days);
    }
    // the run plan: Coach's next few days, so legs don't go in the day before a hard run
    const today = dayKey(now), plan = (state.plan?.workouts || []).filter((w) => w.date >= today && !state.skipped?.has(w.date));
    const on = (n) => { const x = new Date(now); x.setDate(x.getDate() + n); return plan.find((w) => w.date === dayKey(x)); };
    const todayRun = on(0), tomorrow = on(1), nextHard = plan.find((w) => w.date > today && HARD_RUN(w));
    const lifted = sessions.at(-1) && dayKey(sessions.at(-1).date) === today;
    const routines = (state.gym?.routines || []).map((r) => {
      const sets = muscleSets([r]), total = Object.values(sets).reduce((a, b) => a + b, 0) || 1;
      const legShare = Object.entries(sets).filter(([m]) => LEGS.has(m)).reduce((a, [, v]) => a + v, 0) / total;
      let score = Object.entries(sets).reduce((a, [m, v]) => a + (need[m] || 0) * Math.min(v, 4), 0);
      const lastS = sessions.filter((s) => s.routine_id === r.id || s.title === r.name).at(-1);
      const ago = lastS ? (now - lastS.date) / day : 30;
      score *= 0.8 + 0.2 * Math.min(ago, 14) / 14;                  // a little for one you've not done in a while
      if (HARD_RUN(tomorrow) && legShare > 0.4) score *= 0.35;      // heavy legs the day before a hard run
      const hits = Object.keys(sets).filter((m) => need[m] > 0.35 && sets[m] >= 1).sort((a, b) => need[b] - need[a]);
      return { r, score, legShare, ago: lastS ? Math.round(ago) : null, hits };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
    const due = Object.keys(need).filter((m) => need[m] > 0.35).sort((a, b) => need[b] - need[a]);
    const resting = Object.keys(need).filter((m) => need[m] === 0 && LEGS.has(m));
    return { routines, due, resting, todayRun, tomorrow, nextHard, lifted };
  }
  function nextSessionCard() {
    const host = $("#s-next"); if (!host) return;
    const x = nextSessionIdeas(), names = (ms) => ms.slice(0, 3).map((m) => MUSCLE_NAME[m].toLowerCase()).join(", ").replace(/, ([^,]*)$/, " and $1");
    const pick = x.routines[(state.nextPick || 0) % Math.max(1, x.routines.length)];
    const runName = (w) => w.long ? "long run" : w.name;
    const runNote = HARD_RUN(x.tomorrow) ? (pick && pick.legShare > 0.4 ? `${runName(x.tomorrow)} tomorrow: go easy on the legs today, or lift after it`
        : `${runName(x.tomorrow)} tomorrow, so this one's light on legs`)
      : HARD_RUN(x.todayRun) ? `After today's ${runName(x.todayRun).toLowerCase()} is a good time: keep hard days hard and easy days easy`
      : x.nextHard ? `Next hard run ${dfmt(new Date(x.nextHard.date + "T00:00"), { weekday: "short" })}: legs are fine today` : "";
    if (!pick) {
      host.innerHTML = `<div class="g-h">Next session</div><div class="g-sub">${x.due.length ? `Due: ${names(x.due)}. Make a routine on the Workout tab that covers them.` : "Everything's had its sets this week. Rest, or keep it light."}</div>`;
      return;
    }
    const why = pick.hits.length ? `Covers ${names(pick.hits)}` : "Nothing's very due: an easy one to keep the habit";
    host.innerHTML = `<div class="g-h">${x.lifted ? "Next time at the gym" : "Next session"}</div>
      <div class="ns-name">${escapeHtml(pick.r.name)}</div>
      <div class="g-sub">${why}${pick.ago != null ? ` · last done ${pick.ago === 0 ? "today" : pick.ago === 1 ? "yesterday" : `${pick.ago} days ago`}` : " · not done yet"}</div>
      ${runNote ? `<div class="g-sub ns-run">${runNote}</div>` : ""}
      ${x.resting.length ? `<div class="g-sub">Still recovering: ${names(x.resting)}</div>` : ""}
      <div class="ns-acts"><button type="button" class="sync" data-ns="start">Start</button>
        ${x.routines.length > 1 ? `<button type="button" class="linkish" data-ns="other">Another idea</button>` : ""}</div>`;
    host.dataset.rid = pick.r.id;
  }
  $("#s-next").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ns]"); if (!b) return;
    if (b.dataset.ns === "other") { state.nextPick = (state.nextPick || 0) + 1; nextSessionCard(); return; }
    const r = state.gym?.routines.find((x) => x.id === $("#s-next").dataset.rid);
    if (r) { location.hash = "#/workout"; startWorkout(r); }
  });
  // Muscles that matter for running that none of your routines covers, or that you've skipped for a fortnight while
  // still going to the gym (a break from the gym altogether isn't a gap), with an exercise that would cover it. The
  // card only shows when there's one.
  const GAP_FIX = { glutes: ["hip thrusts or glute bridges", "power every stride"], hamstrings: ["Romanian deadlifts or leg curls", "guard against strains"],
    quads: ["split squats or step-ups", "absorb each landing"], calves: ["calf raises", "do the most work each stride"],
    abs: ["dead bugs or planks", "keep your trunk steady"], obliques: ["side planks or Pallof presses", "stop your trunk twisting"],
    shins: ["tibialis raises", "help prevent shin splints"], adductors: ["Copenhagen planks or cable adductions", "steady your hips and knees"],
    lowerback: ["back extensions or bird dogs", "hold your posture late on"] };
  function muscleGaps() {
    const now = new Date(), day = 864e5, since = {}, ss = allSessions().filter((s) => (s.exercises || []).length);
    for (const s of ss) for (const m of Object.keys(muscleSets([s]))) since[m] = (now - s.date) / day;
    const lifting = ss.filter((s) => now - s.date < 14 * day).length >= 2;
    const covers = {};
    for (const r of state.gym?.routines || []) for (const [m, v] of Object.entries(muscleSets([r]))) if (v >= 1 && (!covers[m] || v > covers[m].v)) covers[m] = { r, v };
    return Object.keys(GAP_FIX).map((m) => ({ m, days: since[m] == null ? null : Math.floor(since[m]), by: covers[m]?.r }))
      .filter((g) => !g.by || (lifting && (g.days == null || g.days >= 14)))
      .sort((a, b) => !b.by - !a.by || RUNNER_TARGET[b.m][1] - RUNNER_TARGET[a.m][1] || (b.days ?? 999) - (a.days ?? 999));
  }
  function gapsCard() {
    const host = $("#s-gaps"); if (!host) return;
    const gaps = state.gym ? muscleGaps() : [];
    host.hidden = !gaps.length;
    if (!gaps.length) return;
    const ago = (d) => d == null ? "never worked" : d < 28 ? `${d} days` : `${Math.floor(d / 7)} weeks`;
    host.innerHTML = `<div class="g-h">Muscles you're missing</div>
      <ul class="gaps">${gaps.slice(0, 3).map((g) => `<li><div><b>${MUSCLE_NAME[g.m]}</b> <span class="g-sub">· ${ago(g.days)}${g.by
        ? `, it's in ${escapeHtml(g.by.name)}` : `, <span class="down">no routine has it</span>`}</span></div>
        <div class="g-sub">${g.by ? "They" : `Add ${GAP_FIX[g.m][0]}: they`} ${GAP_FIX[g.m][1]}</div></li>`).join("")}</ul>
      ${gaps.length > 3 ? `<div class="g-sub">Also ${gaps.slice(3).map((g) => MUSCLE_NAME[g.m].toLowerCase()).join(", ")}</div>` : ""}`;
  }
  // Strength's swipeable cards: the same streak as Plan's, then gym time a week over the last 12 weeks
  function renderStrengthGlide(all) {
    const host = $("#s-glide"); if (!host || host.offsetParent === null) return;
    $("#s-streak").innerHTML = streakCard(allRuns(), true, true);
    gapsCard(); nextSessionCard();
    renderSGlance(all);
    weekCard($("#s-w12"), all, { key: "sw12Sel", label: "Gym time each week, last 12 weeks",
      add: (w, x) => { w.s += x.duration_s || 0; w.e += x.volume_kg || 0; },
      v: (w) => w.s / 3600, tick: (v) => (v >= 1 ? `${+v.toFixed(1)} h` : `${Math.round(v * 60)} min`),
      avg: (ws) => `avg ${(ws.reduce((t, x) => t + x.n, 0) / 12).toFixed(1)} sessions/week`,
      stats: (w) => `<div><span>Sessions</span><b>${w.n}</b></div><div><span>Time</span><b>${timeStat(w.s)}</b></div>
        <div><span>Volume</span><b>${w.e ? volTxt(w.e).replace(/ (kg|lb)$/, " <small>$1</small>") : "–"}</b></div>` });
    glideDots(host, $("#s-dots"));
  }
  // on a phone, sessions are a feed of cards like Runs: what you did, then the exercises (sets × name) where a run has
  // its map
  function renderSessionFeed(rows) {
    const host = $("#s-feed"); if (!host) return;
    if (!phone()) { host.innerHTML = ""; return; }
    const who = state.data?.athlete || "You";
    host.innerHTML = rows.map((s) => {
      const ex = (s.exercises || []).filter((e) => e.sets?.length), shown = ex.slice(0, 4);
      const groups = [...new Set(ex.map((e) => e.group))].filter((g) => g && g !== "Cardio");
      const third = s.volume_kg ? ["Volume", volTxt(s.volume_kg)] : s.sets ? ["Sets", s.sets] : s.avg_hr ? ["Avg HR", `${Math.round(s.avg_hr)} bpm`] : null;
      return `<article class="fc" data-sid="${escapeHtml(s.id)}" tabindex="0" role="button" aria-label="${s.label}, ${dfmt(s.date, { day: "numeric", month: "long" })}">
      <div class="fc-h"><span class="fc-av" aria-hidden="true">${escapeHtml(who[0])}</span>
        <div><b>${escapeHtml(who)}</b><span>${dfmt(s.date, { day: "numeric", month: "long", year: "numeric" })} at ${s.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · ${sessionKind(s)[1]}</span></div></div>
      <h3 class="fc-t">${s.label}</h3>
      ${s.description ? `<p class="fc-d">${escapeHtml(s.description)}</p>` : ""}
      <div class="fc-stats"><div><span>Time</span><b>${stravaTime(s.duration_s)}</b></div>
        ${ex.length ? `<div><span>Exercises</span><b>${ex.length}</b></div>` : ""}
        ${third ? `<div><span>${third[0]}</span><b>${third[1]}</b></div>` : ""}</div>
      ${groups.length ? `<div class="fc-foot">${groups.map((g) => `<span class="pill">${escapeHtml(g)}</span>`).join("")}</div>` : ""}
      ${shown.length ? `<ul class="fc-ex">${shown.map((e) => `<li><b>${isCardio(e) ? mins(e.sets.reduce((t, x) => t + (x.s || 0), 0)) || "–" : `${e.sets.filter(working).length || e.sets.length} sets`}</b>${escapeHtml(e.name)}</li>`).join("")}
        ${ex.length > shown.length ? `<li class="more">+${plural(ex.length - shown.length, "more exercise")}</li>` : ""}</ul>` : ""}
      ${feedMedia(`gym:${s.id}`, "")}
    </article>`;
    }).join("") || `<p class="empty">No strength sessions in this range.</p>`;
  }

  // ---------- which muscles a session worked, on a front and back body map ----------
  // Each exercise's muscles from its name: the main one counts a whole set per working set, helpers part of one.
  // First rule that matches wins, so the narrower names come first (leg curl before curl, Romanian before deadlift).
  const MUSCLE_RULES = [
    [/leg curl|hamstring curl|nordic/, { hamstrings: 1 }],
    [/leg extension/, { quads: 1 }],
    [/romanian|rdl|stiff[- ]leg|good morning/, { hamstrings: 1, glutes: 0.7, lowerback: 0.4 }],
    [/deadlift/, { hamstrings: 0.7, glutes: 0.7, lowerback: 0.7, quads: 0.5, traps: 0.3, forearms: 0.3 }],
    [/hip thrust|glute bridge|glute kickback|abduct|band walk|clamshell|donkey kick|fire hydrant/, { glutes: 1, hamstrings: 0.3 }],
    [/bulgarian|split squat|lunge|step ?up|step ?down/, { quads: 1, glutes: 0.8, hamstrings: 0.3 }],
    [/squat|leg press|hack|thruster|pistol|wall sit/, { quads: 1, glutes: 0.6, hamstrings: 0.2 }],
    [/adduct/, { adductors: 1 }],
    [/tibialis|toe raise/, { shins: 1 }],
    [/calf/, { calves: 1 }],
    [/back extension|hyperextension|superman/, { lowerback: 1, glutes: 0.5, hamstrings: 0.3 }],
    [/russian twist|wood ?chop|side plank|pallof|oblique|windmill/, { obliques: 1, abs: 0.5 }],
    [/plank|crunch|sit ?up|leg raise|knee raise|hollow|dead bug|ab wheel|rollout|\babs?\b|v ?up|mountain climber/, { abs: 1, obliques: 0.3 }],
    [/bird dog/, { lowerback: 0.6, abs: 0.5, glutes: 0.3 }],
    [/reverse fly|rear delt|face pull/, { shoulders: 1, traps: 0.6 }],
    [/shrug/, { traps: 1 }],
    [/pulldown|pull ?up|chin ?up|pullover/, { lats: 1, biceps: 0.5, traps: 0.3 }],
    [/row/, { lats: 0.8, traps: 0.8, biceps: 0.4, shoulders: 0.3 }],
    [/dip/, { triceps: 1, chest: 0.6, shoulders: 0.3 }],
    [/bench|chest press|push ?up|fly|pec deck|crossover/, { chest: 1, shoulders: 0.4, triceps: 0.4 }],
    [/overhead press|shoulder press|military|arnold|push press|landmine press/, { shoulders: 1, triceps: 0.5, traps: 0.2 }],
    [/lateral raise|front raise|upright row/, { shoulders: 1, traps: 0.3 }],
    [/hammer|reverse curl|wrist/, { forearms: 1, biceps: 0.6 }],
    [/curl/, { biceps: 1, forearms: 0.3 }],
    [/tricep|skull|pushdown|kickback|close[- ]grip|extension/, { triceps: 1 }],
    [/farmer|carry|dead hang/, { forearms: 1, traps: 0.5 }],
  ];
  const GROUP_MUSCLES = { Arms: { biceps: 0.5, triceps: 0.5 }, Back: { lats: 0.6, traps: 0.6 }, Chest: { chest: 1 }, Shoulders: { shoulders: 1 },
    Quads: { quads: 1 }, "Hamstrings & glutes": { hamstrings: 0.8, glutes: 0.8 }, Calves: { calves: 1 }, Core: { abs: 1 } };
  const MUSCLE_NAME = { chest: "Chest", shoulders: "Shoulders", biceps: "Biceps", triceps: "Triceps", forearms: "Forearms", abs: "Abs",
    obliques: "Obliques", traps: "Upper back", lats: "Lats", lowerback: "Lower back", glutes: "Glutes", quads: "Quads",
    hamstrings: "Hamstrings", adductors: "Inner thighs", calves: "Calves", shins: "Shins" };
  function exerciseMuscles(e) {
    if (isCardio(e) || /balance/i.test(e.name)) return {};
    const n = e.name.toLowerCase();
    return MUSCLE_RULES.find(([rx]) => rx.test(n))?.[1] || GROUP_MUSCLES[e.group] || {};
  }
  // sets per muscle (helpers counting part of a set), for one session or many
  function muscleSets(sessions) {
    const out = {};
    for (const s of sessions) for (const e of s.exercises || []) {
      const n = e.sets.filter(working).length;
      for (const [m, w] of Object.entries(exerciseMuscles(e))) out[m] = (out[m] || 0) + n * w;
    }
    return out;
  }
  // The figure: the left half of each view, drawn once and mirrored. Each shape is [muscle or "", path].
  const BODY_FRONT = [
    ["", "M50 5a8.5 9.5 0 1 0 0.01 0Z"], ["", "M45.5 22h4.5v7h-5Z"],
    ["traps", "M45.5 25.5 37 30.5 46 31Z"],
    ["shoulders", "M37 30.5c-5 0-8.5 3.6-8.6 9.2 2.4-.6 5.2-2 7.4-4.6L36.5 31Z"],
    ["chest", "M49.6 31.5c-6-.7-11.2.3-13.2 3.2-1.3 2.2-1.3 5.6.2 8.6 3.6 3 9 3.6 13 2.4Z"],
    ["biceps", "M28.6 41.2c-2.4 4-3.4 9.3-2.6 14.2 1.6.8 3.6.6 5-.4 1.3-4.2 1.4-9 .4-13.2-1-.8-1.9-1-2.8-.6Z"],
    ["forearms", "M26 57.5c-2.2 4.8-3.6 10.5-3.6 16.5 1 .6 2.4.7 3.4.2 1.8-5 3.6-10.5 4.4-16.2-1.4-.9-2.9-1-4.2-.5Z"],
    ["", "M22.4 75.6c-1.6 1.4-2.4 4-1.6 6.6 1.8.6 3.4 0 4-1.6.4-1.8.2-3.6-.6-5Z"],
    ["abs", "M44 48.4h5.6v28.4h-3.2c-1.7-.6-2.4-2-2.4-3.7Z"],
    ["obliques", "M42.4 48.6c-3 2.2-4.6 6.6-4.4 12 .2 5.4 1.6 10.6 4.6 15.4l.9-.6c-.6-9-.9-18-1.1-26.8Z"],
    ["", "M42.4 76.6c1.6 3 4.4 4.8 7.6 5.4v5.4c-4-.4-7.3-2.4-9.2-5.6Z"],
    ["quads", "M40.4 82.6c-3.2 8-4.4 18.4-3.4 29.4.4 4.4 1.4 8.2 3 11.4h6.4c1.8-11.6 1.8-24.2-.4-35.6-1.8-1.6-3.8-3.4-5.6-5.2Z"],
    ["adductors", "M46.6 88.4c1.6 6.6 2.4 13.6 2.2 20.6l1.2.6V88.2c-1.2.4-2.3.4-3.4-.2Z"],
    ["", "M40.4 124.2h6.2c.6 2.4.4 4.8-.6 7h-5c-.9-2.2-1-4.6-.6-7Z"],
    ["shins", "M40.6 132.2c-1.6 9.2-1.4 20.4.8 31.4h2.6c1.6-10.4 2.3-21 1.9-31.4Z"],
    ["calves", "M40.4 133c-2.4 6.4-2.8 14.2-1.2 21 .6 1.8 1.4 2 1.8.4-.6-7.2-.8-14.4-.6-21.4Z"],
    ["", "M41.4 164.4c-1.6 1.6-2.4 3.8-2 5.6h7.2c.4-2 0-3.8-1.4-5.6Z"],
  ];
  const BODY_BACK = [
    ["", "M50 5a8.5 9.5 0 1 0 0.01 0Z"], ["", "M45.5 22h4.5v5h-4.5Z"],
    ["traps", "M50 24.4c-4.4.4-8.6 2.6-12.6 6l6.6 7.4L50 45Z"],
    ["shoulders", "M37.4 30.4c-5 .4-8.4 4-8.4 9.4 3-.4 6.2-2 8.2-4.6l1.8-3.4Z"],
    ["lats", "M43.6 38.4c-3.4 1.8-5.6 5.4-6 9.8.6 6 2.8 11.2 6.6 15.4l5.8 2.6V45.8Z"],
    ["triceps", "M28.8 41c-2.4 4-3.2 9.4-2.6 14.4 1.6.8 3.6.6 5-.4 1.4-4.4 1.4-9 .2-13.2-.9-.8-1.7-1-2.6-.8Z"],
    ["forearms", "M26 57.5c-2.2 4.8-3.6 10.5-3.6 16.5 1 .6 2.4.7 3.4.2 1.8-5 3.6-10.5 4.4-16.2-1.4-.9-2.9-1-4.2-.5Z"],
    ["", "M22.4 75.6c-1.6 1.4-2.4 4-1.6 6.6 1.8.6 3.4 0 4-1.6.4-1.8.2-3.6-.6-5Z"],
    ["lowerback", "M44.6 64.6 50 67v12h-5.4c-1.2-2-1.6-4-1.4-6.2Z"],
    ["", "M43 64c-1.6 4.4-2.2 9-1.6 13.6l2-.2c-.8-4.4-.6-8.8.6-12.8Z"],
    ["glutes", "M50 79.4c-4.4-.4-8.4.4-10.4 3-1.8 2.8-2 7.4-.6 11 2.6 3.2 7 4.2 11 3.2Z"],
    ["hamstrings", "M39.6 97.8c-2.4 8.4-2.8 17.4-1.2 25.6h8.4c1.6-8.8 1.6-17.6.2-26.2-2.4.6-5 .8-7.4.6Z"],
    ["adductors", "M47.6 97.4c.8 4.6 1.2 9.4 1 14l1.4.4V97.2Z"],
    ["", "M40.2 124h6.4c.4 2.2.2 4.4-.6 6.4h-5.2c-.8-2-1-4.2-.6-6.4Z"],
    ["calves", "M40.4 131.2c-2.8 5.2-3.4 12-1.8 18.4 1.2 4 3.4 6 5.2 5.6 1.6-.4 2.4-2.6 2.6-6.4.4-6-.2-12-1.4-17.6Z"],
    ["", "M41.4 156.4c-.6 2.8-.4 5.6.4 8h3c.6-2.6.6-5.4 0-8Z"],
    ["", "M41.4 164.4c-1.6 1.6-2.4 3.8-2 5.6h7.2c.4-2 0-3.8-1.4-5.6Z"],
  ];
  const HEAT = (f) => f <= 0 ? null : f < 0.25 ? 1 : f < 0.5 ? 2 : f < 0.8 ? 3 : 4;   // how worked, against the most-worked muscle
  function bodyView(shapes, sets, top, label) {
    const draw = (mirror) => shapes.map(([m, d]) => {
      const lv = m ? HEAT((sets[m] || 0) / top) : null;
      const tip = m ? `<title>${MUSCLE_NAME[m]}: ${sets[m] ? `${+sets[m].toFixed(1)} sets` : "not worked"}</title>` : "";
      return `<path d="${d}" class="${m ? `mu${lv ? ` h${lv}` : ""}` : "bd"}"${mirror ? ' transform="matrix(-1 0 0 1 100 0)"' : ""}>${tip}</path>`;
    }).join("");
    return `<figure><svg viewBox="16 2 68 172" role="img" aria-label="${label}">${draw(false)}${draw(true)}</svg><figcaption>${label}</figcaption></figure>`;
  }
  // the map and a short list of the most-worked muscles; nothing for a session without sets (a watch-only one)
  function muscleMap(sessions, title = "Muscles worked") {
    const sets = muscleSets(sessions), list = Object.entries(sets).filter(([, v]) => v >= 0.5).sort((a, b) => b[1] - a[1]);
    if (!list.length) return "";
    const top = list[0][1];
    return `<h4 class="r-h4">${title}</h4><div class="bodymap">${bodyView(BODY_FRONT, sets, top, "Front")}${bodyView(BODY_BACK, sets, top, "Back")}
      <ul class="bm-list">${list.slice(0, 6).map(([m, v]) => `<li><i class="h${HEAT(v / top)}"></i>${MUSCLE_NAME[m]}<span>${+v.toFixed(1)} sets</span></li>`).join("")}</ul></div>`;
  }

  function openSession(id) {
    const all = allSessions(), s = all.find((x) => String(x.id) === String(id));
    if (!s) return;
    const [k, kTxt] = sessionKind(s);
    // all-time best estimated 1-rep max per exercise before this session, to flag new records
    const before = {};
    for (const o of all) if (o.date < s.date) for (const e of o.exercises || []) for (const x of e.sets || []) if (working(x)) before[e.name] = Math.max(before[e.name] || 0, e1rm(x));
    const stat = (n, v) => (v ? `<div><span>${n}</span><b>${v}</b></div>` : "");
    const te = [s.te_aerobic && `Aerobic ${s.te_aerobic.toFixed(1)}`, s.te_anaerobic && `Anaerobic ${s.te_anaerobic.toFixed(1)}`].filter(Boolean).join(" · ");
    const zones = s.zones_s?.some(Boolean) ? (() => {
      const tot = s.zones_s.reduce((a, b) => a + b, 0);
      return `<h4 class="r-h4">Heart rate zones</h4><div class="zones" role="img" aria-label="Time in heart rate zones">${s.zones_s.map((v, i) => v ? `<i class="z${i + 1}" style="flex:${v}" title="Zone ${i + 1}: ${mins(v)}"></i>` : "").join("")}</div>
        <div class="z-legend">${s.zones_s.map((v, i) => `<span><i class="z${i + 1}"></i>Z${i + 1} ${v ? mins(v) : "–"}</span>`).join("")}</div>`;
    })() : "";
    const exHtml = (s.exercises || []).map((e) => {
      const ws = e.sets.filter(working), best = Math.max(0, ...ws.map(e1rm));
      const pr = best && before[e.name] != null && best > before[e.name] + 0.01;
      const first = best && before[e.name] == null;
      const supTag = e.superset != null ? `<span class="pill">Superset ${String.fromCharCode(65 + (+e.superset % 26))}</span>` : "";
      let shown = false;            // the estimated max goes on the set it came from
      const rows = e.sets.map((x, i) => {
        const what = isCardio(e) ? [x.km && `${state.unit === "km" ? x.km.toFixed(2) + " km" : (x.km / 1.609344).toFixed(2) + " mi"}`, x.s && fmtDur(x.s)].filter(Boolean).join(" · ")
          : x.kg ? `${+wt(x.kg).toFixed(1)} ${wUnit()} × ${x.reps ?? "–"}` : x.reps ? `${x.reps} reps` : x.s ? fmtDur(x.s) : "–";
        return `<li class="${working(x) ? "" : "wu"}"><span class="sn">${working(x) ? i + 1 : "W"}</span><span>${what}</span>${best && e1rm(x) === best && !shown && (shown = true) ? `<small>≈${wtTxt(best)} 1-rep max</small>` : ""}${x.rpe ? `<small>RPE ${x.rpe}</small>` : ""}</li>`;
      }).join("");
      return `<li class="ex"><div class="ex-h"><b>${escapeHtml(e.name)}</b><span class="pill">${escapeHtml(e.group)}</span>${supTag}
          ${pr ? '<span class="pill t-race">New best</span>' : first ? '<span class="pill">First time</span>' : ""}</div>
        ${e.notes ? `<p class="r-desc">${escapeHtml(e.notes)}</p>` : ""}<ol class="sets">${rows}</ol></li>`;
    }).join("");
    const prompts = [];
    if (!s.hevy && s.garmin_id) prompts.push(`No Hevy workout matches this watch session. If you logged it in Hevy, export again and upload it on the Strength page to see the sets here.`);
    else if (!s.hevy) prompts.push(`This is the copy Hevy posted to Garmin Connect: it has the time but no sets or heart rate. Upload a newer Hevy export on the Strength page to see the sets.`);
    else if (!s.garmin_id) prompts.push(`No heart rate for this one: start a <b>Strength</b> activity on your watch alongside Hevy next time and it'll be matched automatically.`);
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><div class="hint">${dfmt(s.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${s.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</div>
        <h3 id="wkt-title">${s.label}</h3><div class="pills"><span class="pill k-${k}">${kTxt}</span></div></div>
        <div class="w-acts">${shareBtn}<button class="close" id="wkt-close" aria-label="Close">✕</button></div></div>
      ${s.description ? `<p class="r-desc">${escapeHtml(s.description)}</p>` : ""}
      <div class="w-stats r-stats">
        ${stat("Time", mins(s.duration_s))}${stat("Exercises", s.exercises?.length)}${stat("Sets", s.sets)}${stat("Volume", s.volume_kg && volTxt(s.volume_kg))}
        ${stat("Avg HR", s.avg_hr && `${Math.round(s.avg_hr)} bpm`)}${stat("Max HR", s.max_hr && `${Math.round(s.max_hr)} bpm`)}
        ${stat("Calories", s.calories && Math.round(s.calories))}${stat("Training effect", te)}
      </div>
      ${prompts.map((p) => `<div class="allout s-prompt">${p}</div>`).join("")}
      ${mediaSection(`gym:${s.id}`)}
      ${muscleMap([s])}
      ${zones}
      ${exHtml ? `<h4 class="r-h4">Exercises</h4><ol class="exs">${exHtml}</ol>` : ""}
      ${sessionActions(s)}
      <p class="foot">${[s.hevy && (s.source === "app" ? "Sets logged in Run Log" : "Sets from Hevy"), s.garmin_id && `heart rate from your watch (${garminLink(s.garmin_id, "open in Garmin Connect ↗")})`,
        s.hevy_garmin_id && `Hevy's own copy in Garmin is ${garminLink(s.hevy_garmin_id, "here ↗")} (it has no heart rate)`].filter(Boolean).join(" · ").replace(/^./, (c) => c.toUpperCase())}${
        s.volume_kg ? ". Volume is weight × reps over working sets, with the weight as you logged it (both dumbbells, when you log the pair)" : ""}.${
        Object.keys(before).length || (s.exercises || []).some((e) => e.sets.some(e1rm)) ? " ≈ is an estimated 1-rep max (Epley, sets of 12 reps or fewer)." : ""}</p>`;
    $("#wkt-body").dataset.sid = s.id;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = closeWorkout; $("#wkt-close").focus();
    $("#wkt-share").onclick = () => openShare("gym", s);
  }

  const sessionOpen = (e) => {
    const tr = e.target.closest("tr[data-sid]"); if (!tr || e.target.closest("a")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = tr; openSession(tr.dataset.sid);
  };
  $("#s-table tbody").addEventListener("click", sessionOpen);
  const sFeedOpen = (e) => {
    const c = e.target.closest(".fc[data-sid]"); if (!c) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = c; openSession(c.dataset.sid);
  };
  $("#s-feed").addEventListener("click", sFeedOpen);
  $("#s-feed").addEventListener("keydown", sFeedOpen);
  $("#s-glide").addEventListener("scroll", () => glideDots($("#s-glide"), $("#s-dots")), { passive: true });
  $("#s-table tbody").addEventListener("keydown", sessionOpen);
  $("#s-ex").addEventListener("change", (e) => { state.exercise = e.target.value; renderStrength(); });
  const prPick = (e) => {
    const tr = e.target.closest("tr[data-ex]"); if (!tr) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.exercise = tr.dataset.ex; renderStrength();
    $("#s-prog").scrollIntoView({ behavior: "smooth", block: "center" });
  };
  $("#s-prs").addEventListener("click", prPick);
  $("#s-prs").addEventListener("keydown", prPick);
  document.addEventListener("change", async (e) => {      // the upload button on the Hevy card, or the carousel's
    if (!e.target.matches?.(".s-file")) return;
    const f = e.target.files[0]; if (!f) return;
    const lbls = document.querySelectorAll(".s-upload"); lbls.forEach((l) => l.classList.add("busy"));
    try {
      const fd = new FormData(); fd.append("file", f);
      const res = await fetch("/api/hevy/import", { method: "POST", body: fd });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || res.statusText);
      await load("/api/runs");
      alert(`Imported ${plural(body.workouts, "Hevy workout")}${body.from ? ` (${dfmt(parseDate(body.from), { day: "numeric", month: "short", year: "numeric" })} to ${dfmt(parseDate(body.to), { day: "numeric", month: "short", year: "numeric" })})` : ""}.${body.skipped ? ` Skipped ${body.skipped} row${body.skipped === 1 ? "" : "s"} it couldn't read.` : ""}`);
    } catch (err) {
      alert(`Couldn't import that file: ${err.message}`);
    } finally { document.querySelectorAll(".s-upload").forEach((l) => l.classList.remove("busy")); e.target.value = ""; }
  });

  // ---------- offline: edits kept on this device, re-synced later, conflicts sorted out per run ----------
  // While the Pi can't be reached, edits go into an "outbox" in this browser and show straight away. When it's back,
  // each queued run edit is checked against the server's values now: a field nobody else touched is sent; a field
  // that was also changed elsewhere (another device, a Strava import) is a conflict, and you choose what to keep.
  const OUTBOX_KEY = "runlog-outbox", DEMO_SAVED = "runlog-demo-saved";
  const isDemo = () => state.data?.source === "demo";
  const readList = (store, k) => { try { return JSON.parse(store.getItem(k) || "[]"); } catch { return []; } };
  let outbox = readList(localStorage, OUTBOX_KEY);
  const saveOutbox = () => { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); renderOffline(); };
  const isOff = () => !!(state.offline || state.pretendOffline);
  const enc = encodeURIComponent;
  const FIELD_NAME = { title: "Title", description: "Description", tags: "Tags", shoe: "Shoe", all_out: "All-out effort" };
  const runValues = (r) => ({ title: r.title || r.name || "", description: (r.description || "").trim(),
    tags: (r.tags || []).slice().sort(), shoe: r.shoe || "", all_out: !!r.all_out });
  const norm = (f, v) => (f === "tags" ? (v || []).slice().sort().join(",") : f === "all_out" ? String(!!v) : String(v ?? "").trim());
  const same = (f, a, b) => norm(f, a) === norm(f, b);
  class Offline extends Error {}

  // Put queued (and, in the demo, "saved") edits on top of whatever data was loaded.
  function overlay(data, withOutbox = true) {
    if (!data?.runs) return data;
    if (withOutbox) for (const it of outbox) if (it.kind === "gym" && it.op.endsWith("workout")) sessionLocal(data, it.op, it.body);   // logged offline
    const demoSaved = data.source === "demo" ? readList(sessionStorage, DEMO_SAVED) : [];
    const byId = new Map([...data.runs, ...(data.walks || [])].map((r) => [String(r.id), r]));
    for (const it of [...demoSaved, ...(withOutbox ? outbox : [])]) {
      if (it.kind !== "run" && it.kind !== "reviewed") continue;
      data.new_runs = (data.new_runs || []).filter((n) => n.id !== String(it.run));   // saving counts as reviewed
      const r = byId.get(String(it.run));
      if (it.kind !== "run" || !r) continue;
      const c = it.changes;
      if ("title" in c) r.title = c.title || null;
      if ("description" in c) r.description = c.description;
      if ("tags" in c) { r.tags = c.tags; r.tags_source = "you"; }
      if ("shoe" in c) { r.shoe = c.shoe || null; r.shoe_source = "you"; }
      if ("all_out" in c) { r.all_out = c.all_out; r.all_out_source = "you"; }
      if (outbox.includes(it)) r.pending = it.conflict ? "conflict" : "queued";
    }
    return data;
  }
  function applySkips() {
    for (const it of outbox) if (it.kind === "skip") state.skipped?.[it.skip ? "add" : "delete"](`${it.date}|${it.name}`);
  }

  function queue(item) {
    if (item.kind === "run") {
      const old = outbox.find((x) => x.kind === "run" && x.run === item.run && !x.conflict);
      if (old) {                                    // one queued edit per run: keep the oldest "before", the newest "after"
        for (const [f, v] of Object.entries(item.changes)) { if (!(f in old.base)) old.base[f] = item.base[f]; old.changes[f] = v; }
        for (const f of Object.keys(old.changes)) if (same(f, old.changes[f], old.base[f])) { delete old.changes[f]; delete old.base[f]; }
        if (!Object.keys(old.changes).length) outbox = outbox.filter((x) => x !== old);
        return saveOutbox();
      }
    }
    if (item.kind === "skip") outbox = outbox.filter((x) => !(x.kind === "skip" && x.date === item.date && x.name === item.name));
    if (item.kind === "reviewed" && outbox.some((x) => x.kind === "reviewed" && x.run === item.run)) return;
    outbox.push({ ...item, at: new Date().toISOString() });
    saveOutbox();
  }

  async function post(url, body) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new Offline(); }
    if ([502, 503, 504].includes(res.status)) throw new Offline();
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || res.statusText);
    return out;
  }
  async function send(item) {
    if (isDemo()) {                                 // the demo has no server to save to: keep it for this browser tab
      const list = readList(sessionStorage, DEMO_SAVED); list.push(item);
      sessionStorage.setItem(DEMO_SAVED, JSON.stringify(list));
      return {};
    }
    if (item.kind === "run") {
      const { all_out, ...notes } = item.changes;
      if (Object.keys(notes).length) await post(`/api/runs/${enc(item.run)}/notes`, notes);
      if ("all_out" in item.changes) await post(`/api/runs/${enc(item.run)}/all-out`, { value: all_out });
      return {};
    }
    if (item.kind === "reviewed") return post(`/api/runs/${enc(item.run)}/reviewed`);
    if (item.kind === "skip") return post("/api/plan/skip", { date: item.date, name: item.name, skip: item.skip });
    if (item.kind === "badge") return post("/api/badges", { changes: item.changes });
    if (item.kind === "gym") return post(`/api/gym/${enc(item.op)}`, item.body);
  }
  // Save an edit: to the server if it can be reached, otherwise queued here. Real errors (bad input) still throw.
  async function saveEdit(item) {
    if (!isOff()) {
      try { return { how: "saved", body: await send(item) }; } catch (e) { if (!(e instanceof Offline)) throw e; state.offline ||= true; }
    }
    queue(item);
    return { how: "queued" };
  }
  // after a queued edit there's nothing to fetch: redraw from what's in memory
  const showQueued = () => { overlay(state.data); applySkips(); render(); };

  // Send what's queued. Run edits are compared with the server's values now, field by field.
  let flushing = false;
  async function flush() {
    flushMedia();
    if (flushing || isOff() || !outbox.some((x) => !x.conflict)) return;
    flushing = true;
    let failed = [];
    try {
      const res = await fetch("/api/runs");
      if (!res.ok || res.headers.get("x-offline")) return;
      const fresh = await res.json();
      if (fresh.source === "demo") overlay(fresh, false);      // the demo's "server" is what was saved in this tab
      const now = new Map([...fresh.runs, ...(fresh.walks || [])].map((r) => [String(r.id), runValues(r)]));
      for (const it of outbox.filter((x) => !x.conflict)) {
        try {
          if (it.kind !== "run") { await send(it); outbox = outbox.filter((x) => x !== it); continue; }
          const cur = now.get(String(it.run));
          if (!cur) { outbox = outbox.filter((x) => x !== it); continue; }      // the run's gone
          const go = {}, clash = {};
          for (const [f, v] of Object.entries(it.changes)) {
            if (same(f, cur[f], v)) continue;                                     // already like that
            if (same(f, cur[f], it.base[f])) go[f] = v;                           // untouched elsewhere: yours goes in
            else clash[f] = { phone: v, server: cur[f], base: it.base[f] };       // changed in both places
          }
          if (Object.keys(go).length) await send({ ...it, changes: go });
          if (Object.keys(clash).length) {
            it.conflict = clash; it.synced = Object.keys(go);
            for (const f of Object.keys(it.changes)) if (!(f in clash)) { delete it.changes[f]; delete it.base[f]; }
          } else outbox = outbox.filter((x) => x !== it);
        } catch (e) {
          if (e instanceof Offline) break;
          failed.push(e.message); outbox = outbox.filter((x) => x !== it);
        }
      }
    } finally {
      flushing = false;
      saveOutbox();
    }
    await load("/api/runs");
    loadPlan(); loadPred(); loadPathsAgain();
    if (failed.length) alert(`Some changes made offline couldn't be saved: ${failed.join("; ")}`);
  }

  // ---------- conflicts ----------
  const conflicts = () => outbox.filter((x) => x.conflict);
  const valueHtml = (f, v) => {
    if (f === "tags") return v?.length ? v.map((t) => `<span class="pill t-${escapeHtml(t)}">${escapeHtml(tagLabel(t))}</span>`).join(" ") : '<span class="muted">No tags</span>';
    if (f === "shoe") return v ? escapeHtml(shoeName(v)) : '<span class="muted">No shoe</span>';
    if (f === "all_out") return v ? "Yes" : "No";
    return v ? `<span class="cf-text">${escapeHtml(v)}</span>` : '<span class="muted">(empty)</span>';
  };
  // Both versions combined, where that makes sense; otherwise this phone's (the newer edit, most likely).
  const combine = (f, a, b) => (f === "tags" ? [...new Set([...(a || []), ...(b || [])])].sort()
    : f === "description" ? (!a ? b : !b ? a : a.includes(b) ? a : b.includes(a) ? b : `${a}\n\n${b}`) : a);
  const canCombine = (f, c) => (f === "tags" || f === "description") && !same(f, combine(f, c.phone, c.server), c.phone) && !same(f, combine(f, c.phone, c.server), c.server);

  function maybeShowConflict() {
    if (!$("#wkt").hidden) return true;
    state.conflictsLater ||= new Set();
    const list = conflicts().filter((x) => !state.conflictsLater.has(x.run) && findAct(x.run));
    if (!list.length) return false;
    openConflict(list[0], list.length);
    return true;
  }

  function openConflict(it, left = 1) {
    const r = findAct(it.run);
    const fields = Object.keys(it.conflict);
    state.conflictId = it.run;
    // Each field starts merged: both sets of tags, both descriptions; otherwise this device's (the newer edit, most
    // likely). A switch per field changes it.
    const choice = Object.fromEntries(fields.map((f) => [f, canCombine(f, it.conflict[f]) ? "merged" : "phone"]));
    const valueOf = (f) => { const c = it.conflict[f]; return choice[f] === "merged" ? combine(f, c.phone, c.server) : c[choice[f]]; };
    $("#wkt-body").innerHTML = `<div class="w-h"><div><div class="hint">Sync conflict${left > 1 ? ` · ${left - 1} more after this` : ""} · ${dfmt(r.date, { weekday: "long", day: "numeric", month: "long" })}</div>
        <h3 id="wkt-title">${r.label}</h3></div><button class="close" id="wkt-close" aria-label="Decide later">✕</button></div>
      <p class="cf-why">You changed this run on this device while offline, and it was also changed somewhere else since
        (another device, or a Strava import). ${fields.length === 1 ? `<b>${FIELD_NAME[fields[0]]}</b> was` : `<b>${fields.map((f) => FIELD_NAME[f]).join(", ")}</b> were`} different in each,
        so here's a merged version to check.
        ${it.synced?.length ? `Your other changes (${it.synced.map((f) => FIELD_NAME[f].toLowerCase()).join(", ")}) have already synced.` : ""}</p>
      <ul class="cf-auto">${fields.map((f) => {
        const both = choice[f] === "merged";
        return `<li data-f="${f}"><div class="cf-auto-h"><b>${FIELD_NAME[f]}</b><span class="hint">${both ? "combined both" : "kept this device's"}</span>
          <div class="seg cf-seg" role="group" aria-label="${FIELD_NAME[f]}">
            ${both ? '<button data-k="merged" class="on">Both</button>' : ""}<button data-k="phone"${both ? "" : ' class="on"'}>This device</button><button data-k="server">Elsewhere</button></div></div>
          <div class="cf-val">${valueHtml(f, valueOf(f))}</div></li>`;
      }).join("")}</ul>
      <div class="r-actions"><button class="sync" id="cf-ok">Looks good</button></div>`;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = () => closeWorkout(); $("#wkt-close").focus();
    $("#wkt-body").querySelectorAll(".cf-seg").forEach((g) => g.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      const li = g.closest("li"), f = li.dataset.f;
      choice[f] = b.dataset.k;
      g.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      li.querySelector(".cf-val").innerHTML = valueHtml(f, valueOf(f));
      li.querySelector(".hint").textContent = { merged: "combined both", phone: "kept this device's", server: "kept the other version" }[choice[f]];
    });
    $("#cf-ok").onclick = () => resolveConflict(it, Object.fromEntries(fields.map((f) => [f, valueOf(f)])));
  }
  // Save the chosen values (compared with the server's, so choosing "Elsewhere" sends nothing).
  async function resolveConflict(it, final) {
    const changes = {}, base = {};
    for (const [f, v] of Object.entries(final)) {
      const server = f in it.conflict ? it.conflict[f].server : undefined;
      if (f in it.conflict ? !same(f, v, server) : true) { changes[f] = v; base[f] = server ?? v; }
    }
    outbox = outbox.filter((x) => x !== it);
    saveOutbox();
    closeWorkout(true);
    if (Object.keys(changes).length) {
      try {
        const { how } = await saveEdit({ kind: "run", run: it.run, base, changes });
        if (how === "queued") { showQueued(); return; }
      } catch (e) { alert(`Couldn't save: ${e.message}`); }
    }
    await load("/api/runs");
    if ("tags" in changes || "all_out" in changes) loadPred();
  }

  // ---------- offline banner, and controls that need the server ----------
  function renderOffline() {
    const box = $("#offline"); if (!box) return;
    const off = isOff(), waiting = outbox.filter((x) => !x.conflict).length, clash = conflicts().length;
    document.body.classList.toggle("is-offline", off);
    const saved = typeof state.offline === "string" ? new Date(state.offline) : null;
    const bits = [];
    if (off) bits.push(`<b>Offline</b>${state.pretendOffline ? " (pretend)" : ""} · showing what was saved on this device${saved && !isNaN(saved) ? ` at ${saved.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}. Edits are kept here and sync when you're back.`);
    else if (state.connecting && state.data) bits.push("<b>Connecting…</b> showing what was saved on this device for now");
    const photos = state.mediaQueue?.length || 0;
    if (waiting || photos) bits.push(`${[waiting && plural(waiting, "change"), photos && plural(photos, "photo")].filter(Boolean).join(" and ")} waiting to sync${off ? "" : ` <button class="linkish" id="off-sync">Sync now</button>`}`);
    if (state.offline && !state.pretendOffline) bits.push(`<button class="linkish" id="off-retry">Try again</button>`);
    if (clash) bits.push(`${clash === 1 ? "1 run was" : `${clash} runs were`} changed in two places <button class="linkish" id="off-fix">Sort it out</button>`);
    box.innerHTML = bits.join(" · ");
    box.hidden = !bits.length;
    if ($("#off-sync")) $("#off-sync").onclick = () => flush();
    if ($("#off-retry")) $("#off-retry").onclick = () => load("/api/runs");
    if ($("#off-fix")) $("#off-fix").onclick = () => { state.conflictsLater = new Set(); maybeShowConflict(); };
    if ($("#demo-off")) $("#demo-off").checked = !!state.pretendOffline;
  }
  // the phone can be online while the Pi isn't: while the page is open, check again after 3 s, then 6, 12, 24 and every 30
  function retrySoon() {
    clearTimeout(retrySoon.timer);
    if (!state.offline) { retrySoon.tries = 0; return; }
    retrySoon.timer = setTimeout(() => {
      if (state.pretendOffline || document.hidden) return retrySoon();
      retrySoon.tries = (retrySoon.tries || 0) + 1;
      load("/api/runs", null, true);
    }, Math.min(30000, 3000 * 2 ** (retrySoon.tries || 0)));
  }
  addEventListener("online", () => load("/api/runs"));
  // a phone waking up can say it's offline for a moment: only believe it if it lasts
  addEventListener("offline", () => setTimeout(() => { if (!navigator.onLine) { state.offline ||= true; renderOffline(); retrySoon(); } }, 2500));
  // Sign out also forgets this device's saved copy (after a warning if edits haven't synced).
  document.querySelector("form[action='/logout']")?.addEventListener("submit", (e) => {
    if (outbox.length && !confirm(`${plural(outbox.length, "change")} made offline haven't synced yet and will be lost if you sign out. Sign out anyway?`)) { e.preventDefault(); return; }
    localStorage.removeItem(OUTBOX_KEY);
    navigator.serviceWorker?.controller?.postMessage("clear");
  });

  // ---------- demo: try offline mode and the conflict screens without a server ----------
  function demoConflict() {
    const r = allRuns().filter((x) => !noPace(x)).at(-1);
    const sh = shoes().filter((s) => !s.retired);
    const cur = runValues(r);
    const conflict = {
      title: { phone: "Tempo in the rain", server: "Lunchtime tempo", base: cur.title },
      description: { phone: "Legs heavy after Monday's gym session. Last rep felt strong though.", server: "Windy on the seafront.", base: cur.description },
      tags: { phone: ["workout"], server: ["long_run"], base: cur.tags },
      ...(sh.length > 1 ? { shoe: { phone: sh[0].id, server: sh[1].id, base: cur.shoe } } : {}),
    };
    outbox = outbox.filter((x) => !(x.kind === "run" && x.run === String(r.id)));
    // the other device's version becomes the demo "server", so choosing it shows it
    const saved = readList(sessionStorage, DEMO_SAVED);
    saved.push({ kind: "run", run: String(r.id), changes: Object.fromEntries(Object.entries(conflict).map(([f, c]) => [f, c.server])) });
    sessionStorage.setItem(DEMO_SAVED, JSON.stringify(saved));
    outbox.push({ kind: "run", run: String(r.id), base: Object.fromEntries(Object.entries(conflict).map(([f, c]) => [f, c.base])),
      changes: Object.fromEntries(Object.entries(conflict).map(([f, c]) => [f, c.phone])), conflict, synced: [], at: new Date().toISOString() });
    saveOutbox();
    if (!$("#wkt").hidden) closeWorkout(true);
    state.conflictsLater = new Set();
    showQueued();
    maybeShowConflict();
  }
  if ($("#demo-conflict") && $("#demo-off")) {
    $("#demo-conflict").onclick = demoConflict;
    $("#demo-off").addEventListener("change", (e) => {
      state.pretendOffline = e.target.checked;
      renderOffline();
      if (!e.target.checked) flush();
    });
  }

  // ---------- offline support: register the service worker ----------
  if ("serviceWorker" in navigator && isSecureContext) {
    navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then((reg) => {
      if (navigator.serviceWorker.controller) return;   // already looking after this page
      // first visit: save what this page has already loaded, so it can open offline next time
      const files = [...document.querySelectorAll("link[href], script[src]")].map((n) => n.href || n.src)
        .filter((u) => new URL(u).origin === location.origin);
      reg.active?.postMessage({ cache: ["/", ...files, "/api/runs", "/api/plan", "/api/predictions"] });
    }).catch(() => {});
  }

  // ---------- Workout: your routines, and logging a gym workout set by set, the way Hevy does ----------
  // Routines live on the Pi (gym.py). A workout in progress is kept on this phone (localStorage) after every change,
  // so closing the app or losing signal in the gym loses nothing; it goes to the Pi when you finish (or, offline, from
  // the outbox once you're back). Logged workouts then show on Strength with your Hevy ones.
  const GYM_LIVE = "runlog-gym-live";
  const SET_LABEL = { warmup: "W", drop: "D", failure: "F" };
  const SET_NAME = { normal: "Normal", warmup: "Warm-up", drop: "Drop set", failure: "Failure" };
  const KIND_COLS = { weight: ["kg", "reps"], reps: ["reps"], time: ["s"], cardio: ["km", "s"] };
  const KIND_NAME = { weight: "Weight and reps", reps: "Bodyweight reps", time: "Duration", cardio: "Distance and duration" };
  const REST_CHOICES = [0, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300];
  const GROUP_HUE = { Chest: 8, Back: 210, Shoulders: 265, Arms: 300, Quads: 28, "Hamstrings & glutes": 340, Calves: 160, Core: 48, Cardio: 190, Other: 0 };
  const p2 = (n) => String(n).padStart(2, "0");
  const isoLocal = (d) => `${dayKey(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h}:${p2(m)}:${p2(s % 60)}` : `${m}:${p2(s % 60)}`; };
  const restTxt = (s) => (!s ? "Off" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}min${s % 60 ? ` ${s % 60}s` : ""}`);
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const newId = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const exInfo = (name) => state.gym?.exercises.find((e) => e.name.toLowerCase() === name.toLowerCase())
    || { name, group: "Other", kind: "weight" };
  const avatar = (group) => `<span class="gx-av" style="--h:${GROUP_HUE[group] ?? 0}" aria-hidden="true">${escapeHtml((group || "?")[0])}</span>`;

  // a value as shown in a box, and back: weights and distances in your units, times as m:ss
  function showVal(c, v) {
    if (v == null || v === "") return "";
    if (c === "kg") return String(+wt(v).toFixed(2));
    if (c === "km") return String(+(state.unit === "km" ? v : v / 1.609344).toFixed(2));
    if (c === "s") return clock(v);
    return String(+(+v).toFixed(2));
  }
  function readVal(c, str) {
    str = String(str ?? "").trim().replace(",", ".");
    if (!str) return null;
    if (c === "s") {
      const parts = str.split(":").map(Number);
      if (parts.some((x) => !Number.isFinite(x) || x < 0)) return null;
      return parts.reduce((t, x) => t * 60 + x, 0);
    }
    const v = Number(str);
    if (!Number.isFinite(v) || v < 0) return null;
    return c === "kg" ? v / (state.unit === "km" ? 1 : LB) : c === "km" ? (state.unit === "km" ? v : v * 1.609344) : c === "reps" ? Math.round(v) : v;
  }
  const colHead = (c) => (c === "kg" ? wUnit() : c === "km" ? state.unit : c === "reps" ? "Reps" : "Time");
  const setTxt = (x, kind) => {
    const k = kind || (x.km ? "cardio" : x.kg ? "weight" : x.reps ? "reps" : "time");
    if (k === "weight") return x.kg != null || x.reps != null ? `${showVal("kg", x.kg) || 0}${wUnit()} × ${x.reps ?? "–"}` : "";
    if (k === "reps") return x.reps != null ? `${x.reps} reps` : "";
    if (k === "time") return x.s ? clock(x.s) : "";
    return [x.km && `${showVal("km", x.km)}${state.unit}`, x.s && clock(x.s)].filter(Boolean).join(" · ");
  };
  // has the set got what it needs to count as done?
  const setFilled = (x, kind) => (kind === "weight" || kind === "reps" ? x.reps > 0 : kind === "time" ? x.s > 0 : x.s > 0 || x.km > 0);

  // the last time you did an exercise (any session, Hevy's or logged here): its sets
  function lastSets(name, notId) {
    const all = allSessions();
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].id === notId) continue;
      const e = (all[i].exercises || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (e?.sets?.length) return e.sets;
    }
    return [];
  }

  // ----- progress nudges: when every working set hit its reps last time, a little more weight this time -----
  const KB_KG = [4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 44, 48];
  const equipOf = (name) => (/\(([^)]+)\)\s*$/.exec(name)?.[1] || "").toLowerCase();
  // one dumbbell or two: single-arm and single-leg moves, goblet squats and pullovers hold one; your setting wins
  const ONE_DB = /single[- ]?(arm|leg)|one[- ]?(arm|leg)|unilateral|goblet|pullover|\b1[- ]?arm\b/i;
  const dumbbells = (name) => state.gym?.dumbbells?.[name.toLowerCase()] || (ONE_DB.test(name) ? 1 : 2);
  // how much more, in your units: dumbbells 2 kg (5 lb) each, so 4 kg on a two-dumbbell move as you log the pair;
  // kettlebells the next common size; anything else 2.5 kg (5 lb). Assisted machines (lighter is harder), bands and
  // bodyweight get none.
  function nextWeight(name, kg) {
    const eq = equipOf(name), lb = wUnit() === "lb";
    if (!kg || /assist|band|bodyweight/.test(eq) || /assisted/i.test(name)) return null;
    if (eq === "kettlebell") { const n = KB_KG.find((k) => k > kg + 0.01); return n ? { kg: n, step: `${+wt(n - kg).toFixed(1)} ${wUnit()}` } : null; }
    const per = eq === "dumbbell" ? (lb ? 5 : 2) * dumbbells(name) : lb ? 5 : 2.5;
    const shown = Math.round((wt(kg) + per) * 2) / 2;
    return { kg: lb ? shown / LB : shown, step: `${per} ${wUnit()}${eq === "dumbbell" ? (dumbbells(name) === 2 ? ", 2 dumbbells" : ", 1 dumbbell") : ""}` };
  }
  // double progression: stay at a weight until every working set gets its target reps, then go up. The target is
  // the routine's reps, or the reps you were getting before you last went up (so 28 kg × 8 after 24 kg × 10 aims
  // for 10 at 28 kg, not 8). Returns last time's sets as this time's hints: up a step ({up: true}), or the same
  // weight with the target reps ({aim: reps}); null with nothing to go on.
  function nudge(name, notId, targets = []) {
    const isWork = (x) => (x.type || "normal") === "normal";
    // each session's top working weight and the reps of its first set at it, newest first
    const hist = [];
    for (const ss of allSessions().slice().reverse()) {
      if (ss.id === notId) continue;
      const e = (ss.exercises || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
      const work = (e?.sets || []).filter((x) => isWork(x) && x.kg > 0 && x.reps > 0); if (!work.length) continue;
      const top = Math.max(...work.map((x) => x.kg));
      hist.push({ top, reps: work.find((x) => Math.abs(x.kg - top) < 0.01).reps });
    }
    const prev = lastSets(name, notId), work = prev.filter(isWork);
    if (!hist.length || !work.length || work.some((x) => !(x.kg > 0) || !(x.reps > 0))) return null;
    const top = Math.max(...work.map((x) => x.kg)), atTop = (x) => isWork(x) && Math.abs(x.kg - top) < 0.01;
    let target = work.find(atTop).reps, k = 1;
    while (k < hist.length && Math.abs(hist[k].top - top) < 0.01) k++;          // back past the sessions at this weight
    if (k < hist.length && hist[k].top < top) target = Math.max(target, hist[k].reps);   // to the one before you went up
    const goal = (j) => Math.max(targets[j] || 0, target);
    const hit = !prev.some((x) => x.type === "failure") && prev.every((x, j) => !atTop(x) || x.reps >= goal(j));
    const up = hit && nextWeight(name, top);
    if (up) { const diff = up.kg - top; return { up: true, step: up.step, sets: prev.map((x) => (isWork(x) ? { ...x, kg: x.kg + diff, up: true } : x)) }; }
    if (hit) return null;                                                        // nothing to step up to (bands, bodyweight…)
    return { up: false, sets: prev.map((x, j) => (atTop(x) ? { ...x, reps: Math.max(x.reps, goal(j)), aim: goal(j) } : x)) };
  }

  // ----- data -----
  const loadGym = () => fetch("/api/gym").then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
    .then((b) => { state.gym = b; for (const it of outbox) if (it.kind === "gym") gymLocal(it.op, it.body, false); render(); })
    .catch(() => { state.gym ||= { routines: [], exercises: [], groups: [] }; render(); });

  // a change shows here straight away; it's sent to the Pi, or queued until it can be
  function gymLocal(op, body, withSessions = true) {
    const g = state.gym; if (!g) return;
    if (op === "save-routine") { const i = g.routines.findIndex((r) => r.id === body.id); if (i < 0) g.routines.push(body); else g.routines[i] = body; }
    if (op === "delete-routine") g.routines = g.routines.filter((r) => r.id !== body.id);
    if (op === "set-dumbbells") (g.dumbbells ||= {})[body.name.toLowerCase()] = body.n;
    if (op === "save-exercise") { g.exercises = g.exercises.filter((e) => e.name.toLowerCase() !== body.name.toLowerCase()); g.exercises.push(body); g.exercises.sort((a, b) => a.name.localeCompare(b.name)); }
    if (withSessions && (op === "save-workout" || op === "delete-workout")) sessionLocal(state.data, op, body);
  }
  function sessionLocal(data, op, w) {
    const st = data?.strength; if (!st) return;
    st.sessions = st.sessions.filter((s) => s.id !== w.id);
    if (op === "delete-workout") return;
    const ws = w.exercises.filter((e) => e.group !== "Cardio").flatMap((e) => e.sets).filter(working);
    st.sessions.push({ id: w.id, title: w.title, description: w.description, start: w.start.replace("T", " "), source: "app", hevy: true,
      routine_id: w.routine_id, duration_s: (parseDate(w.end) - parseDate(w.start)) / 1000, exercises: w.exercises,
      sets: ws.length, reps: ws.reduce((t, x) => t + (x.reps || 0), 0), volume_kg: ws.reduce((t, x) => t + (x.kg || 0) * (x.reps || 0), 0) });
    st.sessions.sort((a, b) => (a.start < b.start ? -1 : 1));
  }
  async function gymSave(op, body) {
    gymLocal(op, body);
    const { how } = await saveEdit({ kind: "gym", op, body });
    if (how === "queued") showQueued();
    else { loadGym(); if (op.endsWith("workout")) load("/api/runs"); }
    render();
    return how;
  }

  // ----- full-screen panels (on the web, a centred sheet), and a question with buttons -----
  function openPanel(cls = "") {
    const p = document.createElement("div");
    p.className = `gpanel ${cls}`;
    p.innerHTML = `<div class="gp-sheet" role="dialog" aria-modal="true"></div>`;
    document.body.append(p); document.body.classList.add("gym-open");
    return p;
  }
  function closePanel(p) {
    p?.remove();
    if (!document.querySelector(".gpanel")) document.body.classList.remove("gym-open");
    renderGymMini();
  }
  function choose(title, msg, options) {
    return new Promise((done) => {
      const p = openPanel("gchoose");
      p.firstElementChild.innerHTML = `<h3>${escapeHtml(title)}</h3>${msg ? `<p>${msg}</p>` : ""}
        <div class="gc-opts">${options.map((o, i) => `<button type="button" class="${o.danger ? "danger" : o.primary ? "primary" : ""}" data-i="${i}">${escapeHtml(o.label)}</button>`).join("")}
        <button type="button" class="cancel" data-i="-1">${options.length ? "Cancel" : "OK"}</button></div>`;
      p.addEventListener("click", (e) => {
        const b = e.target.closest("[data-i]");
        if (!b && e.target !== p) return;
        closePanel(p); done(b && +b.dataset.i >= 0 ? options[+b.dataset.i].value : null);
      });
    });
  }

  // ----- reordering exercises, as Hevy does: hold an exercise and every card folds to one line, drag it where it goes
  // and let go; or open it from an exercise's menu, drag by the handles and tap Done -----
  function reorderExercises(p, from = null, at = null) {
    const doc = p._doc, list = doc.exercises.slice();
    const sheet = openPanel("greorder");
    const ssIds = [...new Set(list.map((x) => x.superset).filter((v) => v != null))];
    const draw = () => {
      sheet.firstElementChild.innerHTML = `<header class="gp-top"><span></span><h3>Reorder exercises</h3><button type="button" class="gp-go" data-a="done">Done</button></header>
        <ol class="gro">${list.map((e, i) => `<li class="gro-row" data-i="${i}">${avatar(e.group)}<span class="gro-name">${escapeHtml(e.name)}${e.superset != null
          ? `<small>Superset ${String.fromCharCode(65 + (ssIds.indexOf(e.superset) % 26))}</small>` : ""}</span><span class="gro-grip" aria-hidden="true">≡</span></li>`).join("")}</ol>`;
    };
    draw();
    const ol = () => sheet.querySelector(".gro");
    const finish = () => {
      const moved = list.some((e, i) => e !== doc.exercises[i]);
      closePanel(sheet);
      if (moved) { doc.exercises = list; save(p); drawDoc(p); }
    };
    sheet.addEventListener("click", (e) => { if (e.target.closest('[data-a="done"]')) finish(); });
    let drag = null;
    const noScroll = (e) => { if (drag) e.preventDefault(); };
    window.addEventListener("touchmove", noScroll, { passive: false });
    const start = (i, y, once) => {
      const rows = [...ol().children], row = rows[i]; if (!row) return;
      const box = ol().getBoundingClientRect();
      drag = { i, to: i, y0: y, top0: ol().scrollTop, h: row.offsetHeight + parseFloat(getComputedStyle(ol()).rowGap || 0), rows, row, once, y, box };
      row.classList.add("lift"); ol().classList.add("dragging");
      navigator.vibrate?.(10);
      const scroll = () => {                      // near the top or bottom of the list, keep going that way
        if (!drag) return;
        const edge = 48, d = drag.y < box.top + edge ? -8 : drag.y > box.bottom - edge ? 8 : 0;
        if (d) { ol().scrollTop += d; move(drag.y); }
        drag.raf = requestAnimationFrame(scroll);
      };
      drag.raf = requestAnimationFrame(scroll);
    };
    const move = (y) => {
      if (!drag) return;
      drag.y = y;
      const dy = y - drag.y0 + ol().scrollTop - drag.top0;
      drag.to = Math.max(0, Math.min(list.length - 1, drag.i + Math.round(dy / drag.h)));
      drag.row.style.transform = `translateY(${dy}px)`;
      drag.rows.forEach((r, k) => {
        if (k === drag.i) return;
        const shift = drag.i < k && k <= drag.to ? -drag.h : drag.to <= k && k < drag.i ? drag.h : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const end = () => {
      if (!drag) return;
      cancelAnimationFrame(drag.raf);
      const { i, to, once } = drag; drag = null;
      list.splice(to, 0, list.splice(i, 1)[0]);
      if (once) { window.removeEventListener("touchmove", noScroll); finish(); return; }
      draw();
    };
    const onMove = (e) => { if (drag) move(e.clientY); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
    const stop = new MutationObserver(() => { if (!sheet.isConnected) {
      window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end); window.removeEventListener("touchmove", noScroll); stop.disconnect(); } });
    stop.observe(document.body, { childList: true });
    sheet.addEventListener("pointerdown", (e) => {
      const row = e.target.closest(".gro-row"); if (!row || e.button > 0) return;
      e.preventDefault(); start(+row.dataset.i, e.clientY, false);
    });
    // held on an exercise in the workout: carry on with the same finger
    if (from != null) requestAnimationFrame(() => {
      const row = ol().children[from];
      if (row && at != null) { row.scrollIntoView({ block: "nearest" }); start(from, at, true); }   // lifts where it is; moves as your finger does
    });
  }
  // hold an exercise's header for a moment to pick it up
  function holdToReorder(p) {
    let t = null, x0 = 0, y0 = 0, held = 0;
    const clear = () => { clearTimeout(t); t = null; };
    p.addEventListener("pointerdown", (e) => {
      const h = e.target.closest(".gx-h"); if (!h || e.target.closest(".gx-more") || e.button > 0 || p._doc.exercises.length < 2) return;
      x0 = e.clientX; y0 = e.clientY; held = 0;
      const i = +h.closest(".gx").dataset.i;
      t = setTimeout(() => { t = null; held = Date.now(); reorderExercises(p, i, y0); }, 400);
    });
    p.addEventListener("pointermove", (e) => { if (t && Math.hypot(e.clientX - x0, e.clientY - y0) > 8) clear(); });
    p.addEventListener("pointerup", () => { clear(); if (held) held = Date.now(); }); p.addEventListener("pointercancel", clear);
    // the tap that ends a hold isn't also a tap on the exercise's name
    p.addEventListener("click", (e) => { if (held && Date.now() - held < 400 && e.target.closest(".gx-name, .gx-av")) { e.stopPropagation(); e.preventDefault(); } held = 0; }, true);
    p.addEventListener("contextmenu", (e) => { if (e.target.closest(".gx-h")) e.preventDefault(); });
  }

  // ----- the Workout page: start a workout, your routines -----
  function routineLastDone(r) {
    const s = allSessions().filter((x) => x.routine_id === r.id || x.title === r.name).at(-1);
    if (!s) return "";
    const d = Math.round((new Date(dayKey(new Date()) + "T00:00") - new Date(dayKey(s.date) + "T00:00")) / 864e5);
    return d === 0 ? "today" : d === 1 ? "yesterday" : d < 14 ? `${d} days ago` : dfmt(s.date, { day: "numeric", month: "short" });
  }
  function renderWorkoutPage() {
    const host = $("#gym"); if (!host || host.offsetParent === null) return;
    if (!state.gym) { host.innerHTML = `<p class="empty">Loading your routines…</p>`; return; }
    const live = gymLive();
    host.innerHTML = `
      ${live ? `<button type="button" class="wk-live" data-a="resume"><span><b>Workout in progress</b><small>${escapeHtml(live.title || "Workout")} · <span class="gym-clock">${clock((Date.now() - live.start) / 1000)}</span></small></span><span class="go">Resume ›</span></button>` : ""}
      <h2 class="wk-h2">Quick start</h2>
      <button type="button" class="wk-empty" data-a="empty"><span aria-hidden="true">+</span> Start empty workout</button>
      <div class="wk-h"><h2 class="wk-h2">Routines <span>${state.gym.routines.length}</span></h2>
        <button type="button" class="linkish" data-a="new">+ New routine</button></div>
      <div class="wk-routines">${state.gym.routines.map((r) => {
        const ago = routineLastDone(r);
        return `<article class="wk-r" data-id="${escapeHtml(r.id)}" tabindex="0" role="button" aria-label="${escapeHtml(r.name)}">
          <div class="wk-r-h"><b>${escapeHtml(r.name)}</b><button type="button" class="gx-more" data-a="menu" aria-label="Options for ${escapeHtml(r.name)}">⋯</button></div>
          <p class="wk-r-ex">${escapeHtml(r.exercises.map((e) => e.name).join(", ") || "No exercises yet")}</p>
          <p class="hint">${plural(r.exercises.length, "exercise")}${ago ? ` · last done ${ago}` : ""}</p>
          <button type="button" class="sync wk-go" data-a="start">Start routine</button></article>`;
      }).join("") || `<p class="empty">No routines yet. Make one with <b>+ New routine</b>, or save any workout as one.</p>`}</div>`;
  }
  $("#gym").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]"), card = e.target.closest(".wk-r");
    const r = card && state.gym.routines.find((x) => x.id === card.dataset.id);
    const a = b?.dataset.a || (card ? "view" : null);
    if (a === "resume") openLogger();
    if (a === "empty") startWorkout(null);
    if (a === "new") openRoutine(null);
    if (a === "start") startWorkout(r);
    if (a === "view") viewRoutine(r);
    if (a === "menu") {
      const v = await choose(r.name, null, [{ label: "Edit routine", value: "edit" }, { label: "Duplicate", value: "dup" }, { label: "Delete routine", value: "del", danger: true }]);
      if (v === "edit") openRoutine(r);
      if (v === "dup") gymSave("save-routine", { ...copy(r), id: newId("r"), name: `${r.name} (copy)` });
      if (v === "del" && await choose(`Delete “${r.name}”?`, "Your workouts from it stay; only the routine goes.", [{ label: "Delete routine", value: true, danger: true }]))
        gymSave("delete-routine", { id: r.id });
    }
  });
  $("#gym").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches(".wk-r")) { e.preventDefault(); e.target.click(); } });

  // a routine's exercises and sets, with Start and Edit
  function viewRoutine(r) {
    const p = openPanel();
    p.firstElementChild.innerHTML = `<header class="gp-top"><button type="button" data-a="back">‹ Back</button><h3>${escapeHtml(r.name)}</h3><button type="button" data-a="edit">Edit</button></header>
      <div class="gp-body">${r.notes ? `<p class="r-desc">${escapeHtml(r.notes)}</p>` : ""}
        <button type="button" class="sync wk-go" data-a="start">Start routine</button>
        <ol class="rv-list">${r.exercises.map((e) => `<li>${avatar(e.group)}<div><b>${escapeHtml(e.name)}</b>
          <small>${plural(e.sets.length, "set")}${e.rest_s ? ` · rest ${restTxt(e.rest_s)}` : ""}</small>
          <span class="rv-sets">${e.sets.map((x) => `<i class="t-${x.type}">${SET_LABEL[x.type] || ""}${setTxt(x, e.kind) || "–"}</i>`).join("")}</span></div></li>`).join("")}</ol></div>`;
    p.addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a; if (!a) return;
      closePanel(p);
      if (a === "start") startWorkout(r);
      if (a === "edit") openRoutine(r);
    });
  }

  // ----- the editor: a routine, a workout in progress, or one you've finished -----
  // doc.mode: "routine" (sets are targets), "log" (tick sets off as you go), "edit" (a finished workout)
  function gymLive() { try { return JSON.parse(localStorage.getItem(GYM_LIVE)); } catch { return null; } }
  const keepLive = (doc) => localStorage.setItem(GYM_LIVE, JSON.stringify(doc));

  async function startWorkout(r) {
    if (gymLive()) {
      const v = await choose("You've a workout going", "Finish or discard it before starting another.", [{ label: "Resume it", value: "resume", primary: true }, { label: "Discard it and start this", value: "new", danger: true }]);
      if (v === "resume") return openLogger();
      if (v !== "new") return;
    }
    const now = new Date();
    const doc = { mode: "log", id: `gym-${dayKey(now).replace(/-/g, "")}${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`, start: now.getTime(),
      routine_id: r?.id || null, title: r?.name || "", description: "", rest: null,
      exercises: r ? r.exercises.map((e) => {
        const nd = nudge(e.name, null, e.sets.map((x) => x.reps)), prev = nd?.sets || lastSets(e.name);
        return { ...copy(e), sets: e.sets.map((x, j) => { const ph = { ...x, ...pickVals(prev[j] || {}, x) };
          // last time's weight (a step up, or the same to aim for the reps) when it's at least the routine's
          const n = prev[j];
          if (nd && (n?.up || n?.aim) && (x.type || "normal") === "normal" && (x.kg == null || n.kg >= x.kg - 0.01)) {
            ph.kg = n.kg; delete ph.up; delete ph.aim;
            if (n.up) ph.up = true; else { ph.reps = n.reps; ph.aim = n.aim; }
          } else { delete ph.up; delete ph.aim; }
          return { type: x.type, done: false, ph }; }) };
      }) : [] };
    keepLive(doc);
    openLogger();
  }
  // a routine's targets, filled in from last time where the routine leaves a box empty
  const pickVals = (prev, target) => Object.fromEntries(["kg", "reps", "s", "km"].filter((c) => target[c] == null && prev[c] != null).map((c) => [c, prev[c]]));

  // an exercise added as bodyweight that the library now knows takes a weight (a machine Hevy logged at 0 kg) gets the
  // weight column back, keeping the reps you've put in
  function openLogger() {
    const doc = gymLive(); if (!doc) return;
    for (const e of doc.exercises || []) if (e.kind === "reps" && exInfo(e.name).kind === "weight") e.kind = "weight";
    keepLive(doc); openDoc(doc);
  }
  function openRoutine(r) {
    openDoc({ mode: "routine", id: r?.id || newId("r"), isNew: !r, title: r?.name || "", description: r?.notes || "",
      exercises: r ? copy(r.exercises) : [] });
  }
  function editWorkout(s) {
    openDoc({ mode: "edit", id: s.id, title: s.title || "", description: s.description || "", routine_id: s.routine_id || null,
      start: s.date.getTime(), dur: Math.round(s.duration_s / 60), exercises: copy(s.exercises || []).map((e) => ({ ...e, kind: e.kind || exInfo(e.name).kind, rest_s: e.rest_s ?? 90 })) });
  }

  let wakeLock = null;
  function openDoc(doc) {
    document.querySelector(".gpanel.gdoc")?.remove();
    const p = openPanel(`gdoc m-${doc.mode}`);
    p._doc = doc;
    if (doc.mode === "log" && navigator.wakeLock) navigator.wakeLock.request("screen").then((w) => { wakeLock = w; }).catch(() => {});
    drawDoc(p);
    p.addEventListener("click", (e) => docClick(p, e));
    p.addEventListener("input", (e) => docInput(p, e));
    p.addEventListener("change", (e) => docInput(p, e));
    p.addEventListener("focusin", (e) => { if (e.target.matches(".gs input")) e.target.select(); });
    holdToReorder(p);
    renderGymMini();
  }
  function leaveDoc(p) {
    if (p._doc.mode === "log") { wakeLock?.release().catch(() => {}); wakeLock = null; }
    closePanel(p);
    render();
  }
  const save = (p) => { if (p._doc.mode === "log") keepLive(p._doc); };

  function docStats(doc) {
    const done = doc.exercises.flatMap((e) => e.sets.filter((x) => doc.mode !== "log" || x.done).map((x) => ({ ...x, kind: e.kind })));
    const vol = done.filter((x) => x.kind === "weight" && working(x)).reduce((t, x) => t + (x.kg || 0) * (x.reps || 0), 0);
    return { sets: done.length, vol };
  }
  function drawDoc(p) {
    const doc = p._doc, m = doc.mode, st = docStats(doc);
    const head = m === "log"
      ? `<button type="button" class="gp-min" data-a="min" aria-label="Minimise">⌄</button><h3>Log workout</h3><button type="button" class="gp-go" data-a="finish">Finish</button>`
      : `<button type="button" data-a="cancel">Cancel</button><h3>${m === "routine" ? (doc.isNew ? "New routine" : "Edit routine") : "Edit workout"}</h3><button type="button" class="gp-go" data-a="save">Save</button>`;
    const top = m === "log"
      ? `<div class="gp-stats"><div><span>Duration</span><b class="gym-clock">${clock((Date.now() - doc.start) / 1000)}</b></div>
          <div><span>Volume</span><b class="gp-vol">${volTxt(st.vol)}</b></div><div><span>Sets</span><b class="gp-sets">${st.sets}</b></div></div>`
      : `<input class="gp-title" data-d="title" placeholder="${m === "routine" ? "Routine title" : "Workout title"}" value="${escapeHtml(doc.title)}" maxlength="100">
         <textarea class="gp-desc" data-d="description" rows="2" placeholder="${m === "routine" ? "Notes about this routine" : "How did it go?"}">${escapeHtml(doc.description)}</textarea>
         ${m === "edit" ? `<div class="gp-when"><label>Started <input type="datetime-local" data-d="startTxt" value="${isoLocal(new Date(doc.start)).slice(0, 16)}"></label>
           <label>Minutes <input type="number" inputmode="numeric" min="1" max="600" data-d="dur" value="${doc.dur}"></label></div>` : ""}`;
    p.firstElementChild.innerHTML = `<header class="gp-top">${head}</header>
      <div class="gp-body">${top}
        ${doc.exercises.map((e, i) => exBlock(doc, e, i)).join("") || `<p class="gp-none">${m === "log" ? "Get started by adding an exercise." : "Add the exercises for this routine."}</p>`}
        <button type="button" class="gp-add" data-a="add-ex">+ Add exercise</button>
        ${m === "log" ? `<button type="button" class="gp-discard" data-a="discard">Discard workout</button>` : ""}
        ${m === "routine" && !doc.isNew ? `<button type="button" class="gp-discard" data-a="del-routine">Delete routine</button>` : ""}
        ${m === "edit" ? `<button type="button" class="gp-discard" data-a="del-workout">Delete workout</button>` : ""}
      </div>
      ${m === "log" ? `<div class="gp-rest" hidden><div class="gp-rest-bar"><i></i></div><span class="gp-rest-t"></span>
        <button type="button" data-a="rest-less">−15</button><button type="button" data-a="rest-more">+15</button><button type="button" class="gp-go" data-a="rest-skip">Skip</button></div>` : ""}`;
    tickGym();
  }
  // under an exercise with suggestions: how much more, and why
  function upLine(e, prev, log) {
    if (!log) return "";
    const w = (k) => `${+wt(k).toFixed(1)} ${wUnit()}`;
    const j = e.sets.findIndex((x) => x.ph?.up && !x.done), d = j >= 0 && prev[j]?.kg ? e.sets[j].ph.kg - prev[j].kg : 0;
    if (d > 0) { const two = equipOf(e.name) === "dumbbell" && dumbbells(e.name) === 2;
      return `<p class="gx-up">↑ You got all your reps last time, so try ${w(d)} more${two ? ` (${w(d / 2)} on each dumbbell)` : ""}. Type a weight to change it.</p>`; }
    const a = e.sets.find((x) => x.ph?.aim && !x.done);
    return a ? `<p class="gx-aim">Stay at ${w(a.ph.kg)} and aim for ${a.ph.aim} reps on each set: once you get them all, it'll suggest going up.</p>` : "";
  }
  function exBlock(doc, e, i) {
    const cols = KIND_COLS[e.kind] || KIND_COLS.weight, prev = doc.mode === "routine" ? [] : lastSets(e.name, doc.id), log = doc.mode === "log";
    let n = 0;
    const rows = e.sets.map((x, j) => {
      const label = SET_LABEL[x.type] || String(++n);
      if (x.type !== "normal" && x.type !== "warmup") n++;
      const ph = x.ph || {};
      return `<div class="gs t-${x.type}${x.done ? " done" : ""}" data-j="${j}">
        <button type="button" class="gs-t" data-a="set-type" aria-label="Set ${j + 1}, ${SET_NAME[x.type]}: change">${label}</button>
        ${doc.mode === "routine" ? "" : `<button type="button" class="gs-prev" data-a="fill" ${prev[j] ? "" : "disabled"}>${prev[j] ? setTxt(prev[j], e.kind) || "–" : "–"}</button>`}
        ${cols.map((c) => `<input data-c="${c}" inputmode="${c === "reps" ? "numeric" : c === "s" ? "text" : "decimal"}" autocomplete="off"
          aria-label="${colHead(c)}, set ${j + 1}${c === "kg" && ph.up && log ? ": up from last time" : ""}" value="${showVal(c, x[c])}"${c === "kg" && ph.up && log ? ' class="up"' : ""}
          placeholder="${c === "kg" && ph.up && log ? "↑" : ""}${showVal(c, ph[c] ?? (doc.mode === "routine" ? null : prev[j]?.[c])) || (c === "s" ? "0:00" : "–")}">`).join("")}
        ${log ? `<button type="button" class="gs-ok" data-a="tick" aria-label="Set ${j + 1} done" aria-pressed="${!!x.done}">✓</button>` : ""}</div>`;
    }).join("");
    const ssIds = [...new Set(doc.exercises.map((x) => x.superset).filter((v) => v != null))];
    const ss = e.superset != null ? `<span class="gx-ss">Superset ${String.fromCharCode(65 + (ssIds.indexOf(e.superset) % 26))}</span>` : "";
    return `<section class="gx" data-i="${i}">
      <div class="gx-h">${avatar(e.group)}<button type="button" class="gx-name" data-a="history">${escapeHtml(e.name)}</button>${ss}
        <button type="button" class="gx-more" data-a="ex-menu" aria-label="Options for ${escapeHtml(e.name)}">⋯</button></div>
      ${upLine(e, prev, log)}
      <textarea class="gx-notes" data-f="notes" rows="1" placeholder="Add notes here…">${escapeHtml(e.notes || "")}</textarea>
      <label class="gx-rest">Rest timer <select data-f="rest_s">${REST_CHOICES.concat(REST_CHOICES.includes(e.rest_s) ? [] : [e.rest_s]).map((s) =>
        `<option value="${s}" ${s === (e.rest_s || 0) ? "selected" : ""}>${restTxt(s)}</option>`).join("")}</select></label>
      <div class="gs-grid c${cols.length}${log ? " log" : ""}${doc.mode === "routine" ? " noprev" : ""}">
        <div class="gs gs-h"><span>Set</span>${doc.mode === "routine" ? "" : "<span>Previous</span>"}${cols.map((c) => `<span>${colHead(c)}</span>`).join("")}${log ? "<span>✓</span>" : ""}</div>
        ${rows}</div>
      <button type="button" class="gx-addset" data-a="add-set">+ Add set</button></section>`;
  }

  function docInput(p, e) {
    const doc = p._doc, t = e.target;
    if (t.dataset.d) {
      if (t.dataset.d === "startTxt") { const d = new Date(t.value); if (!isNaN(d)) doc.start = d.getTime(); }
      else doc[t.dataset.d] = t.dataset.d === "dur" ? +t.value : t.value;
      return;
    }
    const ex = doc.exercises[+t.closest(".gx")?.dataset.i]; if (!ex) return;
    if (t.dataset.f === "notes") ex.notes = t.value;
    if (t.dataset.f === "rest_s") ex.rest_s = +t.value;
    if (t.dataset.c) {
      const x = ex.sets[+t.closest(".gs").dataset.j], v = readVal(t.dataset.c, t.value);
      if (v == null) delete x[t.dataset.c]; else x[t.dataset.c] = v;
      if (e.type === "change" && v != null && t.dataset.c !== "reps") t.value = showVal(t.dataset.c, v);   // tidy 1:5 -> 1:05
      refreshStats(p);
    }
    save(p);
  }
  function refreshStats(p) {
    if (p._doc.mode !== "log") return;
    const st = docStats(p._doc);
    p.querySelector(".gp-vol").textContent = volTxt(st.vol); p.querySelector(".gp-sets").textContent = st.sets;
  }

  async function docClick(p, e) {
    const b = e.target.closest("[data-a]"); if (!b) return;
    const doc = p._doc, a = b.dataset.a, gx = b.closest(".gx"), i = gx ? +gx.dataset.i : -1, ex = doc.exercises[i];
    const j = b.closest(".gs[data-j]") ? +b.closest(".gs").dataset.j : -1, x = ex?.sets[j];
    if (a === "min") leaveDoc(p);
    if (a === "cancel") leaveDoc(p);
    if (a === "add-ex") {
      const names = await pickExercises(true);
      for (const name of names) doc.exercises.push(newExercise(doc, name));
      save(p); drawDoc(p);
      if (names.length) p.querySelector(".gx:last-of-type")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (a === "add-set") {
      const last = ex.sets.at(-1), prev = doc.mode === "routine" ? [] : lastSets(ex.name, doc.id);
      const ns = { type: "normal" };
      if (doc.mode === "routine") Object.assign(ns, last ? Object.fromEntries(["kg", "reps", "s", "km"].filter((c) => last[c] != null).map((c) => [c, last[c]])) : {});
      else ns.ph = { ...(last?.ph || {}), ...Object.fromEntries(["kg", "reps", "s", "km"].filter((c) => last?.[c] != null).map((c) => [c, last[c]])), ...(prev[ex.sets.length] || {}) };
      if (doc.mode === "edit") ns.done = true;
      ex.sets.push(ns); save(p); drawDoc(p);
    }
    if (a === "set-type") {
      const v = await choose(`Set ${j + 1}`, null, [...Object.entries(SET_NAME).map(([k, n]) => ({ label: `${n}${k === x.type ? " ✓" : ""}`, value: k })), { label: "Remove set", value: "rm", danger: true }]);
      if (!v) return;
      if (v === "rm") ex.sets.splice(j, 1); else x.type = v;
      save(p); drawDoc(p);
    }
    if (a === "fill") {
      const prev = lastSets(ex.name, doc.id)[j]; if (!prev) return;
      for (const c of KIND_COLS[ex.kind] || []) if (prev[c] != null) x[c] = prev[c];
      save(p); drawDoc(p);
    }
    if (a === "tick") {
      if (!x.done) {
        for (const c of KIND_COLS[ex.kind] || []) if (x[c] == null && x.ph?.[c] != null) x[c] = x.ph[c];
        if (!setFilled(x, ex.kind)) {     // nothing to log yet
          const row = b.closest(".gs"); row.classList.remove("shake"); void row.offsetWidth; row.classList.add("shake");
          row.querySelector("input:placeholder-shown")?.focus();
          return;
        }
        x.done = true;
        beepReady();
        if (ex.rest_s) doc.rest = { end: Date.now() + ex.rest_s * 1000, total: ex.rest_s * 1000 };
      } else x.done = false;
      save(p); drawDoc(p);
    }
    if (a === "rest-less" || a === "rest-more") { if (doc.rest) { doc.rest.end += a === "rest-more" ? 15e3 : -15e3; doc.rest.total += a === "rest-more" ? 15e3 : 0; save(p); tickGym(); } }
    if (a === "rest-skip") { doc.rest = null; save(p); tickGym(); }
    if (a === "history") exerciseHistory$(ex.name);
    if (a === "ex-menu") {
      const inSs = ex.superset != null, next = doc.exercises[i + 1];
      const v = await choose(ex.name, null, [
        doc.exercises.length > 1 && { label: "Reorder exercises", value: "reorder" },
        { label: "Replace exercise", value: "replace" },
        inSs ? { label: "Remove from superset", value: "unss" } : next && { label: `Superset with ${next.name}`, value: "ss" },
        equipOf(ex.name) === "dumbbell" && { label: dumbbells(ex.name) === 2 ? "I use one dumbbell for this" : "I use two dumbbells for this", value: "db" },
        { label: "Remove exercise", value: "rm", danger: true }].filter(Boolean));
      if (v === "reorder") return reorderExercises(p);
      if (v === "rm") doc.exercises.splice(i, 1);
      if (v === "ss") { const id = next.superset ?? `s${Date.now() % 1e6}`; ex.superset = id; next.superset = id; }
      if (v === "unss") ex.superset = null;
      if (v === "db") {                         // and this workout's suggestions follow
        await gymSave("set-dumbbells", { name: ex.name, n: dumbbells(ex.name) === 2 ? 1 : 2 });
        const nd = doc.mode === "log" && nudge(ex.name, doc.id);
        ex.sets.forEach((x, j) => { if (x.ph?.up) { const s2 = nd?.sets?.[j]; if (s2?.up) x.ph.kg = s2.kg; } });
      }
      if (v === "replace") {
        const [name] = await pickExercises(false);
        if (name) doc.exercises[i] = { ...newExercise(doc, name), notes: ex.notes, superset: ex.superset };
      }
      if (v) { save(p); drawDoc(p); }
    }
    if (a === "discard" && await choose("Discard this workout?", "Everything logged in it goes. This can't be undone.", [{ label: "Discard workout", value: true, danger: true }])) {
      localStorage.removeItem(GYM_LIVE); leaveDoc(p);
    }
    if (a === "finish") finishWorkout(p);
    if (a === "save") saveDoc(p);
    if (a === "del-routine" && await choose(`Delete “${doc.title}”?`, "Your workouts from it stay; only the routine goes.", [{ label: "Delete routine", value: true, danger: true }])) {
      gymSave("delete-routine", { id: doc.id }); leaveDoc(p);
    }
    if (a === "del-workout" && await choose("Delete this workout?", "It comes off your Strength history. This can't be undone.", [{ label: "Delete workout", value: true, danger: true }])) {
      gymSave("delete-workout", { id: doc.id }); leaveDoc(p);
    }
  }
  // an exercise as it's added: as many sets as last time, with last time's numbers to beat
  function newExercise(doc, name) {
    const info = exInfo(name), prev = ((doc.mode === "log" && nudge(name, doc.id)?.sets) || lastSets(name, doc.id)).filter(working);
    const sets = (prev.length ? prev : [{}]).map((x) => doc.mode === "routine"
      ? { type: "normal", ...Object.fromEntries(["kg", "reps", "s", "km"].filter((c) => x[c] != null).map((c) => [c, x[c]])) }
      : { type: "normal", ph: { ...x }, ...(doc.mode === "edit" ? { done: true } : {}) });
    return { name: info.name, group: info.group, kind: info.kind, rest_s: info.kind === "cardio" ? 0 : 90, notes: "", superset: null, sets };
  }
  // what's kept: the sets themselves, without the app's working state
  const cleanEx = (exs, onlyDone) => exs.map((e) => ({ name: e.name, group: e.group, kind: e.kind, rest_s: e.rest_s || 0, notes: e.notes || "", superset: e.superset ?? null,
    sets: e.sets.filter((x) => !onlyDone || x.done).map(({ done, ph, ...x }) => x) })).filter((e) => !onlyDone || e.sets.length);

  async function saveDoc(p) {
    const doc = p._doc;
    if (doc.mode === "routine") {
      if (!doc.title.trim()) { p.querySelector(".gp-title").focus(); p.querySelector(".gp-title").classList.add("need"); return; }
      await gymSave("save-routine", { id: doc.id, name: doc.title.trim(), notes: doc.description, exercises: cleanEx(doc.exercises, false) });
      leaveDoc(p);
    } else {
      const start = new Date(doc.start), exs = cleanEx(doc.exercises, false).filter((e) => e.sets.length);
      if (!exs.length) return choose("Nothing to save", "Add an exercise with at least one set, or delete the workout.", []);
      await gymSave("save-workout", { id: doc.id, title: doc.title.trim() || "Workout", description: doc.description, routine_id: doc.routine_id,
        start: isoLocal(start), end: isoLocal(new Date(start.getTime() + Math.max(1, doc.dur || 1) * 60e3)), exercises: exs });
      leaveDoc(p);
    }
  }

  // ----- finishing: tidy up unticked sets, a title, save, maybe update the routine, then a summary -----
  async function finishWorkout(p) {
    const doc = p._doc;
    const open = doc.exercises.reduce((t, e) => t + e.sets.filter((x) => !x.done).length, 0);
    const ticked = doc.exercises.some((e) => e.sets.some((x) => x.done));
    const discard = { label: "Discard workout", value: "discard", danger: true };
    // Finish always asks: save what's ticked off (unticked sets are left out), or throw it away
    const v = await choose("Finish workout", !ticked
      ? "Nothing's ticked off yet, so there's nothing to save. Tick a set with ✓ once you've done it."
      : open ? `${plural(open, "set")} not ticked off. They'll be left out.` : "Save it to your Strength history, or throw it away.",
      [...(ticked ? [{ label: "Finish and save", value: "save", primary: true }] : []), discard]);
    if (!v) return;
    if (v === "discard") {
      if (await choose("Discard this workout?", "Everything logged in it goes. This can't be undone.", [{ label: "Discard workout", value: true, danger: true }])) {
        localStorage.removeItem(GYM_LIVE); leaveDoc(p);
      }
      return;
    }
    const exs = cleanEx(doc.exercises, true);
    if (!exs.length) return choose("Nothing logged yet", "None of the sets have numbers in them.", []);
    const start = new Date(doc.start), r = doc.routine_id && state.gym?.routines.find((x) => x.id === doc.routine_id);
    const def = doc.title || r?.name || `${start.getHours() < 12 ? "Morning" : start.getHours() < 17 ? "Afternoon" : "Evening"} workout`;
    const sp = openPanel("gsave");
    sp.firstElementChild.innerHTML = `<header class="gp-top"><button type="button" data-a="back">‹ Back</button><h3>Save workout</h3><button type="button" class="gp-go" data-a="save">Save</button></header>
      <div class="gp-body"><input class="gp-title" placeholder="Workout title" value="${escapeHtml(def)}" maxlength="100">
        <div class="gp-stats"><div><span>Duration</span><b>${clock((Date.now() - doc.start) / 1000)}</b></div><div><span>Volume</span><b>${volTxt(docStats({ ...doc, mode: "edit", exercises: exs }).vol)}</b></div>
          <div><span>Sets</span><b>${exs.reduce((t, e) => t + e.sets.length, 0)}</b></div></div>
        <p class="hint">${dfmt(start, { weekday: "long", day: "numeric", month: "long" })} · ${start.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</p>
        <textarea class="gp-desc" rows="3" placeholder="How did it go? Anything to remember next time?">${escapeHtml(doc.description || "")}</textarea>
        <button type="button" class="gp-discard" data-a="discard">Discard workout</button></div>`;
    sp.querySelector(".gp-title").focus();
    sp.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a;
      if (a === "back") closePanel(sp);
      if (a === "discard" && await choose("Discard this workout?", "Everything logged in it goes. This can't be undone.", [{ label: "Discard workout", value: true, danger: true }])) {
        localStorage.removeItem(GYM_LIVE); closePanel(sp); leaveDoc(p);
      }
      if (a !== "save") return;
      const before = allSessions(), end = new Date();
      const w = { id: doc.id, title: sp.querySelector(".gp-title").value.trim() || def, description: sp.querySelector(".gp-desc").value.trim(),
        routine_id: doc.routine_id, start: isoLocal(start), end: isoLocal(end), exercises: exs };
      localStorage.removeItem(GYM_LIVE);
      closePanel(sp); leaveDoc(p);
      await gymSave("save-workout", w);
      if (r && routineChanged(r, exs) && await choose(`Update “${r.name}”?`, "Make the sets you just did the routine's targets for next time.",
        [{ label: "Update routine", value: true, primary: true }, { label: "Keep it as it is", value: false }]))
        gymSave("save-routine", { ...copy(r), exercises: exs.map((e) => ({ ...e, sets: e.sets.map(({ rpe, ...x }) => x) })) });
      workoutDone(w, before);
    });
  }
  const routineChanged = (r, exs) => JSON.stringify(r.exercises.map((e) => [e.name, e.sets.map((x) => [x.type, x.kg, x.reps, x.s, x.km])]))
    !== JSON.stringify(exs.map((e) => [e.name, e.sets.map((x) => [x.type, x.kg, x.reps, x.s, x.km])]));
  function workoutDone(w, before) {
    const n = before.filter((s) => s.exercises?.length).length + 1;
    const best = (sets) => Math.max(0, ...sets.filter(working).map(e1rm));
    const prs = w.exercises.map((e) => {
      const old = Math.max(0, ...before.flatMap((s) => (s.exercises || []).filter((x) => x.name === e.name).map((x) => best(x.sets))));
      const now = best(e.sets);
      return now && old && now > old + 0.01 ? `${escapeHtml(e.name)}: ≈${wtTxt(now)} best estimated 1-rep max` : null;
    }).filter(Boolean);
    const p = openPanel("gchoose gdone");
    p.firstElementChild.innerHTML = `<div class="gd-star" aria-hidden="true">★</div><h3>Well done!</h3><p>That's workout number ${n}${state.data?.athlete ? `, ${escapeHtml(state.data.athlete.split(" ")[0])}` : ""}.</p>
      <p class="gd-t">${escapeHtml(w.title)} · ${clock((parseDate(w.end) - parseDate(w.start)) / 1000)} · ${plural(w.exercises.reduce((t, e) => t + e.sets.length, 0), "set")}</p>
      ${prs.length ? `<ul class="gd-prs">${prs.map((x) => `<li>${x}</li>`).join("")}</ul>` : ""}
      <div class="gc-opts"><button type="button" class="primary" data-i="0">Done</button></div>`;
    p.addEventListener("click", (e) => { if (e.target.closest("[data-i]")) { closePanel(p); location.hash = "#/strength"; } });
  }

  // ----- picking exercises: search, by muscle group, recent first; or make your own -----
  function pickExercises(multi) {
    return new Promise((done) => {
      const p = openPanel("gpick"), picked = new Set();
      let group = "All", q = "";
      const recent = [...new Set(allSessions().slice(-6).reverse().flatMap((s) => (s.exercises || []).map((e) => e.name)))];
      const row = (e) => `<button type="button" class="pk${picked.has(e.name) ? " on" : ""}" data-n="${escapeHtml(e.name)}">${avatar(e.group)}
        <span><b>${escapeHtml(e.name)}</b><small>${escapeHtml(e.group)} · ${KIND_NAME[e.kind] || ""}${e.custom ? " · your own" : ""}</small></span><i aria-hidden="true">✓</i></button>`;
      const list = () => {
        const all = state.gym.exercises.filter((e) => (group === "All" || e.group === group) && (!q || q.split(/\s+/).every((w) => e.name.toLowerCase().includes(w))));
        const rec = !q && group === "All" ? recent.map(exInfo).filter((e) => all.some((x) => x.name === e.name)) : [];
        p.querySelector(".pk-list").innerHTML = (rec.length ? `<h4>Recent</h4>${rec.map(row).join("")}<h4>All exercises</h4>` : "")
          + (all.map(row).join("") || `<p class="empty">No exercise matches that. Make it with <b>+ Create exercise</b>.</p>`);
        const go = p.querySelector("[data-a=add]"); if (go) { go.disabled = !picked.size; go.textContent = picked.size > 1 ? `Add ${picked.size}` : "Add"; }
      };
      p.firstElementChild.innerHTML = `<header class="gp-top"><button type="button" data-a="cancel">Cancel</button><h3>${multi ? "Add exercise" : "Replace exercise"}</h3>
          ${multi ? `<button type="button" class="gp-go" data-a="add" disabled>Add</button>` : "<span></span>"}</header>
        <div class="gp-body"><input type="search" class="pk-q" placeholder="Search exercise" aria-label="Search exercise">
          <div class="pk-groups">${["All", ...(state.gym.groups || [])].map((g) => `<button type="button" class="chip-b${g === group ? " on" : ""}" data-g="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join("")}</div>
          <button type="button" class="linkish pk-new" data-a="new">+ Create exercise</button>
          <div class="pk-list"></div></div>`;
      list();
      p.querySelector(".pk-q").addEventListener("input", (e) => { q = e.target.value.trim().toLowerCase(); list(); });
      p.addEventListener("click", async (e) => {
        const g = e.target.closest("[data-g]"), n = e.target.closest("[data-n]"), a = e.target.closest("[data-a]")?.dataset.a;
        if (g) { group = g.dataset.g; p.querySelectorAll("[data-g]").forEach((b) => b.classList.toggle("on", b === g)); list(); }
        if (n) {
          if (!multi) { closePanel(p); return done([n.dataset.n]); }
          picked[picked.has(n.dataset.n) ? "delete" : "add"](n.dataset.n); list();
        }
        if (a === "cancel") { closePanel(p); done([]); }
        if (a === "add") { closePanel(p); done([...picked]); }
        if (a === "new") {
          const made = await newExerciseForm(q);
          if (made) { if (!multi) { closePanel(p); return done([made]); } picked.add(made); q = ""; p.querySelector(".pk-q").value = ""; list(); }
        }
      });
    });
  }
  function newExerciseForm(name) {
    return new Promise((done) => {
      const p = openPanel("gchoose gform");
      p.firstElementChild.innerHTML = `<h3>Create exercise</h3>
        <label>Name <input class="gf-n" maxlength="100" value="${escapeHtml(name ? name.replace(/\b\w/g, (c) => c.toUpperCase()) : "")}" placeholder="e.g. Cossack Squat (Kettlebell)"></label>
        <label>Muscle group <select class="gf-g">${(state.gym.groups || []).map((g) => `<option>${escapeHtml(g)}</option>`).join("")}</select></label>
        <label>You log <select class="gf-k">${Object.entries(KIND_NAME).map(([k, n]) => `<option value="${k}">${n}</option>`).join("")}</select></label>
        <div class="gc-opts"><button type="button" class="primary" data-a="ok">Create</button><button type="button" class="cancel" data-a="cancel">Cancel</button></div>`;
      const nIn = p.querySelector(".gf-n"); nIn.focus();
      p.addEventListener("click", async (e) => {
        const a = e.target.closest("[data-a]")?.dataset.a;
        if (a === "cancel" || e.target === p) { closePanel(p); done(null); }
        if (a !== "ok") return;
        const n = nIn.value.trim(); if (!n) { nIn.classList.add("need"); nIn.focus(); return; }
        closePanel(p);
        await gymSave("save-exercise", { name: n, group: p.querySelector(".gf-g").value, kind: p.querySelector(".gf-k").value, custom: true });
        done(n);
      });
    });
  }

  // tap an exercise's name: what you did in it the last few times
  function exerciseHistory$(name) {
    const hits = allSessions().filter((s) => (s.exercises || []).some((e) => e.name.toLowerCase() === name.toLowerCase())).reverse().slice(0, 12);
    const info = exInfo(name);
    const p = openPanel();
    p.firstElementChild.innerHTML = `<header class="gp-top"><button type="button" data-a="back">‹ Back</button><h3>${escapeHtml(name)}</h3><span></span></header>
      <div class="gp-body"><p class="hint">${escapeHtml(info.group)} · ${KIND_NAME[info.kind] || ""}</p>
        ${hits.map((s) => { const e = s.exercises.find((x) => x.name.toLowerCase() === name.toLowerCase()), b = Math.max(0, ...e.sets.filter(working).map(e1rm));
          return `<div class="eh"><div class="eh-h"><b>${s.label}</b><span class="hint">${dfmt(s.date, { day: "numeric", month: "short", year: "numeric" })}</span></div>
            <ol class="sets">${e.sets.map((x, i) => `<li class="${working(x) ? "" : "wu"}"><span class="sn">${SET_LABEL[x.type] || i + 1}</span><span>${setTxt(x, info.kind) || "–"}</span></li>`).join("")}</ol>
            ${b ? `<small class="hint">≈${wtTxt(b)} estimated 1-rep max</small>` : ""}</div>`; }).join("") || `<p class="empty">You haven't done this one yet.</p>`}</div>`;
    p.addEventListener("click", (e) => { if (e.target.closest("[data-a=back]")) closePanel(p); });
  }

  // ----- the rest timer and the clock, and a bar over the tabs while a workout's going -----
  let audio = null;
  function beepReady() { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === "suspended") audio.resume(); } catch { audio = null; } }
  function beep() {
    navigator.vibrate?.([200, 100, 200]);
    if (!audio) return;
    [0, 0.25, 0.5].forEach((t, k) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = k === 2 ? 1320 : 880; g.gain.setValueAtTime(0.0001, audio.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.3, audio.currentTime + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + t + 0.18);
      o.connect(g).connect(audio.destination); o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.2);
    });
  }
  function tickGym() {
    const p = document.querySelector(".gpanel.m-log"), doc = p?._doc || gymLive();
    if (!doc) return;
    document.querySelectorAll(".gym-clock").forEach((c) => { c.textContent = clock((Date.now() - doc.start) / 1000); });
    const left = doc.rest ? (doc.rest.end - Date.now()) / 1000 : null;
    if (doc.rest && left <= 0) { doc.rest = null; keepLive(doc); beep(); }   // rest's up
    const bar = p?.querySelector(".gp-rest");
    if (bar) {
      bar.hidden = !doc.rest;
      if (doc.rest) { bar.querySelector(".gp-rest-t").textContent = `Rest ${clock(left)}`; bar.querySelector("i").style.width = `${Math.max(0, Math.min(100, (left * 1000 / doc.rest.total) * 100))}%`; }
    }
    const mini = $("#gym-mini .gm-rest"); if (mini) mini.textContent = doc.rest ? ` · rest ${clock(left)}` : "";
  }
  setInterval(tickGym, 500);
  function renderGymMini() {
    const live = gymLive(), m = $("#gym-mini");
    m.hidden = !live || !!document.querySelector(".gpanel.m-log");
    if (live) m.innerHTML = `<span><b>${escapeHtml(live.title || "Workout")}</b> <span class="gym-clock">${clock((Date.now() - live.start) / 1000)}</span><span class="gm-rest"></span></span><span class="go">Resume ›</span>`;
    document.body.classList.toggle("gym-live", !m.hidden);
  }
  $("#gym-mini").addEventListener("click", openLogger);
  renderGymMini();

  // a session from Strength: edit or delete one logged here, or make any of them a routine
  function sessionActions(s) {
    if (!s.exercises?.length) return "";
    return `<div class="s-acts">${s.source === "app" ? `<button type="button" class="linkish" data-sa="edit">Edit workout</button>` : ""}
      <button type="button" class="linkish" data-sa="routine">Save as routine</button>
      ${s.source === "app" ? `<button type="button" class="linkish danger" data-sa="del">Delete workout</button>` : ""}</div>`;
  }
  $("#wkt-body").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-sa]"); if (!b) return;
    const s = allSessions().find((x) => String(x.id) === $("#wkt-body").dataset.sid); if (!s) return;
    closeWorkout(true);
    if (b.dataset.sa === "edit") editWorkout(s);
    if (b.dataset.sa === "routine") {
      const r = { id: newId("r"), name: s.title || "Routine", notes: "", exercises: copy(s.exercises).map((ex) => ({ ...ex, kind: ex.kind || exInfo(ex.name).kind,
        rest_s: ex.rest_s ?? (ex.group === "Cardio" ? 0 : 90), sets: ex.sets.map(({ rpe, ...x }) => x) })) };
      openDoc({ mode: "routine", id: r.id, isNew: true, title: r.name, description: "", exercises: r.exercises });
    }
    if (b.dataset.sa === "del" && await choose("Delete this workout?", "It comes off your Strength history. This can't be undone.", [{ label: "Delete workout", value: true, danger: true }]))
      gymSave("delete-workout", { id: s.id });
  });
  loadGym();
  loadMedia(); loadMediaQueue();

  // ---------- orchestration ----------
  // ---------- Walks: walks and hikes from Garmin (and those only on Strava), like Runs ----------
  const allWalks = () => (state.data?.walks || []).filter((w) => w.start)
    .map((w) => ({ ...w, walk: true, date: parseDate(w.start), label: escapeHtml(w.title || w.name) }));
  const findAct = (id) => allRuns().find((x) => String(x.id) === String(id)) || allWalks().find((x) => String(x.id) === String(id));
  const isHike = (w) => /hik/.test(w.type || "");
  const WALK_KINDS = [["all", "All", () => true], ["walk", "Walks", (w) => !isHike(w)], ["hike", "Hikes", isHike], ["unpinned", "Unpinned photos", (w) => toPin(`walk:${w.id}`, w)]];
  const daysAgo = (d) => { const n = Math.round((new Date(dayKey(new Date()) + "T00:00") - new Date(dayKey(d) + "T00:00")) / 864e5);
    return n === 0 ? "today" : n === 1 ? "yesterday" : n < 60 ? `${n} days ago` : dfmt(d, { day: "numeric", month: "short" }); };
  function renderWalks() {
    const all = allWalks(), now = new Date();
    // chips: the last walk, this month and this year
    const chips = [], last = all.at(-1);
    const unnamed = toName().filter((x) => x.r.walk);
    if (unnamed.length) chips.push(`<button type="button" class="chip-b warn" data-name="1"><b>${unnamed.length}</b> ${unnamed.length === 1 ? "walk" : "walks"} to name</button>`);
    if (last) chips.push(`<button type="button" class="chip-b" data-wid="${escapeHtml(last.id)}"><b>${last.label}</b> ${daysAgo(last.date)}</button>`);
    const month = all.filter((w) => w.date >= new Date(now.getFullYear(), now.getMonth(), 1)).length;
    chips.push(`<button type="button" class="chip-b" data-card="0"><b>${month}</b> walk${month === 1 ? "" : "s"} this month</button>`);
    const year = all.filter((w) => w.date >= new Date(now.getFullYear(), 0, 1)), sum = (xs, k) => xs.reduce((t, w) => t + (w[k] || 0), 0);
    chips.push(`<button type="button" class="chip-b" data-card="1"><b>${dist(sum(year, "distance_m"))} ${state.unit}</b> this year</button>`);
    $("#w-glance").innerHTML = chips.join("");

    // cards: distance a month, this year's totals, and the biggest walks
    weekCard($("#w-m12"), all, { months: true, key: "wm12Sel", label: "Walking distance each month, last 12 months",
      add: (w, r) => { w.m += r.distance_m || 0; w.s += r.duration_s || 0; w.e += r.elevation_m || 0; },
      v: (w) => w.m / perUnit(), tick: (v) => `${+v.toFixed(0)} ${state.unit}`,
      avg: (ws) => plural(ws.reduce((t, x) => t + x.n, 0), "walk") + " in 12 months",
      stats: (w) => `<div><span>Distance</span><b>${dist(w.m)} <small>${state.unit}</small></b></div>
        <div><span>Time</span><b>${timeStat(w.s)}</b></div>
        <div><span>Climb</span><b>${elev(w.e).replace(/ (m|ft)$/, " <small>$1</small>")}</b></div>` });
    const steps = sum(year, "steps"), hikes = year.filter(isHike).length;
    $("#w-year").innerHTML = `<div class="g-h">This year</div>
      <div class="g-big">${dist(sum(year, "distance_m"))} <small>${state.unit}</small></div>
      <div class="g-stats">
        <div><span>${year.length - hikes === 1 ? "Walk" : "Walks"}</span><b>${year.length - hikes}</b></div>
        <div><span>${hikes === 1 ? "Hike" : "Hikes"}</span><b>${hikes}</b></div>
        <div><span>Time</span><b>${timeStat(sum(year, "duration_s"))}</b></div>
        <div><span>Climb</span><b>${elev(sum(year, "elevation_m")).replace(/ (m|ft)$/, " <small>$1</small>")}</b></div>
      </div>
      ${steps ? `<div class="g-sub">${Math.round(steps).toLocaleString()} steps on the walks your watch recorded</div>` : year.length ? "" : `<div class="g-sub">No walks yet this year.</div>`}`;
    const longest = [...all].sort((x, y) => y.distance_m - x.distance_m).slice(0, 3);
    $("#w-best").innerHTML = `<div class="g-h">Your longest walks</div>
      ${longest.length ? `<div class="g-best">${longest.map((w) => `<button type="button" data-wid="${escapeHtml(w.id)}">
        <small>${w.label}</small><b>${dist(w.distance_m)} ${state.unit}</b>
        <span>${dfmt(w.date, { day: "numeric", month: "short", year: "numeric" })} · ${isHike(w) ? "Hike" : "Walk"}${w.elevation_m >= 20 ? ` · ${elev(w.elevation_m)} climb` : ""}</span></button>`).join("")}</div>`
        : `<div class="g-sub">Your longest walks and hikes will show here.</div>`}`;
    glideDots($("#w-glide"), $("#w-dots"));

    // filter, search and the feed
    const kind = WALK_KINDS.find(([k]) => k === state.walkKind) || WALK_KINDS[0];
    $("#walk-kind").innerHTML = WALK_KINDS.map(([k, name, test]) => { const n = all.filter(test).length;
      return `<button data-kind="${k}" class="${k === kind[0] ? "on" : ""}" ${n || k === kind[0] ? "" : "disabled"}>${name} <span>${n}</span></button>`; }).join("");
    const q = (state.walkQuery || "").trim().toLowerCase();
    const rows = all.filter(kind[2]).filter((w) => !q || [w.title, w.name, w.description, isHike(w) ? "hike" : "walk",
      dfmt(w.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })].join(" ").toLowerCase().includes(q)).reverse();
    const who = state.data?.athlete || "You";
    $("#w-feed").innerHTML = rows.map((w) => `<article class="fc" data-wid="${escapeHtml(w.id)}" tabindex="0" role="button" aria-label="${w.label}, ${dfmt(w.date, { day: "numeric", month: "long" })}">
      <div class="fc-h"><span class="fc-av" aria-hidden="true">${escapeHtml(who[0])}</span>
        <div><b>${escapeHtml(who)}</b><span>${dfmt(w.date, { day: "numeric", month: "long", year: "numeric" })} at ${w.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · ${isHike(w) ? "Hike" : "Walk"}${w.source === "strava" ? " · from Strava" : ""}</span></div></div>
      <h3 class="fc-t">${w.label}</h3>
      ${w.description ? `<p class="fc-d">${escapeHtml(w.description)}</p>` : ""}
      ${w.pending ? `<div class="fc-foot"><span class="pend">${w.pending === "conflict" ? "sync conflict" : "waiting to sync"}</span></div>` : ""}
      <div class="fc-stats"><div><span>Distance</span><b>${dist(w.distance_m, 2)} ${state.unit}</b></div>
        <div><span>Elev gain</span><b>${elev(w.elevation_m || 0)}</b></div>
        <div><span>Time</span><b>${stravaTime(w.duration_s)}</b></div></div>
      ${feedMedia(`walk:${w.id}`, w.track ? `<div class="fc-map"><img alt="" data-key="${escapeHtml(w.track)}"${snaps.get(w.track) ? ` src="${snaps.get(w.track)}" class="in"` : ""}></div>` : "")}
    </article>`).join("") || `<p class="empty">${kind[0] === "unpinned" && all.length && !q ? PIN_DONE : all.length ? `No ${kind[0] === "all" ? "walks" : kind[1].toLowerCase()} ${q ? "match that" : "yet"}.`
      : "No walks or hikes yet. Record one on your watch as a Walk or Hike and it shows up here after a sync."}</p>`;
    $("#w-feed").querySelectorAll(".fc-map img:not([src])").forEach((img) => snapSeen.observe(img));
  }
  function openWalk(id) {
    const w = allWalks().find((x) => String(x.id) === String(id));
    if (!w) return;
    const stat = (k, v) => (v ? `<div><span>${k}</span><b>${v}</b></div>` : "");
    const stopped = (w.elapsed_s || 0) - (w.duration_s || 0) > 120;
    $("#wkt-body").innerHTML = `
      <div class="w-h"><div><div class="hint">${dfmt(w.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${w.date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</div>
        <h3 id="wkt-title">${w.label}</h3>
        <div class="pills"><span class="pill">${isHike(w) ? "Hike" : "Walk"}</span></div></div>
        <div class="w-acts">${shareBtn}<button class="close" id="wkt-close" aria-label="Close">✕</button></div></div>
      ${w.pending ? `<p class="src pend">${w.pending === "conflict" ? "Changed here and somewhere else while you were offline: use <b>Sort it out</b> at the top of the page." : "Your changes are saved on this device and will sync when you're back online."}</p>` : ""}
      ${w.description ? `<p class="r-desc">${escapeHtml(w.description)}</p>` : ""}
      <div class="w-stats r-stats">
        ${stat("Distance", `${dist(w.distance_m, 2)} ${state.unit}`)}${stat(stopped ? "Moving time" : "Time", fmtDur(w.duration_s))}
        ${stat("Total time", stopped && fmtDur(w.elapsed_s))}${stat("Pace", w.distance_m > 100 && `${fmtPace(w.duration_s / (w.distance_m / perUnit()))} /${state.unit}`)}
        ${stat("Elevation", elev(w.elevation_m || 0))}${stat("Steps", w.steps && Math.round(w.steps).toLocaleString())}
        ${hrStat(w)}${stat("Max HR", w.max_hr && `${Math.round(w.max_hr)} bpm`)}
        ${stat("Calories", w.calories && Math.round(w.calories))}
      </div>
      ${w.track ? `<div class="map" id="r-map" role="img" aria-label="Map of the route"></div>` : ""}
      ${placesSection(`walk:${w.id}`)}
      ${mediaSection(`walk:${w.id}`)}
      ${runEditForm(w)}
      <p class="foot">${w.strava_id ? `<a href="https://www.strava.com/activities/${encodeURIComponent(w.strava_id)}" target="_blank" rel="noopener">Open in Strava ↗</a> · ` : ""}${w.source === "strava" ? "From Strava" : garminLink(w.id, "Open in Garmin Connect ↗")}${hrFoot(w)}</p>`;
    $("#wkt").hidden = false; document.body.classList.add("modal-open");
    $("#wkt-close").onclick = closeWorkout; $("#wkt-close").focus();
    $("#wkt-share").onclick = () => openShare("walk", w);
    wireRunEdit(w);
    if (w.track) drawRoute($("#r-map"), w.track, `walk:${w.id}`);
  }
  const walkOpen = (e) => {
    const c = e.target.closest("[data-wid]"); if (!c || e.target.closest("a")) return;
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault(); state.lastTile = c; openWalk(c.dataset.wid);
  };
  ["#w-feed", "#w-best", "#w-glance"].forEach((s) => { $(s).addEventListener("click", walkOpen); $(s).addEventListener("keydown", walkOpen); });
  $("#w-glance").addEventListener("click", (e) => {
    if (e.target.closest("[data-name]")) { const q = toName().filter((x) => x.r.walk); if (q.length) openNewRun(q[0].n, q.length); return; }
    const b = e.target.closest("[data-card]"); if (!b) return;
    const g = $("#w-glide"), cards = g.querySelectorAll(".gcard");
    g.scrollTo({ left: cards[+b.dataset.card].offsetLeft - cards[0].offsetLeft, behavior: "smooth" });
  });
  $("#walk-kind").addEventListener("click", (e) => { const b = e.target.closest("[data-kind]"); if (b) { state.walkKind = b.dataset.kind; renderWalks(); } });
  let wq; $("#walk-q").addEventListener("input", (e) => { clearTimeout(wq); wq = setTimeout(() => { state.walkQuery = e.target.value; renderWalks(); }, 150); });
  $("#w-glide").addEventListener("scroll", () => glideDots($("#w-glide"), $("#w-dots")), { passive: true });

  // ---------- Places: the towns, countries and points of interest your routes have been to (places.py) ----------
  function loadPlaces() {
    const got = (b) => { const s = JSON.stringify(b); if (s === loadPlaces.last) return;      // nothing new: leave the page as it is
      loadPlaces.last = s; state.places = b; state.placesN = (state.placesN || 0) + 1; render(); refreshPlacesIn(); };
    if (!state.places) savedCopy("/api/places").then((b) => { if (b && !state.places) got(b); });
    return fetch("/api/places").then(async (r) => { if (!r.ok) return; got(await r.json()); askAgain(r, loadPlaces, 200); }).catch(() => {});
  }
  // the places one run or walk went to, on its pop-up: towns, then those new to you, then the rest
  function placesSection(key) {
    const isNew = (p) => p.acts[0][0] === key, rank = (p) => (p.group === "town" ? 0 : isNew(p) ? 1 : 2);
    const ps = (state.places?.places || []).filter((p) => p.acts.some(([k]) => k === key)).sort((x, y) => rank(x) - rank(y));
    const tag = (p) => { const kind = placeKind(p), dull = /^(City|Town|Attraction)$/.test(kind) || p.name.toLowerCase().endsWith(kind.toLowerCase());
      return `<span class="pl-tag"><b>${escapeHtml(p.name)}</b>${dull ? "" : ` ${kind}`}${isNew(p) ? " <i>first time</i>" : ""}</span>`; };
    const top = ps.length > 10 ? 8 : ps.length;
    return `<div class="pl-sec" data-key="${escapeHtml(key)}">${ps.length ? `<h4 class="r-h4">Places</h4><div class="pl-tags">${ps.slice(0, top).map(tag).join("")}</div>
      ${ps.length > top ? `<details class="pl-rest"><summary>${ps.length - top} more</summary><div class="pl-tags">${ps.slice(top).map(tag).join("")}</div></details>` : ""}` : ""}</div>`;
  }
  const refreshPlacesIn = () => document.querySelectorAll(".pl-sec").forEach((s) => { s.outerHTML = placesSection(s.dataset.key); });
  const PLACE_GROUPS = [["town", "Cities and towns"], ["village", "Villages"], ["landmark", "Landmarks"], ["nature", "Nature and views"]];
  const placeKind = (p) => escapeHtml(p.kind[0].toUpperCase() + p.kind.slice(1));
  const PLACE_HOW = [["all", "All", () => true], ["run", "Runs", (k) => k.startsWith("run:")], ["walk", "Walks", (k) => k.startsWith("walk:")]];
  function renderPlaces() {
    const host = $("#places"), S = state.places;
    if (!S) { host.innerHTML = `<p class="hint">Loading your places…</p>`; return; }
    const how = PLACE_HOW.find(([k]) => k === state.placeHow) || PLACE_HOW[0], sort = state.placeSort || "most";
    const only = (xs) => xs.map((x) => ({ ...x, acts: x.acts.filter(([k]) => how[2](k)) })).filter((x) => x.acts.length);
    const all = only(S.places), countries = only(S.countries).sort((a, b) => b.acts.length - a.acts.length), of = (g) => all.filter((p) => p.group === g);
    const group = PLACE_GROUPS.find(([g]) => g === state.placeGroup) || PLACE_GROUPS[0];
    const key = `${Object.keys(state.badges || {}).length}|${state.placesN}|${state.unit}|${how[0]}|${sort}|${group[0]}|${allRuns().length}|${allWalks().length}`;
    if (host._key === key) return;                 // so an open row stays open
    host._key = key;
    const date = (d) => dfmt(new Date(d + "T00:00"), { day: "numeric", month: "short", year: "numeric" });
    const times = (acts) => { const w = acts.filter(([k]) => k.startsWith("walk:")).length, r = acts.length - w;
      return [r && plural(r, "run"), w && plural(w, "walk")].filter(Boolean).join(", "); };
    const newest = (a, b) => (a.acts[0][1] < b.acts[0][1] ? 1 : a.acts[0][1] > b.acts[0][1] ? -1 : 0);
    const rows = of(group[0]).sort(sort === "new" ? newest : (a, b) => b.acts.length - a.acts.length || newest(a, b));
    const seg = (id, label, opts, on) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([k, n]) => `<button type="button" data-${id}="${k}" class="${k === on ? "on" : ""}" aria-pressed="${k === on}">${n}</button>`).join("")}</div>`;
    const waiting = S.waiting ? `<p class="hint">Still looking up ${plural(S.waiting, "area")} on your routes, so there may be more to come.</p>` : "";
    if (!S.places.length) { host.innerHTML = `${waiting || `<p class="empty">The towns and landmarks you run and walk past will show here, once you have a run or walk with a map.</p>`}`; return; }
    host.innerHTML = `<div class="pl-top">${[[countries.length, countries.length === 1 ? "country" : "countries"], [of("town").length, "cities and towns"], [of("landmark").length + of("nature").length, "points of interest"]]
        .map(([n, t]) => `<div><b>${n}</b><span>${t}</span></div>`).join("")}</div>
      ${countries.length ? `<p class="pl-c">${countries.map((c) => `<span><b>${escapeHtml(c.name)}</b> ${times(c.acts)}</span>`).join("")}</p>` : ""}
      ${waiting}
      <div class="pl-bar">${seg("how", "Runs or walks", PLACE_HOW, how[0])}${seg("sort", "Order", [["most", "Most visited"], ["new", "Newest"]], sort)}</div>
      <div class="chips">${PLACE_GROUPS.map(([g, n]) => { const k = of(g).length; return `<button type="button" data-group="${g}" class="${g === group[0] ? "on" : ""}" ${k || g === group[0] ? "" : "disabled"}>${n} <span>${k}</span></button>`; }).join("")}</div>
      <div class="pl-list">${rows.map((p) => { const last = p.acts.slice(-8).reverse();
        return `<details><summary><span><b>${escapeHtml(p.name)}</b><small>${placeKind(p)}${p.country ? ` · ${escapeHtml(p.country)}` : ""} · first ${date(p.acts[0][1])}</small></span><em>${times(p.acts)}</em></summary>
          <div>${last.map(([k, d]) => { const a = findAct(k.slice(k.indexOf(":") + 1)); return a ? `<button type="button" data-act="${escapeHtml(k)}"><b>${a.label}</b><span>${date(d)} · ${dist(a.distance_m, 1)} ${state.unit}</span></button>` : ""; }).join("")}
          ${state.badges ? ["walk", "run"].filter((h) => !earnsBadge(p) && p.acts.some(([k]) => k.startsWith(h)) && !state.badges[badgeKey(h, p)]).map((h) =>
            `<button type="button" class="pl-mk" data-make="${h}" data-key="${escapeHtml(badgeKey(h, p))}"><b>Make a ${BADGE_HOW[h].one}</b><span>for ${h === "walk" ? "walking" : "running"} here</span></button>`).join("") : ""}
          ${p.acts.length > last.length ? `<p class="hint">and ${p.acts.length - last.length} before that</p>` : ""}</div></details>`; }).join("") || `<p class="empty">None yet.</p>`}</div>
      <p class="hint">A town counts when you pass within 1.5 km of its centre (2.5 km for a city, 600 m for a village), and a landmark within 75 m. Places from © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.</p>`;
  }
  $("#places").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.act) { const [k, id] = b.dataset.act.split(/:(.*)/); state.lastTile = b; (k === "walk" ? openWalk : openRun)(id); return; }
    if (b.dataset.make) {
      const h = b.dataset.make, p = state.places.places.find((x) => badgeKey(h, x) === b.dataset.key), acts = p?.acts.filter(([k]) => k.startsWith(h));
      if (p) openBadge({ key: b.dataset.key, acts, p: { name: p.name, kind: p.kind, group: p.group, country: p.country } }, []);
      return;
    }
    if (b.dataset.how) state.placeHow = b.dataset.how;
    if (b.dataset.sort) state.placeSort = b.dataset.sort;
    if (b.dataset.group) state.placeGroup = b.dataset.group;
    renderPlaces();
  });

  // ---------- Badges: patches on a bag for places walked, medals on a wall for places run (badges.py, badges.js) ----------
  // Which places earn one is worked out here from Places. What you've decided about each, where it goes or no thanks, is saved.
  const BADGE_HOW = { walk: { one: "patch", some: "patches", on: "Put it on my bag", where: "on your bag", did: "walked" },
    run: { one: "medal", some: "medals", on: "Hang it on my wall", where: "on your wall", did: "ran" } };
  const WALL_COLS = 4, BAG = { w: 100, h: 132, x: [18, 82], y: [30, 116] };      // the bag's size, and where a patch's middle can go
  const badgeKey = (how, p) => [how, p.group, p.name.toLowerCase().replaceAll("|", " "), p.group === "country" ? "" : (p.country || "").toLowerCase()].join("|");
  const earnsBadge = (p) => p.group === "country" || ["city", "National park", "Airport"].includes(p.kind) || (!!p.wp && ["landmark", "nature"].includes(p.group));
  const badgeOutbox = (b) => { for (const it of outbox) if (it.kind === "badge") Object.assign(b, it.changes); return b; };
  function loadBadges() {
    const got = (b) => { if (b?.badges) { state.badges = badgeOutbox(b.badges); render(); } }, asked = loadBadges.edits || 0;
    if (!state.badges) savedCopy("/api/badges").then((b) => { if (!state.badges) got(b); });
    return fetch("/api/badges").then((r) => (r.ok ? r.json() : null)).then((b) => { if (asked === (loadBadges.edits || 0)) got(b); }).catch(() => {});
  }
  // every badge you've earned, kept or said no to: [{key, p, acts, saved}], oldest first
  function badgesOf(how) {
    if (!state.places || !state.badges) return [];
    const out = [], seen = new Set();
    for (const x of [...state.places.countries.map((c) => ({ ...c, group: "country", kind: "country" })), ...state.places.places]) {
      const acts = x.acts.filter(([k]) => k.startsWith(how)), key = badgeKey(how, x), saved = state.badges[key];
      if (!acts.length || !(saved || earnsBadge(x)) || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, saved, acts, p: { name: x.name, kind: x.kind, group: x.group, country: x.country, year: acts[0][1].slice(0, 4) } });
    }
    // one you've kept, for a place that isn't in Places just now
    for (const [key, saved] of Object.entries(state.badges)) if (key.startsWith(how) && !seen.has(key) && !saved.no && saved.place) out.push({ key, saved, acts: [], p: saved.place });
    return out.sort((a, b) => ((a.acts[0]?.[1] || "") < (b.acts[0]?.[1] || "") ? -1 : 1));
  }
  const newBadges = (how) => badgesOf(how).filter((b) => !b.saved), keptBadges = (how) => badgesOf(how).filter((b) => b.saved && !b.saved.no);
  // changes: {key: where, or {no: true}}. Shown straight away, then saved (or queued, offline)
  async function saveBadges(changes) {
    const was = state.badges;
    state.badges = { ...was, ...changes }; loadBadges.edits = (loadBadges.edits || 0) + 1;
    render();
    try { await saveEdit({ kind: "badge", changes }); }
    catch (e) { state.badges = was; render(); await choose("That didn't save", escapeHtml(e.message), []); }
  }
  const withPlace = (b, where) => ({ ...where, place: Object.fromEntries(["name", "kind", "group", "country", "year"].filter((k) => b.p[k]).map((k) => [k, b.p[k]])) });
  const patchSize = (n) => (n <= 8 ? 27 : n <= 14 ? 23 : n <= 22 ? 19 : 15);     // percent of the bag's width
  // somewhere free: the next empty hook, or the roomiest spot on the bag
  function freeSpots(how, n) {
    const taken = keptBadges(how).map((b) => b.saved);
    if (how === "run") {
      const used = new Set(taken.map((t) => t.slot)), out = [];
      for (let s = 0; out.length < n; s++) if (!used.has(s)) out.push({ slot: s });
      return out;
    }
    const at = taken.map((t) => [t.x, t.y]), out = [];
    for (let i = 0; i < n; i++) {
      let best = null;
      for (let y = 38; y <= 110; y += 4) for (let x = 23; x <= 77; x += 3) {
        const near = Math.min(60, ...at.map((q) => Math.hypot(q[0] - x, q[1] - y))), score = near - Math.hypot(x - 50, y - 70) / 40;
        if (!best || score > best.score) best = { score, x, y };
      }
      at.push([best.x, best.y]); out.push({ x: best.x, y: best.y, r: [-8, 5, -3, 9, -5, 3][(taken.length + i) % 6] });
    }
    return out;
  }
  const placeAll = (how, list) => { const at = freeSpots(how, list.length); return saveBadges(Object.fromEntries(list.map((b, i) => [b.key, withPlace(b, at[i])]))); };

  const BAG_ART = `<svg class="bg-art" viewBox="0 0 100 132" aria-hidden="true">
    <path d="M36 14V9Q36 2 43 2H57Q64 2 64 9V14" fill="none" stroke="#5e4128" stroke-width="3.4"/>
    <path d="M9 52Q1 54 1 64V104Q1 112 9 113ZM91 52Q99 54 99 64V104Q99 112 91 113Z" fill="#9b7143"/><path d="M1 72H9M91 72H99" stroke="#5e4128" stroke-width="1.6"/>
    <path d="M7 40Q7 12 34 12H66Q93 12 93 40V114Q93 128 79 128H21Q7 128 7 114Z" fill="#c2935a"/><path d="M7 100V114Q7 128 21 128H79Q93 128 93 114V100Q50 108 7 100Z" fill="#ab7d47"/>
    <path d="M7 40Q7 12 34 12H66Q93 12 93 40V42H7Z" fill="#ab7d47"/><path d="M10 41H90" stroke="#5e4128" stroke-width="1.8"/><path d="M10 38.500H90" stroke="#e6c594" stroke-width=".6" stroke-dasharray="2 1.4"/>
    <path d="M10.500 45V113Q10.500 124.500 22 124.500H78Q89.500 124.500 89.500 113V45" fill="none" stroke="#e6c594" stroke-width=".6" stroke-dasharray="2 1.4"/>
    <path d="M30 41V20M70 41V20" stroke="#5e4128" stroke-width="3"/><rect x="27.500" y="26" width="5" height="6" rx="1" fill="none" stroke="#e9d08a" stroke-width="1.2"/><rect x="67.500" y="26" width="5" height="6" rx="1" fill="none" stroke="#e9d08a" stroke-width="1.2"/><circle cx="84" cy="43.500" r="1.7" fill="#e9d08a"/></svg>`;
  const badgeBtn = (b, cls, style = "") => `<button type="button" class="${cls}" data-key="${escapeHtml(b.key)}" ${style && `style="${style}"`}>${Badges.svg(b.p, b.key.split("|")[0])}${b.key.startsWith("run") ? `<span>${escapeHtml(Badges.name(b.p))}</span>` : ""}</button>`;
  const badgeHow = () => { const h = location.hash.split("/")[2]; return BADGE_HOW[h] ? h : BADGE_HOW[state.badgeHow] ? state.badgeHow : keptBadges("walk").length + newBadges("walk").length ? "walk" : "run"; };
  function renderBadges() {
    const host = $("#badges");
    if (host._drag) return;
    if (!state.places || !state.badges) { host.innerHTML = `<p class="hint">Loading your badges…</p>`; host._key = null; return; }
    const how = badgeHow(), W = BADGE_HOW[how], all = badgesOf(how), fresh = all.filter((b) => !b.saved), kept = all.filter((b) => b.saved && !b.saved.no), no = all.filter((b) => b.saved?.no);
    const key = JSON.stringify([how, !!state.arranging, state.places.waiting, all.map((b) => [b.key, b.saved, b.acts.length])]);
    if (host._key === key) return;
    host._key = key; state.badgeHow = how;
    const tray = host.querySelector(".bg-tray")?.scrollLeft || 0, putAway = host.querySelector(".bg-no")?.open;
    const size = patchSize(kept.length), rows = Math.max(2, Math.ceil((Math.max(-1, ...kept.map((b) => b.saved.slot)) + 1) / WALL_COLS) + (state.arranging || fresh.length ? 1 : 0));
    const slots = new Map(kept.map((b) => [b.saved.slot, b]));
    host.innerHTML = `<div class="bg-head"><div class="seg" role="group" aria-label="Collection">${[["walk", "Walking bag"], ["run", "Running medals"]].map(([k, n]) => { const m = newBadges(k).length;
        return `<button type="button" data-how="${k}" class="${k === how ? "on" : ""}" aria-pressed="${k === how}">${n}${m && k !== how ? ` <i>${m} new</i>` : ""}</button>`; }).join("")}</div>
        ${kept.length ? `<button type="button" class="linkish" data-do="arrange" aria-pressed="${!!state.arranging}">${state.arranging ? "Done" : "Rearrange"}</button>` : ""}</div>
      ${fresh.length ? `<section class="bg-new"><div class="bg-new-h"><b>${fresh.length} new ${fresh.length === 1 ? W.one : W.some}</b><button type="button" class="linkish" data-do="all">${fresh.length === 1 ? W.on : "Put them all up"}</button></div>
        <div class="bg-tray">${fresh.map((b) => badgeBtn(b, "bg-t")).join("")}</div><p class="hint">Drag one into place, or tap it to see more.</p></section>` : ""}
      ${state.arranging ? `<p class="hint">Drag to move them. ${how === "run" ? "Drop one on another to swap them." : ""}</p>` : ""}
      ${how === "walk" ? `<div class="bg-bag${state.arranging ? " arranging" : ""}" data-drop="walk">${BAG_ART}${kept.map((b) => badgeBtn(b, "bg-p", `left:${b.saved.x}%;top:${b.saved.y / BAG.h * 100}%;width:${size}%;--r:${b.saved.r || 0}deg`)).join("")}</div>`
        : `<div class="bg-wall${state.arranging ? " arranging" : ""}" data-drop="run">${Array.from({ length: rows }, (_, r) => `<div class="bg-row">${Array.from({ length: WALL_COLS }, (_, c) => { const s = r * WALL_COLS + c, b = slots.get(s);
          return `<div class="bg-cell" data-slot="${s}">${b ? badgeBtn(b, "bg-m") : ""}</div>`; }).join("")}</div>`).join("")}</div>`}
      ${!all.length ? `<p class="empty">You'll earn a ${W.one} the first time you ${how} somewhere of note: a new country, city, national park or well-known landmark.</p>` : ""}
      ${no.length ? `<details class="bg-no"${putAway ? " open" : ""}><summary>${no.length} you said no to</summary><div class="bg-tray">${no.map((b) => badgeBtn(b, "bg-t")).join("")}</div></details>` : ""}
      ${state.places.waiting ? `<p class="hint">Still looking up ${plural(state.places.waiting, "area")} on your routes, so there may be more to come.</p>` : ""}
      <p class="hint">Countries, cities, national parks, airports and landmarks with a Wikipedia page earn a badge. You can make one for anywhere else from <a href="#/places">Places</a>.</p>`;
    if (tray) { const t = host.querySelector(".bg-new .bg-tray"); if (t) t.scrollLeft = tray; }
    const just = state.justHung; state.justHung = null;
    if (just) { const el = [...host.querySelectorAll(".bg-p, .bg-m")].find((x) => x.dataset.key === just); el?.classList.add("just"); requestAnimationFrame(() => el?.scrollIntoView({ block: "center" })); }      // after the page has gone to its top
  }
  const badgeWhen = (b) => { if (!b.acts.length) return ""; const [k, d] = b.acts[0], W = BADGE_HOW[b.key.split("|")[0]], n = b.acts.length;
    return `You first ${W.did} here on ${dfmt(new Date(d + "T00:00"), { day: "numeric", month: "long", year: "numeric" })}${n > 1 ? `, and ${n - 1} ${n === 2 ? "time" : "times"} since` : ""}.${findAct(k.slice(k.indexOf(":") + 1)) ? ` <button type="button" class="linkish" data-act="${escapeHtml(k)}">See it</button>` : ""}`; };
  // one badge, large. queue: the other new ones to go through after it
  function openBadge(b, queue = null) {
    const p = openPanel("gbadge"), sheet = p.firstElementChild, how = b.key.split("|")[0], W = BADGE_HOW[how], back = document.activeElement;
    const close = () => { closePanel(p); removeEventListener("keydown", esc); back?.focus?.(); };
    const esc = (e) => { if (e.key === "Escape") close(); };
    addEventListener("keydown", esc);
    const total = queue ? queue.length + 1 : 0; let left = queue || [];
    const draw = () => {
      const kept = b.saved && !b.saved.no;
      sheet.innerHTML = `<button type="button" class="bx" data-a="close" aria-label="Close">✕</button>
        ${b.saved ? "" : `<p class="bg-k">New ${W.one}${total > 1 ? ` · ${total - left.length} of ${total}` : ""}</p>`}
        <div class="bg-big${b.saved ? "" : " pop"}">${Badges.svg(b.p, how)}</div><h3>${escapeHtml(b.p.name)}</h3>
        <p>${b.p.group === "country" ? "Country" : placeKind(b.p)}${b.p.country && b.p.group !== "country" ? ` · ${escapeHtml(b.p.country)}` : ""}<br>${badgeWhen(b)}</p>
        <div class="gc-opts">${kept ? `<button type="button" data-a="move">Move it</button><button type="button" data-a="no">Take it down</button>`
          : `<button type="button" class="primary" data-a="put">${W.on}</button><button type="button" data-a="where">Choose where it goes</button>${b.saved ? "" : `<button type="button" data-a="no">No thanks</button>`}`}</div>`;
      sheet.querySelector(".primary, [data-a=move]").focus({ preventScroll: true });
    };
    const next = (put) => { if (left.length) { b = left[0]; left = left.slice(1); draw(); return; } close(); if (put && queue) location.hash = `#/badges/${how}`; };
    p.addEventListener("click", (e) => {
      if (e.target === p) return close();
      const t = e.target.closest("button"); if (!t) return;
      if (t.dataset.act) { const [k, id] = t.dataset.act.split(/:(.*)/); close(); (k === "walk" ? openWalk : openRun)(id); return; }
      const a = t.dataset.a;
      if (a === "close") close();
      else if (a === "no") { saveBadges({ [b.key]: withPlace(b, { no: true }) }); next(false); }
      else if (a === "put") { state.justHung = b.key; placeAll(how, [b]); next(true); }
      else if (a === "move" || a === "where") { close(); state.arranging = a === "move"; if (a === "where" && b.saved) { placeAll(how, [b]); state.arranging = true; }
        location.hash = `#/badges/${how}`; renderBadges(); [...document.querySelectorAll("#badges [data-key]")].find((x) => x.dataset.key === b.key)?.scrollIntoView({ block: "center", inline: "center" }); }
    });
    draw();
  }
  (() => {
    const host = $("#badges");
    let wasDrag = false;
    host.addEventListener("click", (e) => {
      if (wasDrag) { wasDrag = false; e.preventDefault(); return; }
      const t = e.target.closest("button"); if (!t) return;
      const how = badgeHow();
      if (t.dataset.how) { state.arranging = false; location.hash = `#/badges/${t.dataset.how}`; return; }
      if (t.dataset.do === "arrange") { state.arranging = !state.arranging; renderBadges(); return; }
      if (t.dataset.do === "all") { placeAll(how, newBadges(how)); return; }
      const b = badgesOf(how).find((x) => x.key === t.dataset.key); if (b) openBadge(b);
    });
    host.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-key]")) e.preventDefault(); });      // a long press while dragging
    // Dragging: from the tray any time, and on the bag or wall with a mouse, or by touch once Rearrange is on (so a swipe
    // there scrolls the page as usual)
    host.addEventListener("pointerdown", (e) => {
      wasDrag = false;
      const el = e.target.closest("[data-key]"); if (!el || e.button || host._drag) return;
      const placed = el.matches(".bg-p, .bg-m"); if (placed && e.pointerType !== "mouse" && !state.arranging) return;
      const how = badgeHow(), b = badgesOf(how).find((x) => x.key === el.dataset.key), x0 = e.clientX, y0 = e.clientY, id = e.pointerId; if (!b) return;
      const d = host._drag = { x: x0, y: y0 };
      let ghost = null, over = null, raf = 0;
      const target = () => { const at = document.elementFromPoint(d.x, d.y)?.closest("[data-drop]"); if (!at) return null; if (how === "walk") return at;
        return [...at.querySelectorAll(".bg-cell")].reduce((m, c) => { const r = c.getBoundingClientRect(), q = Math.hypot(r.left + r.width / 2 - d.x, r.top + r.height / 2 - d.y); return !m || q < m.q ? { q, c } : m; }, null)?.c; };
      const show = () => { ghost.style.transform = `translate(${d.x}px, ${d.y}px) translate(-50%, -50%)`; const t = target(); if (t !== over) { over?.classList.remove("over"); t?.classList.add("over"); over = t; } };
      const roll = () => { const edge = 70, v = d.y < edge ? d.y - edge : d.y > innerHeight - edge ? d.y - innerHeight + edge : 0; if (v) { scrollBy(0, v / 5); show(); } raf = requestAnimationFrame(roll); };
      const move = (ev) => {
        if (ev.pointerId !== id) return;
        d.x = ev.clientX; d.y = ev.clientY;
        if (!ghost) {
          if (Math.hypot(d.x - x0, d.y - y0) < 7) return;
          ghost = document.createElement("div"); ghost.className = "bg-ghost"; ghost.append(el.querySelector("svg").cloneNode(true));
          const area = host.querySelector("[data-drop]").getBoundingClientRect().width;
          ghost.style.width = `${how === "walk" ? area * patchSize(keptBadges(how).length + (placed ? 0 : 1)) / 100 : area / WALL_COLS * .86}px`;
          document.body.append(ghost); el.classList.add("lifted"); raf = requestAnimationFrame(roll);
        }
        show();
      };
      const end = (ev) => {
        if (ev.pointerId !== id) return;
        removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
        host._drag = null; cancelAnimationFrame(raf);
        if (!ghost) { renderBadges(); return; }
        const t = ev.type === "pointerup" ? target() : null;
        ghost.remove(); over?.classList.remove("over"); el.classList.remove("lifted");
        wasDrag = true; setTimeout(() => { wasDrag = false; }, 50);       // the click that follows isn't a tap
        if (!t) { renderBadges(); return; }
        state.justHung = b.key;
        if (how === "walk") {
          const r = t.getBoundingClientRect(), within = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
          saveBadges({ [b.key]: withPlace(b, { x: +within((d.x - r.left) / r.width * 100, BAG.x).toFixed(1), y: +within((d.y - r.top) / r.height * BAG.h, BAG.y).toFixed(1), r: placed ? b.saved.r : Math.round(Math.random() * 18 - 9) }) });
          return;
        }
        const slot = +t.dataset.slot, there = keptBadges(how).find((x) => x.saved.slot === slot && x.key !== b.key), out = { [b.key]: withPlace(b, { slot }) };
        if (there) out[there.key] = withPlace(there, placed ? { slot: b.saved.slot } : freeSpots(how, 1)[0]);
        saveBadges(out);
      };
      addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    });
  })();

  // ---------- Year in review: each year of your running, counted from your first run (review.py) ----------
  function loadReview() {
    if (!state.review) savedCopy("/api/review").then((b) => { if (b && !state.review) { state.review = b; render(); } });
    return fetch("/api/review").then((r) => (r.ok ? r.json() : null)).then((b) => { if (b) { state.review = b; render(); } }).catch(() => {});
  }
  const EFFORT_NAMES = [["1k", "1 km"], ["1mi", "1 mile"], ["5k", "5 km"], ["10k", "10 km"], ["half", "Half marathon"], ["marathon", "Marathon"]];
  const UNIT_WORD = () => (state.unit === "km" ? "kilometres" : "miles");
  // a year's numbers (one year counted from your first run, see review.py)
  function reviewData(y) {
    const start = new Date(y.start + "T00:00"), last = new Date(y.end + "T00:00"), end = new Date(last); end.setDate(end.getDate() + 1);
    const inYear = (x) => x.date >= start && x.date < end;
    const runs = allRuns().filter(inYear), walks = allWalks().filter(inYear), gym = allSessions().filter(inYear);
    const sum = (xs, k) => xs.reduce((t, x) => t + (x[k] || 0), 0);
    const D = { y, start, last, end, runs, walks, gym, sum };
    D.dist = sum(runs, "distance_m"); D.time = sum(runs, "duration_s"); D.climb = sum(runs, "elevation_m");
    D.active = new Set([...runs, ...walks, ...gym].map((x) => dayKey(x.date))).size;
    D.first = allRuns().reduce((m, r) => (!m || r.date < m.date ? r : m), null);
    D.longest = runs.reduce((m, r) => (!m || r.distance_m > m.distance_m ? r : m), null);
    D.months = [...Array(12)].map((_, i) => { const a = new Date(start.getFullYear(), start.getMonth() + i, 1), b = new Date(a.getFullYear(), a.getMonth() + 1, 1);
      return { a, m: sum(runs.filter((r) => r.date >= a && r.date < b), "distance_m"), gym: gym.filter((g) => g.date >= a && g.date < b).length }; });
    D.bestMonth = D.months.reduce((m, x) => (x.m > m.m ? x : m));
    const weeks = new Map(); runs.forEach((r) => { const k = dayKey(mondayOf(r.date)); weeks.set(k, (weeks.get(k) || 0) + r.distance_m); });
    D.bestWeek = [...weeks].reduce((m, x) => (x[1] > (m?.[1] || 0) ? x : m), null);
    // a run's time for a distance: its best effort, or the whole run when it's about that long (an effort's time can
    // include stops that the run's own moving time leaves out)
    const ED = { "1k": 1000, "1mi": 1609.344, "5k": 5000, "10k": 10000, half: 21097.5, marathon: 42195 };
    const at = (r, k) => { if (noPace(r)) return null;          // hand-entered, or left out of pace stats (bad GPS)
      const ts = [r.efforts?.[k], Math.abs(r.distance_m / ED[k] - 1.01) <= 0.04 && r.duration_s].filter(Boolean);
      return ts.length ? Math.min(...ts) : null; };
    const bestOf = (rs, k) => rs.reduce((m, r) => { const s = at(r, k); return s && (!m || s < m.s) ? { s, r } : m; }, null);
    const before = allRuns().filter((r) => r.date < start);
    D.fast = EFFORT_NAMES.map(([k, n]) => { const b = bestOf(runs, k), was = bestOf(before, k); return b && { n, b, pb: !was || b.s < was.s }; }).filter(Boolean);
    D.races = runs.filter((r) => r.all_out);
    const wk = new Set([...runs, ...gym].map((x) => dayKey(mondayOf(x.date))));
    let going = 0; D.streak = 0;
    for (const d = mondayOf(start); d < end; d.setDate(d.getDate() + 7)) { going = wk.has(dayKey(d)) ? going + 1 : 0; D.streak = Math.max(D.streak, going); }
    const most = (f) => { const m = new Map(); runs.forEach((r) => m.set(f(r), (m.get(f(r)) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1])[0]; };
    if (runs.length) {
      D.favDay = most((r) => r.date.getDay());
      D.when = most((r) => { const h = r.date.getHours(); return h < 11 ? "morning" : h < 14 ? "lunchtime" : h < 17 ? "afternoon" : "evening"; });
    }
    D.hist = gym.length ? exerciseHistory(gym) : [];
    D.gains = D.hist.filter((h) => h.weighted && h.log.length >= 3 && h.log[0].best > 0).map((h) => ({ h, a: h.log[0].best, b: Math.max(...h.log.map((l) => l.best)) }))
      .filter((x) => x.b > x.a).sort((p, q) => q.b / q.a - p.b / p.a).slice(0, 3);
    D.longWalk = walks.reduce((m, w) => (!m || w.distance_m > m.distance_m ? w : m), null);
    D.hillWalk = walks.reduce((m, w) => ((w.elevation_m || 0) > (m?.elevation_m || 0) ? w : m), null);
    const shoes = new Map(); runs.forEach((r) => { if (r.shoe) shoes.set(r.shoe, (shoes.get(r.shoe) || 0) + r.distance_m); });
    D.shoes = [...shoes].sort((a, b) => b[1] - a[1]);
    D.photos = [...runs.map((r) => [`run:${r.id}`, r]), ...walks.map((w) => [`walk:${w.id}`, w]), ...gym.map((g) => [`gym:${g.id}`, g])]
      .sort((a, b) => a[1].date - b[1].date).flatMap(([k]) => mediaOf(k).filter((m) => !m.pending && m.kind !== "video"));
    // badges earned this year (by when you first ran or walked there), apart from those you said no to
    const from = dayKey(start), to = dayKey(end);
    [D.medals, D.patches] = ["run", "walk"].map((how) => badgesOf(how).filter((b) => b.acts.length && b.acts[0][1] >= from && b.acts[0][1] < to && !b.saved?.no).map((b) => ({ how, p: b.p })));
    // goals: those hit this year, and those set this year
    D.goalsHit = (state.goals || []).filter((g) => g.hit && inYear({ date: parseDate(g.hit.start) }));
    D.goalsSet = (state.goals || []).filter((g) => inYear({ date: new Date(g.since) }) || D.goalsHit.includes(g));
    return D;
  }

  // ----- the pages: each is drawn on a 1080×1920 canvas, so what you see is exactly the picture you share -----
  const RW = 1080, RH = 1920, RM = 96, FONT = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", system-ui, sans-serif';
  const PALETTES = [["#fc5200", "#d4246b"], ["#2b59ff", "#8b3bd6"], ["#0f9d74", "#1d5fbf"], ["#ff8a00", "#e5384f"], ["#7b2ff7", "#f107a3"],
    ["#00a3c4", "#3a47d5"], ["#e8453c", "#7a1fa2"], ["#1c8c5e", "#b3a300"], ["#ff4f7b", "#ff9a3c"], ["#4458f5", "#14b8a6"]];
  const plainText = (s) => String(s ?? "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const runName = (r) => r.title || r.name || "Run";
  const short = (name) => name.replace(/\s*\([^)]*\)\s*$/, "");      // "Bench Press (Dumbbell)" → "Bench Press"
  function reviewPages(D) {
    const P = [], u = state.unit, Y = D.y.name, n = (x) => Math.round(x).toLocaleString();
    const km = (m, dp = 0) => `${(+dist(m, dp)).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })} ${u}`;
    const hrs = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`; };
    const day = (d, o = { day: "numeric", month: "long" }) => dfmt(d, o);
    const add = (p) => P.push({ ...p, pal: PALETTES[P.length % PALETTES.length] });
    add({ alt: `${Y}: your running year in review`, draw: (c) => {
      c.kicker("RUN LOG", 360); c.big(Y, 560, 190); c.line("Your running year in review", 700, 56, 600);
      c.line(`${day(D.start, { day: "numeric", month: "short", year: "numeric" })} – ${day(D.last, { day: "numeric", month: "short", year: "numeric" })}`, 790, 44, 400, 0.85);
      c.line("Tap to start", 1560, 40, 600, 0.75); } });
    if (D.runs.length) add({ alt: `You ran ${km(D.dist)} in ${D.runs.length} runs`, draw: (c) => {
      c.kicker("THIS YEAR YOU RAN", 420); c.big((+dist(D.dist, 0)).toLocaleString(), 640, 260); c.line(UNIT_WORD(), 740, 64, 700);
      let y = c.para(`in ${plural(D.runs.length, "run")}. That's ${hrs(D.time)} on your feet.`, 900, 58, 500);
      if (D.climb > 200) c.para(`You climbed ${n(D.climb)} m on the way: ${(D.climb / 1345).toFixed(1)} times up Ben Nevis.`, y + 60, 46, 500, 0.9); } });
    // everything together, when there's more than running
    if (D.walks.length || D.gym.length) add({ alt: `Your whole year: ${plural(D.active, "active day")}`, draw: (c) => {
      c.kicker("YOUR WHOLE YEAR", 360); c.big(String(D.active), 600, 260); c.line(D.active === 1 ? "active day" : "active days", 700, 64, 700);
      let y = c.para(`with a run, a walk or a gym session. That's ${hrs(D.sum([...D.runs, ...D.walks, ...D.gym], "duration_s"))} in all.`, 750, 52, 500, 0.9) + 90;
      for (const [name, xs, sub] of [["Running", D.runs, `${plural(D.runs.length, "run")} · ${km(D.dist)}`],
        ["Walking", D.walks, `${plural(D.walks.length, "walk")} · ${km(D.sum(D.walks, "distance_m"))}`],
        ["Gym", D.gym, plural(D.gym.length, "session")]]) if (xs.length) y = c.row("", name, hrs(D.sum(xs, "duration_s")), y, false, sub); } });
    if (D.y.n === 1 && D.first && D.longest && D.runs.length > 1) add({ alt: "Where it started", draw: (c) => {
      c.kicker("WHERE IT STARTED", 360);
      let y = c.para(`${day(D.first.date)}: ${runName(D.first)}.`, 470, 60, 700);
      c.big(km(D.first.distance_m, 2), y + 170, 130); c.line(`at ${fmtPace(paceSec(D.first))} /${u}`, y + 250, 48, 500, 0.85);
      c.kicker("YOUR LONGEST SINCE", y + 440); c.big(km(D.longest.distance_m, 1), y + 620, 130);
      y = c.para(`${runName(D.longest)}, ${day(D.longest.date)}.`, y + 720, 48, 500, 0.9);
      const x = D.longest.distance_m / D.first.distance_m; if (x >= 2) c.para(`${x.toFixed(0)} times further than where you started.`, y + 40, 48, 700); } });
    if (D.runs.length) add({ alt: `Month by month: biggest month ${day(D.bestMonth.a, { month: "long" })}`, draw: (c) => {
      c.kicker("MONTH BY MONTH", 300); c.bars(D.months, 420, 760);
      c.kicker("BIGGEST MONTH", 1360); c.line(`${day(D.bestMonth.a, { month: "long" })} · ${km(D.bestMonth.m)}`, 1440, 64, 800);
      if (D.bestWeek) { c.kicker("BIGGEST WEEK", 1580); c.line(`${day(new Date(D.bestWeek[0] + "T00:00"), { day: "numeric", month: "long" })} · ${km(D.bestWeek[1], 1)}`, 1660, 64, 800); } } });
    if (D.runs.some((r) => r.track)) add({ alt: "Everywhere you ran", places: `/api/review/${D.y.n}/places`, draw: (c, a) => {
      const L = a.placeList; c.kicker("EVERYWHERE YOU RAN", 260);
      if (!L?.length) { c.para("The map couldn't load. Open this page again when you're online.", 340, 52, 600); return; }
      for (const p of L) p.name ||= day(new Date(p.routes[0].date + "T00:00"), { day: "numeric", month: "short" });
      c.big(L.length > 1 ? `${L.length} places` : L[0].name, 400, 130);
      c.places(a, 450); } });
    if (D.medals.length + D.patches.length) { const all = D.medals.length + D.patches.length;
      // more than fit: the countries, cities and best-known places first, still in the order you went
      const top = (bs, most) => { if (bs.length <= most) return bs;
        const rank = (b) => (b.p.group === "country" ? 0 : b.p.group === "town" ? 1 : ["National park", "Airport"].includes(b.p.kind) ? 2 : 3);
        const keep = new Set([...bs].sort((x, y) => rank(x) - rank(y)).slice(0, most)); return bs.filter((b) => keep.has(b)); };
      const sets = [["medal", D.medals, 48], ["patch", D.patches, 24]].filter(([, bs]) => bs.length)
        .map(([what, bs, most]) => ({ what, label: `${bs.length} ${what === "medal" ? (bs.length === 1 ? "MEDAL" : "MEDALS") : bs.length === 1 ? "PATCH" : "PATCHES"} ${what === "medal" ? "FROM RUNS" : "FROM WALKS"}${bs.length > most ? ` · ${most} SHOWN` : ""}`, list: top(bs, most) }));
      add({ alt: `Badges: ${plural(D.medals.length, "medal")} and ${D.patches.length} ${D.patches.length === 1 ? "patch" : "patches"}`, badges: sets, draw: (c) => {
        c.kicker("PLACES YOU COLLECTED", 260); c.big(plural(all, "badge"), 400, 130); c.badges(sets, 460); } }); }
    if (D.goalsSet.length) add({ alt: `Goals: ${D.goalsHit.length} hit`, draw: (c) => {
      c.kicker("YOUR GOALS", 300); c.big(`${D.goalsHit.length} hit`, 470, 150);
      // a trophy for each, filling one after another: full for a goal hit, part-full for the one you're on
      const cur = currentGoal();
      c.trophies(D.goalsSet.slice(0, 6).map((g) => ({ label: g.label, hit: !!g.hit,
        p: g.hit ? 1 : g === cur ? Math.min(0.99, goalCloseness(g, goalProgress(g))) : 0,
        sub: g.hit ? `Hit ${day(parseDate(g.hit.start), { day: "numeric", month: "short" })}` : g === cur ? "Still to come" : "Not yet" })), 620);
    } });
    for (const g of D.goalsHit) add({ alt: `Goal hit: ${g.label}`, track: g.hit.track, draw: (c, a) => {
      c.kicker("GOAL HIT", 260); let y = c.para(g.label, 340, 86, 800);
      y = c.para(`${day(parseDate(g.hit.start), { weekday: "long", day: "numeric", month: "long" })} · ${g.hit.title || "Run"}`, y + 20, 46, 500, 0.9);
      c.stats([["Distance", km(g.hit.distance_m, 2)], ["Time", fmtDur(g.hit.time_s || g.hit.duration_s || 0)]], y + 60);
      if (a.track) c.route(a.track, RM, y + 260, RW - 2 * RM, RH - (y + 260) - 220); } });
    if (D.fast.length) add({ alt: "Your fastest this year", draw: (c) => {
      c.kicker("YOUR FASTEST THIS YEAR", 300); let y = 420;
      for (const f of D.fast) y = c.row(f.pb ? "PB" : "", f.n, fmtDur(Math.round(f.b.s)), y, f.pb, `${runName(f.b.r)} · ${day(f.b.r.date, { day: "numeric", month: "short" })}`);
    } });
    if (D.races.length) add({ alt: `${plural(D.races.length, "race")}`, draw: (c) => {
      c.kicker(D.races.length === 1 ? "YOUR RACE" : "YOUR RACES", 300); c.big(String(D.races.length), 470, 170); let y = 560;
      for (const r of D.races.slice(0, 6)) y = c.row("", runName(r), fmtDur(r.duration_s), y, false, `${day(r.date, { day: "numeric", month: "short" })} · ${km(r.distance_m, 2)}`);
    } });
    if (D.when) add({ alt: `You're a ${D.when[0]} runner`, draw: (c) => {
      c.kicker("YOUR HABITS", 300); let y = c.para(`You're a ${D.when[0]} runner`, 400, 100, 800);
      y = c.para(`${Math.round((D.when[1] / D.runs.length) * 100)}% of your runs.`, y + 10, 52, 500, 0.9);
      c.kicker("FAVOURITE DAY", y + 140); c.line(new Date(2024, 0, 7 + D.favDay[0]).toLocaleDateString(undefined, { weekday: "long" }), y + 240, 84, 800);
      c.kicker("LONGEST STREAK", y + 400); c.line(`${plural(D.streak, "week")} in a row`, y + 500, 84, 800);
      c.line("with a run or a gym session", y + 570, 40, 500, 0.8); } });
    if (D.gym.length) add({ alt: `In the gym: ${D.gym.length} sessions`, draw: (c) => {
      c.kicker("IN THE GYM", 300); c.big(String(D.gym.length), 470, 170); const sets = D.sum(D.gym, "sets"), vol = D.sum(D.gym, "volume_kg");
      c.line(`${D.gym.length === 1 ? "session" : "sessions"}${sets ? `, ${plural(sets, "set")}` : ""}`, 550, 56, 600);
      c.stats([["Time", hrs(D.sum(D.gym, "duration_s"))], vol ? ["Lifted", `${(wt(vol) / 1000).toFixed(1)} ${u === "km" ? "tonnes" : "k lb"}`] : null].filter(Boolean), 640);
      let y = 900;
      if (D.gains.length) { c.kicker("BIGGEST GAINS", y); y += 70; for (const x of D.gains) y = c.row("↑", short(x.h.name), `${Math.round(wt(x.a))} → ${wtTxt(x.b, 0)}`, y, true); }
      else if (D.hist.length) { c.kicker("MOST DONE", y); y += 70; for (const h of D.hist.slice(0, 3)) y = c.row("", short(h.name), plural(h.log.length, "session"), y); }
      c.kicker("SESSIONS BY MONTH", 1385); c.bars(D.months.map((x) => ({ a: x.a, m: x.gym, label: x.gym || "" })), 1470, 185);
    } });
    if (D.walks.length) add({ alt: `Walks and hikes: ${D.walks.length}`, track: D.longWalk.track, draw: (c, a) => {
      const steps = D.sum(D.walks, "steps"), L = D.longWalk, H = D.hillWalk;
      c.kicker("WALKS AND HIKES", 300); c.big(km(D.sum(D.walks, "distance_m")), 500, 170);
      c.line(`on ${plural(D.walks.length, "walk")}`, 590, 56, 600);
      c.stats([["Time", hrs(D.sum(D.walks, "duration_s"))], ["Climb", elev(D.sum(D.walks, "elevation_m"))], steps ? ["Steps", n(steps)] : null].filter(Boolean), 660);
      let y = 860;
      if (H && H !== L) y = c.row("", plainText(H.label), elev(H.elevation_m), y, false, `Most climb · ${day(H.date)}`);
      y = c.row("", plainText(L.label), km(L.distance_m, 1), y, false, `Longest${H === L ? ", and most climb" : ""} · ${day(L.date)}`);
      if (a.track) c.route(a.track, RM, y + 10, RW - 2 * RM, RH - (y + 10) - 220); } });       // the longest one's
    if (D.shoes.length) add({ alt: "Your shoes", draw: (c) => {
      c.kicker("YOUR SHOES", 300); let y = 420;
      for (const [id, m] of D.shoes.slice(0, 6)) y = c.row("", shoeName(id) || "Shoe", km(m), y);
    } });
    if (D.photos.length) {
      const pick = D.photos.length <= 6 ? D.photos : [...Array(6)].map((_, i) => D.photos[Math.round((i * (D.photos.length - 1)) / 5)]);
      add({ alt: `${plural(D.photos.length, "photo")}`, photos: pick, draw: (c, a) => {
        c.kicker("YOUR YEAR IN PHOTOS", 260); c.line(plural(D.photos.length, "photo"), 340, 56, 700); c.grid(a.photos || [], 420); } });
    }
    add({ alt: `${Y} in numbers`, summary: true, draw: (c) => {
      c.kicker(`${Y.toUpperCase()} IN NUMBERS`, 260);
      c.tiles([["Active days", String(D.active)], ["Runs", String(D.runs.length)], ["Distance run", km(D.dist)], ["Time running", hrs(D.time)], ["Longest run", D.longest ? km(D.longest.distance_m, 1) : "–"],
        ["Biggest month", D.runs.length ? day(D.bestMonth.a, { month: "long" }) : "–"], ["Streak", plural(D.streak, "week")],
        ["Goals hit", String(D.goalsHit.length)], ["Distance walked", km(D.sum(D.walks, "distance_m"))], ["Gym sessions", String(D.gym.length)]], 330); } });
    return P;
  }
  // the drawing kit a page uses, on a 1080×1920 canvas. `t` is how long the page has been showing (ms): each thing
  // drawn takes the next place in line and comes in after the one before (fading and sliding up, numbers counting,
  // bars growing, the route drawing itself). Infinity draws the finished page: thumbnails and shared pictures.
  const ANIM_STEP = 110, ANIM_LEN = 560, ANIM_START = 120, ROUTE_LEN = 1500;
  const easeOut = (x) => 1 - (1 - x) ** 3;
  // "1,138" at 40% is "455": the number in a string, counted up (times like 5:37:03 aren't counted)
  const countUp = (s, p) => (p >= 1 || /\d:\d/.test(s) ? s : s.replace(/\d[\d,]*(\.\d+)?/, (m) => {
    const dp = (m.split(".")[1] || "").length;
    return (parseFloat(m.replace(/,/g, "")) * p).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp, useGrouping: m.includes(",") });
  }));
  function painter(ctx, pal, t = Infinity) {
    let slot = 0;
    const at = () => ANIM_START + slot++ * ANIM_STEP;                       // when the next thing starts
    const prog = (start, len = ANIM_LEN) => (t === Infinity ? 1 : easeOut(Math.min(1, Math.max(0, (t - start) / len))));
    // draw with this much of the way in: faded and lower (or further right) until it's there
    const enter = (p, fn, dx = 0, dy = 46) => { if (p <= 0) return; ctx.save(); ctx.globalAlpha = p; ctx.translate((1 - p) * dx, (1 - p) * dy); fn(); ctx.restore(); };
    const set = (size, weight = 700, alpha = 1) => { ctx.font = `${weight} ${size}px ${FONT}`; ctx.fillStyle = `rgba(255,255,255,${alpha})`; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; };
    const wrap = (s, maxW) => { const words = String(s).split(/\s+/), lines = []; let cur = "";
      for (const w of words) { const x = cur ? `${cur} ${w}` : w; if (ctx.measureText(x).width > maxW && cur) { lines.push(cur); cur = w; } else cur = x; }
      if (cur) lines.push(cur); return lines; };
    const fit = (s, size, weight, maxW) => { let z = size; set(z, weight); while (z > 24 && ctx.measureText(s).width > maxW) { z -= 4; set(z, weight); } return z; };
    function round(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
    const c = {
      kicker: (s, y) => enter(prog(at()), () => { set(34, 800, 0.85); ctx.letterSpacing = "4px"; ctx.fillText(s, RM, y); ctx.letterSpacing = "0px"; }),
      // a big number: in quickly, then counting up to its value
      big: (s, y, size) => { const start = at(), p = prog(start, 260), n = prog(start, 1100);
        enter(p, () => { fit(s, size, 900, RW - 2 * RM); ctx.fillText(countUp(s, n), RM, y); }); },
      line: (s, y, size, weight = 700, a = 1) => enter(prog(at()), () => { fit(s, size, weight, RW - 2 * RM); ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.fillText(s, RM, y); }),
      para: (s, y, size, weight = 700, a = 1) => { set(size, weight, a); const lines = wrap(s, RW - 2 * RM); let yy = y;
        for (const l of lines) { yy += size * 1.18; const ly = yy; enter(prog(at()), () => { set(size, weight, a); ctx.fillText(l, RM, ly); }); }
        return yy; },
      row: (mark, label, value, y, hi = false, sub = "") => {
        const h = sub ? 150 : 118;
        enter(prog(at()), () => {
          ctx.fillStyle = "rgba(255,255,255,.14)"; round(RM, y, RW - 2 * RM, h - 18, 28); ctx.fill();
          let x = RM + 36;
          if (mark) { ctx.fillStyle = hi ? "#fff" : "rgba(255,255,255,.35)"; round(x, y + (h - 18) / 2 - 34, 68, 68, 34); ctx.fill();
            set(mark.length > 1 ? 26 : 36, 900); ctx.fillStyle = hi ? pal[0] : "#fff"; ctx.textAlign = "center"; ctx.fillText(mark, x + 34, y + (h - 18) / 2 + (mark.length > 1 ? 10 : 13)); x += 96; }
          set(44, 800); const vw = ctx.measureText(value).width, room = RW - RM - 36 - vw - 40 - x;
          set(40, 700); let l = label; while (ctx.measureText(l).width > room && l.length > 3) l = l.slice(0, -2) + "…";
          ctx.fillText(l, x, y + (sub ? 62 : 70));
          if (sub) { set(30, 500, 0.8); let s2 = sub; while (ctx.measureText(s2).width > room && s2.length > 3) s2 = s2.slice(0, -2) + "…"; ctx.fillText(s2, x, y + 108); }
          set(44, 800); ctx.textAlign = "right"; ctx.fillText(value, RW - RM - 36, y + (sub ? 82 : 72)); ctx.textAlign = "left";
        }, 90, 0);
        return y + h; },
      stats: (pairs, y) => { const w = (RW - 2 * RM) / pairs.length;
        pairs.forEach(([k, v], i) => { const start = at();
          enter(prog(start), () => { set(32, 700, 0.8); ctx.fillText(k.toUpperCase(), RM + i * w, y + 40); fit(v, 76, 900, w - 30); ctx.fillText(countUp(v, prog(start, 1000)), RM + i * w, y + 130); }); }); },
      tiles: (pairs, y) => { const w = (RW - 2 * RM - 30) / 2, h = Math.min(300, (RH - 200 - y) / Math.ceil(pairs.length / 2) - 30);
        pairs.forEach(([k, v], i) => { const x = RM + (i % 2) * (w + 30), yy = y + Math.floor(i / 2) * (h + 30), start = at();
          enter(prog(start), () => { ctx.fillStyle = "rgba(255,255,255,.14)"; round(x, yy, w, h, 32); ctx.fill();
            set(30, 700, 0.8); ctx.fillText(k.toUpperCase(), x + 36, yy + h * 0.27); fit(v, 84, 900, w - 72); ctx.fillText(countUp(v, prog(start, 1000)), x + 36, yy + h * 0.67); }); }); },
      // the months, growing from the bottom one after another (with its label above, if it has one)
      bars: (months, y, h) => { const top = Math.max(1, ...months.map((x) => x.m)), gap = 18, bw = (RW - 2 * RM - gap * 11) / 12, best = months.reduce((m, x) => (x.m > m.m ? x : m)), start = at();
        months.forEach((x, i) => { const p = prog(start + i * 70, 700), bh = Math.max(8, (x.m / top) * h) * p, bx = RM + i * (bw + gap);
          if (p <= 0) return;
          ctx.fillStyle = x === best ? "#fff" : "rgba(255,255,255,.45)"; round(bx, y + h - bh, bw, bh, Math.min(14, bh / 2)); ctx.fill();
          ctx.globalAlpha = p; set(32, 700, 0.85); ctx.textAlign = "center"; ctx.fillText(dfmt(x.a, { month: "narrow" }), bx + bw / 2, y + h + 56); if (x.label) ctx.fillText(String(x.label), bx + bw / 2, y + h - bh - 14); ctx.textAlign = "left"; ctx.globalAlpha = 1; });
        slot += 5; },
      // the route drawing itself from start to finish, then the finish dot
      route: (pts, x, y, w, h) => { if (!pts || pts.length < 2 || h < 200) return;
        const start = at(), box = prog(start), p = t === Infinity ? 1 : Math.min(1, Math.max(0, (t - start - 200) / ROUTE_LEN));
        const k = Math.cos((pts[0][0] * Math.PI) / 180), xs = pts.map((q) => q[1] * k), ys = pts.map((q) => -q[0]);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], pad = 40;
        const s = Math.min((w - 2 * pad) / Math.max(1e-9, x1 - x0), (h - 2 * pad) / Math.max(1e-9, y1 - y0));
        const ox = x + (w - (x1 - x0) * s) / 2, oy = y + (h - (y1 - y0) * s) / 2, X = (i) => ox + (xs[i] - x0) * s, Y = (i) => oy + (ys[i] - y0) * s;
        enter(box, () => { ctx.fillStyle = "rgba(0,0,0,.16)"; round(x, y, w, h, 40); ctx.fill(); }, 0, 0);
        const upto = Math.max(1, Math.round(easeInOut(p) * (xs.length - 1)));
        if (p > 0) { ctx.beginPath(); for (let i = 0; i <= upto; i++) i ? ctx.lineTo(X(i), Y(i)) : ctx.moveTo(X(i), Y(i));
          ctx.lineWidth = 12; ctx.lineJoin = ctx.lineCap = "round"; ctx.strokeStyle = "#fff"; ctx.stroke(); }
        const dot = (i, f, r) => { ctx.beginPath(); ctx.arc(X(i), Y(i), r, 0, 7); ctx.fillStyle = f; ctx.fill(); ctx.lineWidth = 6; ctx.strokeStyle = "#fff"; ctx.stroke(); };
        if (box > 0) dot(0, "#1fa45a", 18 * box);
        const end = t === Infinity ? 1 : easeOut(Math.min(1, Math.max(0, (t - start - 200 - ROUTE_LEN) / 300)));
        if (end > 0) dot(xs.length - 1, "#e5384f", 18 * end); },
      // everywhere you ran: the place you run most in the big box, the others small below it. The routes draw
      // themselves month by month, bright as they're new, then settling, so the roads you run most end up brightest.
      // Settled routes are kept on a layer of their own (a.layer), so each frame only draws the ones still moving.
      places: (a, y) => {
        const L = a.placeList, all = L.slice(1), COLS = all.length > 12 ? 5 : 4, gap = 20, away = all.length > COLS * 3 ? all.slice(0, COLS * 3 - 1) : all, cells = away.length + (all.length > away.length ? 1 : 0);
        const rows = Math.ceil(cells / COLS), tw = (RW - 2 * RM - gap * (COLS - 1)) / COLS, th = 132, rowH = th + 82, W = RW - 2 * RM, H = RH - 200 - y - (rows ? rows * rowH + gap : 0);
        const plan = (a.plan ||= (() => {
          const boxes = [{ x: RM, y, w: W, h: H, pad: 36, r: 40 }, ...away.map((_, i) => ({ x: RM + (i % COLS) * (tw + gap), y: y + H + gap + Math.floor(i / COLS) * rowH, w: tw, h: th, pad: 18, r: 22 }))];
          const routes = [];
          [L[0], ...away].forEach((pl, b) => {
            const box = boxes[b], k = Math.cos((pl.routes[0].pts[0][0] * Math.PI) / 180), q = b ? pl.routes.reduce((m, r) => (r.m > m.m ? r : m)).pts : pl.routes.flatMap((r) => r.pts);
            // the big box leaves the odd far-flung stretch to run off its edge, so the rest isn't tiny; a small one is fitted to its longest run
            const cut = pl.routes.length > 10 ? 0.01 : 0, span = (vs) => { vs.sort((m, n) => m - n); return [vs[Math.floor(cut * (vs.length - 1))], vs[Math.ceil((1 - cut) * (vs.length - 1))]]; };
            const [x0, x1] = span(q.map((v) => v[1] * k)), [y0, y1] = span(q.map((v) => -v[0]));
            const s = Math.min((box.w - 2 * box.pad) / Math.max(1e-6, x1 - x0), (box.h - 2 * box.pad) / Math.max(1e-6, y1 - y0));
            const ox = box.x + (box.w - (x1 - x0) * s) / 2, oy = box.y + (box.h - (y1 - y0) * s) / 2;
            for (const r of pl.routes) routes.push({ b, date: r.date, m: r.m, pts: r.pts.map((v) => [ox + (v[1] * k - x0) * s, oy + (-v[0] - y0) * s]),
              rest: Math.max(0.32, 1 - (pl.routes.length - 1) * 0.12), width: 5 });
          });
          routes.sort((m, n) => (m.date < n.date ? -1 : 1));
          const months = [...new Set(routes.map((r) => r.date.slice(0, 7)))], each = Math.min(420, 4600 / months.length);
          for (const [i, mo] of months.entries()) { const rs = routes.filter((r) => r.date.startsWith(mo)); rs.forEach((r, j) => { r.at = i * each + (j / rs.length) * each; }); }
          return { boxes, routes, months, each };
        })());
        const { boxes, routes, months, each } = plan, inAt = at(), t0 = inAt + 350, DRAW = 500, FADE = 700, now = t === Infinity ? Infinity : t - t0;
        const clipTo = (g, b) => { g.beginPath(); g.roundRect ? g.roundRect(b.x, b.y, b.w, b.h, b.r) : g.rect(b.x, b.y, b.w, b.h); g.clip(); };
        const stroke = (g, r, upto, alpha) => { g.save(); clipTo(g, boxes[r.b]); g.beginPath(); for (let i = 0; i <= upto; i++) i ? g.lineTo(...r.pts[i]) : g.moveTo(...r.pts[i]);
          g.lineWidth = r.width; g.lineJoin = g.lineCap = "round"; g.strokeStyle = `rgba(255,255,255,${alpha})`; g.stroke(); g.restore(); };
        boxes.forEach((b, i) => { const first = routes.find((r) => r.b === i), p = i ? prog(t0 + first.at) : prog(inAt);
          enter(p, () => { ctx.fillStyle = "rgba(0,0,0,.22)"; round(b.x, b.y, b.w, b.h, b.r); ctx.fill();
            if (i) { set(25, 700, 0.95); ctx.textAlign = "center"; const ls = wrap(away[i - 1].name, tw); if (ls.length > 2) ls[1] += "…";
              ls.slice(0, 2).forEach((l, j) => { while (ctx.measureText(l).width > tw && l.length > 3) l = l.slice(0, -2) + "…"; ctx.fillText(l, b.x + b.w / 2, b.y + b.h + 32 + j * 29); }); ctx.textAlign = "left"; } }, 0, 0); });
        if (cells > away.length) enter(prog(t0 + months.length * each), () => { const i = away.length; set(34, 800); ctx.textAlign = "center";
          ctx.fillText(`+${all.length - away.length} more`, RM + (i % COLS) * (tw + gap) + tw / 2, y + H + gap + Math.floor(i / COLS) * rowH + th / 2 + 12); ctx.textAlign = "left"; });
        // settled routes, on their layer
        const cw = ctx.canvas.width, ch = ctx.canvas.height, settled = routes.filter((r) => now >= r.at + DRAW + FADE);
        if (!a.layer || a.layer.cv.width !== cw || a.layer.n > settled.length) { const cv = document.createElement("canvas"); cv.width = cw; cv.height = ch; cv.getContext("2d").scale(cw / RW, cw / RW); a.layer = { cv, n: 0 }; }
        const g = a.layer.cv.getContext("2d");
        for (; a.layer.n < settled.length; a.layer.n++) { const r = settled[a.layer.n]; stroke(g, r, r.pts.length - 1, r.rest); }
        ctx.drawImage(a.layer.cv, 0, 0, RW, RH);
        for (const r of routes) if (now >= r.at && now < r.at + DRAW + FADE)
          stroke(ctx, r, Math.max(1, Math.round(easeInOut(Math.min(1, (now - r.at) / DRAW)) * (r.pts.length - 1))), 1 - (1 - r.rest) * Math.max(0, (now - r.at - DRAW) / FADE));
        // in the corner: the month it's got to, then the name of the place
        const mi = Math.floor(now / each), box = boxes[0];
        if (now >= 0) { const label = mi < months.length ? dfmt(new Date(months[mi] + "-01T00:00"), { month: "long" }) : L.length > 1 ? L[0].name : plural(routes.length, "route");
          set(40, 800); const lw = ctx.measureText(label).width; ctx.fillStyle = "rgba(0,0,0,.45)"; round(box.x + 24, box.y + box.h - 92, lw + 48, 68, 34); ctx.fill();
          set(40, 800); ctx.fillText(label, box.x + 48, box.y + box.h - 44); }
        slot += Math.ceil((350 + months.length * each + DRAW + FADE) / ANIM_STEP); },
      // medals hanging on a wall and patches on the bag's cloth, as big as fit, popping in one after another
      badges: (sets, y) => { const W = RW - 2 * RM, pad = 34, head = 66, gap = 18, H = RH - 190 - y, ratio = (s) => (s.what === "medal" ? 278 / 212 : 1);
        const size = (cols) => Math.min(300, (W - 2 * pad - gap * (cols - 1)) / cols);
        const tall = (s, cols) => { const rows = Math.ceil(s.list.length / cols); return rows * size(cols) * ratio(s) + (rows - 1) * gap + 2 * pad; };
        const all = (cols) => sets.reduce((h, s) => h + head + tall(s, cols), 0) + (sets.length - 1) * 26;
        let cols = 2; while (cols < 10 && all(cols) > H) cols++;
        const w = size(cols), count = sets.reduce((k, s) => k + s.list.length, 0), each = Math.min(160, 3200 / count); const start = at(); let done = 0;
        y += Math.max(0, (H - all(cols)) / 3);                      // sit a little lower when there's room
        for (const s of sets) { const h = tall(s, cols), h1 = w * ratio(s), wall = s.what === "medal", yy = y + head;
          enter(prog(start), () => { set(32, 800, 0.9); ctx.letterSpacing = "2px"; ctx.fillText(s.label, RM, y + 40); ctx.letterSpacing = "0px";
            ctx.fillStyle = wall ? "#e8ddca" : "#b98a50"; round(RM, yy, W, h, 36); ctx.fill();
            if (wall) { ctx.fillStyle = "#9c7648"; for (let k = 0; k < Math.ceil(s.list.length / cols); k++) { round(RM + 14, yy + pad - 8 + k * (h1 + gap), W - 28, 12, 5); ctx.fill(); } }
            else { ctx.strokeStyle = "#e6c48f"; ctx.lineWidth = 4; ctx.setLineDash([18, 12]); round(RM + 14, yy + 14, W - 28, h - 28, 26); ctx.stroke(); ctx.setLineDash([]); } }, 0, 0);
          s.list.forEach((b, i) => { const row = Math.floor(i / cols), inRow = Math.min(cols, s.list.length - row * cols), x = RM + (W - inRow * w - (inRow - 1) * gap) / 2 + (i % cols) * (w + gap), by = yy + pad + row * (h1 + gap), q = prog(start + 350 + done++ * each, 420);
            if (q <= 0 || !b.art) return;
            ctx.save(); ctx.globalAlpha = q;                         // a medal drops onto its hook; a patch is pressed on, a little askew
            if (wall) ctx.drawImage(b.art, x, by - (1 - q) * 60, w, h1);
            else { const z = 1.35 - 0.35 * q; ctx.translate(x + w / 2, by + w / 2); ctx.rotate(([-5, 3, -2, 6, -4][i % 5] * Math.PI) / 180); ctx.scale(z, z); ctx.drawImage(b.art, -w / 2, -w / 2, w, w); }
            ctx.restore(); });
          y = yy + h + 26; }
        slot += Math.ceil((350 + count * each) / ANIM_STEP); },
      // trophies in rows of three, coming in together, then filling with gold one after another
      trophies: (list, y) => { const n = list.length, cols = Math.min(3, n), cw = (RW - 2 * RM) / 3, sc = n > 3 ? 2.9 : 3.4, tw = 64 * sc, th = 72 * sc;
        const rowH = th + 230, inAt = at(), fill0 = inAt + 500, FILL = 900;
        y += Math.max(0, (RH - 260 - y - Math.ceil(n / 3) * rowH) / 3);   // sit a little lower when there's room
        list.forEach((g, i) => {
          const row = Math.floor(i / 3), inRow = Math.min(3, n - row * 3), x0 = RM + ((3 - inRow) * cw) / 2 + (i % 3) * cw, yy = y + row * rowH;
          const p = prog(inAt + i * 80), f = g.p * prog(fill0 + i * FILL, FILL), pop = g.hit ? prog(fill0 + (i + 1) * FILL - 120, 400) : 0;
          enter(p, () => {
            ctx.save(); ctx.translate(x0 + (cw - tw) / 2, yy); ctx.scale(sc, sc);
            const shape = new Path2D("M14 6H50V22C50 34 42 42 32 42S14 34 14 22Z M28 41H36V53H28Z"), stand = new Path2D(); stand.roundRect(18, 52, 28, 8, 2); stand.roundRect(14, 59, 36, 9, 2.5);
            const all = new Path2D(); all.addPath(shape); all.addPath(stand);
            ctx.lineCap = "round"; ctx.lineWidth = 4; ctx.strokeStyle = f > 0 ? "#e9ad00" : "rgba(255,255,255,.35)";
            ctx.stroke(new Path2D("M15 11H7V16C7 23 11 28 17 29M49 11H57V16C57 23 53 28 47 29"));
            ctx.fillStyle = "rgba(255,255,255,.2)"; ctx.fill(all);
            const gold = ctx.createLinearGradient(0, 0, 64, 72); gold.addColorStop(0, "#ffe27a"); gold.addColorStop(0.55, "#f7b500"); gold.addColorStop(1, "#d98a00");
            if (f > 0) { ctx.save(); ctx.beginPath(); ctx.rect(0, 42 - f * 36, 64, 72); ctx.rect(0, 42, 64, 30); ctx.clip(); ctx.fillStyle = gold; ctx.fill(all); ctx.restore(); }
            ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.stroke(new Path2D("M20 11V21C20 27 23 32 27 35"));
            if (pop > 0) { ctx.fillStyle = "#fff3b0"; for (const [sx, sy, r] of [[3, 4, 5], [58, 30, 3.5], [60, 2, 3.5]]) { const k = r * pop;
              ctx.beginPath(); ctx.moveTo(sx, sy - k); ctx.lineTo(sx + k * 0.3, sy - k * 0.3); ctx.lineTo(sx + k, sy); ctx.lineTo(sx + k * 0.3, sy + k * 0.3); ctx.lineTo(sx, sy + k);
              ctx.lineTo(sx - k * 0.3, sy + k * 0.3); ctx.lineTo(sx - k, sy); ctx.lineTo(sx - k * 0.3, sy - k * 0.3); ctx.closePath(); ctx.fill(); } }
            ctx.restore();
            const cx = x0 + cw / 2; let ly = yy + th + 56; set(n > 3 ? 34 : 38, 800); ctx.textAlign = "center";
            for (const l of wrap(g.label, cw - 24).slice(0, 3)) { ctx.fillText(l, cx, ly); ly += n > 3 ? 40 : 46; }
            set(30, 600, 0.8); ctx.textAlign = "center"; ctx.fillText(g.hit || g.p <= 0 ? g.sub : `${g.sub} · ${Math.floor(f * 100)}%`, cx, ly + 6); ctx.textAlign = "left";
          });
        });
        slot += Math.ceil((500 + n * FILL) / ANIM_STEP); },
      // the photos, one after another, growing a little as they come in
      grid: (imgs, y) => { const gap = 16, w = (RW - 2 * RM - gap) / 2, h = (RH - y - 220 - 2 * gap) / 3;
        imgs.slice(0, 6).forEach((img, i) => { const x = RM + (i % 2) * (w + gap), yy = y + Math.floor(i / 2) * (h + gap), p = prog(at(), 700);
          if (p <= 0) return;
          ctx.save(); ctx.globalAlpha = p; const z = 0.9 + 0.1 * p; ctx.translate(x + w / 2, yy + h / 2); ctx.scale(z, z); ctx.translate(-(x + w / 2), -(yy + h / 2));
          round(x, yy, w, h, 24); ctx.clip();
          if (img?.naturalWidth) { const sc = Math.max(w / img.naturalWidth, h / img.naturalHeight), iw = img.naturalWidth * sc, ih = img.naturalHeight * sc;
            ctx.drawImage(img, x + (w - iw) / 2, yy + (h - ih) / 2, iw, ih); } else { ctx.fillStyle = "rgba(255,255,255,.15)"; ctx.fillRect(x, yy, w, h); }
          ctx.restore(); }); },
    };
    c.done = () => ANIM_START + slot * ANIM_STEP + ANIM_LEN + 1100;   // roughly when everything's in (routes add their own time)
    return c;
  }
  const easeInOut = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  // a page, `t` ms into its animation (Infinity: finished). Returns whether it's still moving.
  function paintPage(canvas, page, D, i, total, t = Infinity) {
    const ctx = canvas.getContext("2d"), s = canvas.width / RW;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    const g = ctx.createLinearGradient(0, 0, RW, RH); g.addColorStop(0, page.pal[0]); g.addColorStop(1, page.pal[1]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, RW, RH);
    // big soft shapes, a different arrangement on each page, drifting a little as it opens
    const r = (k) => ((Math.sin((i + 1) * 9301 + k * 49297) + 1) / 2), drift = t === Infinity ? 0 : (1 - easeOut(Math.min(1, t / 1800))) * 120;
    for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(r(k) * RW + (k % 2 ? drift : -drift), r(k + 7) * RH + drift, 260 + r(k + 3) * 420, 0, 7); ctx.fillStyle = `rgba(255,255,255,${0.05 + r(k + 5) * 0.06})`; ctx.fill(); }
    const c = painter(ctx, page.pal, t);
    page.draw(c, page);
    ctx.font = `800 32px ${FONT}`; ctx.fillStyle = "rgba(255,255,255,.9)"; ctx.textAlign = "left"; ctx.letterSpacing = "3px";
    ctx.fillText("RUN LOG", RM, RH - 110); ctx.letterSpacing = "0px";
    ctx.font = `600 32px ${FONT}`; ctx.fillStyle = "rgba(255,255,255,.75)"; ctx.textAlign = "right";
    ctx.fillText(`${D.y.name} · ${i + 1}/${total}`, RW - RM, RH - 110); ctx.textAlign = "left";
    return t < c.done() + (page.track ? ROUTE_LEN + 500 : 0);
  }
  // a page's pictures and route, loaded before it's drawn
  async function preparePage(page) {
    if (page.ready) return page;
    if (page.track && !page.trackPts) try { const res = await fetch(`/api/tracks/${encodeURIComponent(page.track)}`); if (res.ok) page.trackPts = await res.json(); } catch {}
    page.track = page.trackPts || null;
    if (page.photos && !page.loaded) page.loaded = page.photos = await Promise.all(page.photos.map((m) => new Promise((ok) => {
      const img = new Image(); img.onload = () => ok(img); img.onerror = () => ok(null); img.src = mediaSrc(m, true); })));
    // the badges' drawings, each made into a picture once, so they're quick to move
    if (page.badges) await Promise.all(page.badges.flatMap((s) => s.list).map((b) => new Promise((ok) => {
      const w = 320, h = Math.round(b.how === "run" ? (w * 278) / 212 : w), img = new Image();
      img.onload = () => { const cv = document.createElement("canvas"); cv.width = w; cv.height = h; cv.getContext("2d").drawImage(img, 0, 0, w, h); b.art = cv; ok(); }; img.onerror = ok;
      img.src = "data:image/svg+xml," + encodeURIComponent(Badges.svg(b.p, b.how).replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" `)); })));
    if (page.places && !page.placeList) { try { const res = await fetch(page.places); if (res.ok) page.placeList = await res.json(); } catch {}
      if (!page.placeList) return page; }                          // offline: tried again next time it's opened
    page.ready = true; return page;
  }

  // ----- the Year in review page: your years, and each one's pages to open full screen -----
  function renderReview() {
    const host = $("#review"), R = state.review;
    if (!R) { host.innerHTML = `<p class="hint">Loading your years of running…</p>`; return; }
    if (!R.years.length) { host.innerHTML = `<p class="empty">Your year in review starts with your first run.</p>`; return; }
    const want = +location.hash.split("/")[2], ys = R.years;
    const y = ys.find((x) => x.n === want) || ys.filter((x) => x.ready).at(-1) || ys.at(-1);
    const key = `${y.n}|${state.unit}|${allRuns().length}|${allWalks().length}|${allSessions().length}|${(state.goals || []).length}|${Object.keys(state.media?.items || {}).length}|${state.placesN || 0}|${Object.values(state.badges || {}).filter((b) => !b.no).length}/${Object.keys(state.badges || {}).length}|${!!state.badges}|${!!host._waited}`;
    if (host._key === key) return;
    host._key = key;
    const D = reviewData(y), pages = reviewPages(D);
    host._open = (i) => openStory(D, pages, i);
    const tabs = ys.length > 1 ? `<div class="chips rv-years">${ys.map((x) => `<a class="${x.n === y.n ? "on" : ""}" href="#/review/${x.n}">${x.name}${x.ready ? "" : " <span>so far</span>"}</a>`).join("")}</div>` : "";
    host.innerHTML = `${tabs}<button type="button" class="rv-play" data-i="0" style="background:linear-gradient(150deg,${pages[0].pal[0]},${pages[0].pal[1]})">
        <span class="rv-kicker">${y.name} · ${dfmt(D.start, { day: "numeric", month: "short", year: "numeric" })} – ${dfmt(D.last, { day: "numeric", month: "short", year: "numeric" })}</span>
        <span class="rv-big">${(+dist(D.dist, 0)).toLocaleString()} <small>${state.unit}</small></span>
        <span class="rv-sub">in ${plural(D.runs.length, "run")}${y.ready ? "" : " so far"}</span>
        <span class="rv-go">▶ Watch your ${y.name.toLowerCase()}</span></button>
      ${y.ready ? "" : `<p class="hint rv-soon">This is the year so far. The full review is ready on ${dfmt(new Date(y.ready_on + "T00:00"), { weekday: "long", day: "numeric", month: "long" })}${pushOnNote()}.</p>`}
      <div class="rv-thumbs">${pages.map((p, i) => `<button type="button" data-i="${i}" aria-label="${escapeHtml(p.alt)}"><canvas width="270" height="480"></canvas></button>`).join("")}</div>
      <p class="hint">Tap a page to open it full screen, and share it from there: to Instagram Stories, WhatsApp or anywhere your phone shares pictures.</p>`;
    host.querySelectorAll(".rv-thumbs canvas").forEach((cv, i) => preparePage(pages[i]).then((p) => cv.isConnected && paintPage(cv, p, D, i, pages.length)));
    // opened from the notification or Plan's chip (#/review/1): straight into the pages
    // (once the badges are in, or after 3 seconds without them, so their page isn't left out)
    if (!host._waited && !(state.places && state.badges)) { host._timer ||= setTimeout(() => { host._waited = true; if (currentPage() === "review") renderReview(); }, 3000); return; }
    if (want && y.ready && state.reviewAutoplay !== location.hash) { state.reviewAutoplay = location.hash; openStory(D, pages, 0); }
  }
  $("#review").addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) $("#review")._open?.(+b.dataset.i); });

  // ----- full screen, like Instagram stories: tap the right to go on, the left to go back, hold to pause -----
  const STORY_MS = 7000;
  function openStory(D, pages, at = 0) {
    const el = document.createElement("div");
    el.className = "story"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", `${D.y.name} in review`);
    el.innerHTML = `<div class="st-frame"><canvas width="${RW}" height="${RH}" role="img"></canvas>
        <div class="st-bars">${pages.map(() => "<i><b></b></i>").join("")}</div>
        <button type="button" class="st-close" aria-label="Close">✕</button>
        <button type="button" class="st-zone prev" aria-label="Previous page"></button><button type="button" class="st-zone next" aria-label="Next page"></button></div>
      <div class="st-foot"><button type="button" class="st-share">Share</button><span class="st-msg" aria-live="polite"></span></div>`;
    document.body.append(el); document.body.classList.add("gym-open");
    const cv = el.querySelector("canvas"), bars = [...el.querySelectorAll(".st-bars b")], msg = el.querySelector(".st-msg");
    let i = at, t0 = performance.now(), paused = false, held = 0, raf = 0, anim = 0;   // anim: when this page's animation started
    const show = async (k) => {
      i = Math.max(0, Math.min(pages.length - 1, k)); msg.textContent = "";
      bars.forEach((b, j) => (b.style.width = j < i ? "100%" : "0%"));
      const want = i, p = await preparePage(pages[i]);
      if (want !== i || !el.isConnected) return;                   // tapped on while its photos loaded
      t0 = performance.now(); held = 0; anim = calm() ? 0 : t0;
      paintPage(cv, p, D, i, pages.length, anim ? 0 : Infinity); cv.setAttribute("aria-label", p.alt);
    };
    const tick = (now) => {
      if (!el.isConnected) return;
      if (anim && !paintPage(cv, pages[i], D, i, pages.length, now - anim)) { anim = 0; paintPage(cv, pages[i], D, i, pages.length); }
      if (paused) t0 = now - held; else held = now - t0;
      const f = Math.min(1, held / STORY_MS); bars[i].style.width = `${(f * 100).toFixed(1)}%`;
      if (f >= 1 && !paused) { if (i < pages.length - 1) show(i + 1); else paused = true; }
      raf = requestAnimationFrame(tick);
    };
    const close = () => { cancelAnimationFrame(raf); el.remove(); if (!document.querySelector(".gpanel, .story")) document.body.classList.remove("gym-open"); removeEventListener("keydown", key); };
    const key = (e) => { if (e.key === "Escape") close(); else if (e.key === "ArrowRight") show(i + 1); else if (e.key === "ArrowLeft") show(i - 1); };
    addEventListener("keydown", key);
    let down = 0;
    el.addEventListener("pointerdown", (e) => { if (e.target.closest(".st-zone")) { down = Date.now(); paused = true; } });
    el.addEventListener("pointerup", () => { if (down) paused = false; });
    el.addEventListener("click", async (e) => {
      if (e.target.closest(".st-close")) return close();
      const z = e.target.closest(".st-zone");
      if (z) { const long = Date.now() - down > 350; down = 0; paused = false; if (!long) show(z.classList.contains("next") ? (i === pages.length - 1 ? (close(), i) : i + 1) : i - 1); return; }
      if (e.target.closest(".st-share")) {
        paused = true; anim = 0; paintPage(cv, pages[i], D, i, pages.length);   // the finished page, even mid-animation
        try { await sharePage(cv, D, i); msg.textContent = ""; } catch (err) { if (err?.name !== "AbortError") msg.textContent = err.message || "Couldn't share it"; }
        paused = false;
      }
    });
    show(at); raf = requestAnimationFrame(tick);
  }
  // as a picture, through the phone's share sheet (Instagram Stories, WhatsApp, Messages…), or saved where it can't
  async function sharePage(cv, D, i) {
    const blob = await new Promise((ok) => cv.toBlob(ok, "image/png"));
    const name = `run-log-${D.y.name.toLowerCase().replace(/\s+/g, "-")}-${i + 1}.png`, file = new File([blob], name, { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  // ---------- a picture to share from a run, walk or gym session, like Strava's: the stats and the route, over one of
  // its photos, on a colour, or on nothing (a sticker to put on your own photo in Instagram Stories) ----------
  function shareCard(kind, x) {
    const u = state.unit, when = `${dfmt(x.date, { weekday: "long", day: "numeric", month: "long" })}`;
    if (kind === "gym") {
      const ex = (x.exercises || []).filter((e) => !isCardio(e)).map((e) => {
        const ws = e.sets.filter(working), top = ws.reduce((m, s) => ((s.kg || 0) > (m?.kg || 0) ? s : m), null);
        return [e.name.replace(/\s*\((Dumbbell|Barbell|Machine|Cable|Kettlebell|Bodyweight|Smith Machine)\)/i, ""),
          top?.kg ? `${+wt(top.kg).toFixed(1)} ${wUnit()} × ${top.reps ?? "–"}` : `${ws.length} × ${ws[0]?.reps ?? "–"}`];
      });
      const stats = [["Time", mins(x.duration_s)], x.volume_kg && ["Volume", volTxt(x.volume_kg)], x.sets && ["Sets", String(x.sets)],
        x.avg_hr && ["Avg HR", `${Math.round(x.avg_hr)} bpm`], x.calories && ["Calories", String(Math.round(x.calories))]].filter(Boolean).slice(0, 3);
      return { title: x.label, when, track: null, list: ex.slice(0, 5), more: Math.max(0, ex.length - 5), stats,
        hero: x.volume_kg ? [Math.round(wt(x.volume_kg)).toLocaleString(), `${wUnit()} lifted`] : [String(Math.round(x.duration_s / 60)), "minutes"],
        line: [mins(x.duration_s), x.sets && plural(x.sets, "set"), x.avg_hr && `${Math.round(x.avg_hr)} bpm`].filter(Boolean).slice(0, x.volume_kg ? 3 : 2).filter((v, i) => x.volume_kg || i).join(" · ") };
    }
    const pace = kind === "run" ? (noPace(x) ? null : paceSec(x)) : x.distance_m > 100 ? x.duration_s / (x.distance_m / perUnit()) : null;
    const paceTxt = pace ? `${fmtPace(pace)} /${u}` : "";
    return { title: x.label, when, track: x.track || null,
      stats: [["Distance", `${dist(x.distance_m, 2)} ${u}`], ["Pace", paceTxt || "–"], ["Time", fmtDur(x.duration_s)]],
      hero: [dist(x.distance_m, 2), u === "km" ? "kilometres" : "miles"], line: [paceTxt, fmtDur(x.duration_s)].filter(Boolean).join(" · ") };
  }
  // the words and route on top: each layout draws itself and says where it starts and ends (a sticker is cropped to that)
  const SHARE_LAYOUTS = [["stack", "Stacked"], ["row", "Along the bottom"], ["big", "Big number"], ["route", "Route"], ["card", "Card"]];
  const SHARE_COLOURS = [["#fc5200", "#d4246b"], ["#2b59ff", "#8b3bd6"], ["#0f9d74", "#1d5fbf"], ["#1b1b1f", "#3a3a44"]];
  // bg: "sticker" (see-through), "c0"… (a colour), or a loaded photo
  function paintShare(cv, card, bg, pts, layout = "stack") {
    const ctx = cv.getContext("2d"); ctx.setTransform(cv.width / RW, 0, 0, cv.width / RW, 0, 0); ctx.clearRect(0, 0, RW, RH);
    const photo = bg instanceof HTMLImageElement ? bg : null, sticker = bg === "sticker", hasRoute = pts?.length > 1;
    if (photo) {
      const sc = Math.max(RW / photo.naturalWidth, RH / photo.naturalHeight), w = photo.naturalWidth * sc, h = photo.naturalHeight * sc;
      ctx.drawImage(photo, (RW - w) / 2, (RH - h) / 2, w, h);
      // darker where the words go, so they read
      const g = layout === "row" ? ctx.createLinearGradient(0, RH * 0.4, 0, RH) : null;
      if (g) { g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,.72)"); ctx.fillStyle = g; }
      else ctx.fillStyle = layout === "card" ? "rgba(0,0,0,.08)" : "rgba(0,0,0,.3)";
      ctx.fillRect(0, 0, RW, RH);
    } else if (!sticker) {
      const pal = SHARE_COLOURS[+String(bg).slice(1)] || SHARE_COLOURS[0], g = ctx.createLinearGradient(0, 0, RW, RH);
      g.addColorStop(0, pal[0]); g.addColorStop(1, pal[1]); ctx.fillStyle = g; ctx.fillRect(0, 0, RW, RH);
    }
    const shadow = (on) => { ctx.shadowColor = on && (sticker || photo) ? "rgba(0,0,0,.45)" : "transparent"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 3; };
    shadow(true);
    const set = (size, weight = 700, a = 1, align = "center") => { ctx.font = `${weight} ${size}px ${FONT}`; ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.textAlign = align; };
    const fitText = (s, size, weight, maxW, align = "center") => { let z = size; set(z, weight, 1, align); while (z > 26 && ctx.measureText(s).width > maxW) set((z -= 3), weight, 1, align); };
    const clip = (s, maxW) => { let n = s; while (ctx.measureText(n).width > maxW && n.length > 3) n = n.slice(0, -2) + "…"; return n; };
    const spaced = (s, x, y) => { ctx.letterSpacing = "3px"; ctx.fillText(s, x, y); ctx.letterSpacing = "0px"; };
    const route = (x, y, w, h, align = "center", lw = 12) => {
      const k = Math.cos((pts[0][0] * Math.PI) / 180), xs = pts.map((q) => q[1] * k), ys = pts.map((q) => -q[0]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const sc = Math.min(w / Math.max(1e-9, x1 - x0), h / Math.max(1e-9, y1 - y0)), rw = (x1 - x0) * sc, rh = (y1 - y0) * sc;
      const ox = align === "left" ? x : x + (w - rw) / 2, oy = y + (h - rh) / 2;
      ctx.beginPath(); xs.forEach((_, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + (xs[i] - x0) * sc, oy + (ys[i] - y0) * sc));
      ctx.lineWidth = lw; ctx.lineJoin = ctx.lineCap = "round"; ctx.strokeStyle = "#fff"; ctx.stroke();
      return [oy, oy + rh];
    };
    const brand = (y, align = "center", x = RW / 2) => { set(28, 800, 0.9, align); ctx.letterSpacing = "4px"; ctx.fillText("RUN LOG", x, y); ctx.letterSpacing = "0px"; };
    const listRows = (list, y, size = 38, step = 70) => { for (const [name, best] of list) { set(size, 700, 1, "left"); ctx.fillText(clip(name, RW - 2 * RM - 280), RM + 20, y + size + 6);
      set(size, 800, 1, "right"); ctx.fillText(best, RW - RM - 20, y + size + 6); y += step; } return y; };
    const title = (y, align = "center", x = RW / 2, size = 64) => { fitText(card.title, size, 800, RW - 2 * RM, align); ctx.fillText(card.title, x, y + size);
      set(Math.round(size * 0.56), 600, 0.85, align); ctx.fillText(card.when, x, y + size * 1.9); return y + size * 2.4; };
    let top, bottom;
    if (layout === "row") {
      // small, along the bottom, so a photo shows: route, name and date, then the numbers in a row
      const list = (card.list || []).slice(0, 3), H = (hasRoute ? 330 : 0) + 150 + list.length * 62 + (list.length ? 30 : 0) + 140;
      let y = RH - 150 - H; top = y;
      if (hasRoute) { route(RM, y, 420, 280, "left", 9); y += 330; }
      y = title(y, "left", RM, 56) + 6;
      y = listRows(list, y - 16, 34, 62) + (list.length ? 46 : 0);
      const cw = (RW - 2 * RM) / card.stats.length;
      card.stats.forEach(([k, v], i) => { set(26, 700, 0.85, "left"); spaced(k.toUpperCase(), RM + i * cw, y + 36); fitText(v, 62, 900, cw - 24, "left"); ctx.fillText(v, RM + i * cw, y + 108); });
      y += 140; brand(sticker ? y + 40 : RH - 64, "right", RW - RM); bottom = sticker ? y + 60 : RH;
    } else if (layout === "big") {
      // one huge number, the rest small
      const H = 160 + 360 + 120 + 80; let y = (RH - H) / 2 - 60; top = y;
      set(36, 700, 0.9); ctx.fillText(clip(card.title, RW - 2 * RM), RW / 2, y + 40); set(30, 600, 0.75); ctx.fillText(card.when, RW / 2, y + 90); y += 160;
      fitText(card.hero[0], 340, 900, RW - 2 * RM); ctx.letterSpacing = "-8px"; ctx.fillText(card.hero[0], RW / 2, y + 300); ctx.letterSpacing = "0px"; y += 360;
      set(48, 800); spaced(card.hero[1].toUpperCase(), RW / 2, y + 30); y += 120;
      set(44, 700, 0.95); ctx.fillText(card.line, RW / 2, y); y += 80;
      brand(sticker ? y + 40 : RH - 80); bottom = sticker ? y + 70 : RH;
    } else if (layout === "route" && hasRoute) {
      // the route large, a line of numbers under it
      let y = 260; top = y - 40;
      set(36, 700, 0.9); ctx.fillText(clip(card.title, RW - 2 * RM), RW / 2, y); set(30, 600, 0.75); ctx.fillText(card.when, RW / 2, y + 50); y += 110;
      const [, rb] = route(RM, y, RW - 2 * RM, 1080, "center", 16); y = rb + 110;
      set(60, 900); ctx.fillText(card.stats[0][1], RW / 2, y); set(40, 700, 0.9); ctx.fillText(card.line, RW / 2, y + 70); y += 130;
      brand(sticker ? y + 20 : RH - 80); bottom = sticker ? y + 50 : RH;
      if (sticker) top = 220;
    } else if (layout === "card") {
      // a rounded card: name, small route, the numbers in a grid
      const list = (card.list || []).slice(0, 4), rh = hasRoute ? 360 : 0;
      const H = 70 + 150 + (rh ? rh + 50 : 0) + list.length * 64 + (list.length ? 40 : 0) + 170 + 90, x = RM - 16, w = RW - 2 * (RM - 16);
      let y = (RH - H) / 2; top = y; shadow(false);
      ctx.fillStyle = photo ? "rgba(0,0,0,.42)" : sticker ? "rgba(0,0,0,.5)" : "rgba(255,255,255,.16)";
      ctx.beginPath(); ctx.roundRect(x, y, w, H, 44); ctx.fill();
      y += 70; set(30, 800, 0.85, "left"); spaced("RUN LOG", RM + 40, y); y += 20;
      fitText(card.title, 56, 800, w - 100, "left"); ctx.fillText(card.title, RM + 40, y + 60); set(32, 600, 0.8, "left"); ctx.fillText(card.when, RM + 40, y + 108); y += 150;
      if (rh) { ctx.fillStyle = "rgba(255,255,255,.08)"; ctx.beginPath(); ctx.roundRect(RM + 24, y, w - 80, rh, 28); ctx.fill(); route(RM + 64, y + 30, w - 160, rh - 60, "center", 10); y += rh + 50; }
      for (const [name, best] of list) { set(34, 700, 1, "left"); ctx.fillText(clip(name, w - 340), RM + 40, y + 40); set(34, 800, 1, "right"); ctx.fillText(best, x + w - 56, y + 40); y += 64; }
      if (list.length) y += 40;
      const cw = (w - 80) / card.stats.length;
      card.stats.forEach(([k, v], i) => { set(26, 700, 0.8, "left"); spaced(k.toUpperCase(), RM + 40 + i * cw, y + 30); fitText(v, 58, 900, cw - 20, "left"); ctx.fillText(v, RM + 40 + i * cw, y + 100); });
      bottom = top + H;
    } else {
      // stacked: everything large and centred, measured first so it sits in the middle
      const rows = card.list ? card.list.length + (card.more ? 1 : 0) : 0, routeH = hasRoute ? 620 : 0;
      const H = 200 + (routeH ? routeH + 70 : 0) + rows * 70 + (rows ? 50 : 0) + card.stats.length * 210 + 90;
      let y = Math.max(140, (RH - H) / 2); top = y;
      y = title(y);
      if (routeH) { route(RM + 40, y, RW - 2 * RM - 80, routeH); y += routeH + 70; }
      if (rows) { y = listRows(card.list, y); if (card.more) { set(32, 600, 0.8); ctx.fillText(`and ${plural(card.more, "more exercise")}`, RW / 2, y + 40); y += 70; } y += 50; }
      for (const [k, v] of card.stats) { set(32, 700, 0.85); spaced(k.toUpperCase(), RW / 2, y + 40); fitText(v, 104, 900, RW - 2 * RM); ctx.fillText(v, RW / 2, y + 150); y += 210; }
      brand(sticker ? y + 50 : RH - 80); bottom = y + 90;
    }
    shadow(false);
    return [top, bottom];
  }
  async function openShare(kind, x) {
    const key = `${kind}:${x.id}`, card = shareCard(kind, x);
    const photos = mediaOf(key).filter((m) => m.kind !== "video");
    const layouts = SHARE_LAYOUTS.filter(([k]) => k !== "route" || card.track);
    const p = openPanel("gshare"), sheet = p.firstElementChild;
    sheet.innerHTML = `<header class="gp-top"><button type="button" data-a="close">Close</button><h3>Share</h3><span></span></header>
      <div class="sh-body">
        <div class="sh-prev"><canvas width="540" height="960" role="img" aria-label="The picture to share"></canvas></div>
        <div class="sh-lbl">Layout</div>
        <div class="sh-row sh-lays" role="group" aria-label="Layout">${layouts.map(([k, n], i) => `<button type="button" data-lay="${k}" class="${i ? "" : "on"}" aria-label="${n}"><canvas width="108" height="192"></canvas>${n}</button>`).join("")}</div>
        <div class="sh-lbl">Background</div>
        <div class="sh-row sh-bgs" role="group" aria-label="Background">
          <button type="button" data-bg="sticker" class="on"><span class="sh-chk"></span>None</button>
          ${SHARE_COLOURS.map((c, i) => `<button type="button" data-bg="c${i}"><span style="background:linear-gradient(135deg,${c[0]},${c[1]})"></span>Colour</button>`).join("")}
          ${photos.map((m, i) => `<button type="button" data-bg="p${i}"><img src="${mediaSrc(m)}" alt="">Photo ${i + 1}</button>`).join("")}
        </div>
        <p class="hint sh-tip"></p>
        <div class="sh-go"><button type="button" class="sh-copy" data-a="copy">Copy</button><button type="button" class="primary" data-a="share">Share</button></div>
      </div>`;
    const cv = sheet.querySelector(".sh-prev canvas"), tip = sheet.querySelector(".sh-tip"), imgs = {};
    let bg = "sticker", lay = layouts[0][0], pts = null;
    const bgNow = () => (bg[0] === "p" ? imgs[bg] : bg);
    const hint = () => { tip.textContent = bg === "sticker" ? "See-through, to go on your own photo: tap Copy, then in an Instagram story tap the text tool and Paste. Or Share it to save it."
      : "Share it to Instagram Stories, WhatsApp, Messages or Photos."; };
    // the big preview, and each layout drawn small on the background you've picked
    const paint = () => { const b = bgNow(); if (!b) return;
      paintShare(cv, card, b, pts, lay);
      sheet.querySelectorAll("[data-lay] canvas").forEach((c) => paintShare(c, card, b === "sticker" ? "c3" : b, pts, c.parentElement.dataset.lay)); };
    const pick = async (v) => {
      bg = v; sheet.querySelectorAll("[data-bg]").forEach((b) => b.classList.toggle("on", b.dataset.bg === v)); hint();
      if (v[0] === "p" && !imgs[v]) imgs[v] = await new Promise((ok) => { const im = new Image();
        im.onload = () => ok(im); im.onerror = () => ok(null); im.src = mediaSrc(photos[+v.slice(1)], true); });
      if (bg === v) paint();
    };
    // full size to share; a sticker is cropped to what's drawn
    const full = () => { const c = document.createElement("canvas"); c.width = RW; c.height = RH;
      const [top, bottom] = paintShare(c, card, bgNow(), pts, lay);
      if (bg !== "sticker") return c;
      const k = document.createElement("canvas"), t = Math.max(0, top - 40); k.width = RW; k.height = Math.min(RH, bottom + 40) - t;
      k.getContext("2d").drawImage(c, 0, -t); return k; };
    const blobOf = () => new Promise((ok) => full().toBlob(ok, "image/png"));
    const name = `run-log-${kind}-${dfmt(x.date, { year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\D+/g, "-")}.png`;
    p.addEventListener("click", async (e) => {
      if (e.target === p || e.target.closest('[data-a="close"]')) return closePanel(p);
      const b = e.target.closest("[data-bg]"); if (b) return pick(b.dataset.bg);
      const l = e.target.closest("[data-lay]");
      if (l) { lay = l.dataset.lay; sheet.querySelectorAll("[data-lay]").forEach((x) => x.classList.toggle("on", x === l)); return paint(); }
      if (e.target.closest('[data-a="copy"]')) {
        try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blobOf() })]); tip.textContent = "Copied. Paste it into an Instagram story (tap the text tool, then Paste) or a message."; }
        catch { tip.textContent = "This browser can't copy pictures: use Share instead."; }
        return;
      }
      if (e.target.closest('[data-a="share"]')) {
        const blob = await blobOf(), file = new File([blob], name, { type: "image/png" });
        try { if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] }); } catch (err) { if (err.name === "AbortError") return; }
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }
    });
    sheet.querySelector(".sh-copy").hidden = !(navigator.clipboard?.write && window.ClipboardItem);
    hint(); paint();
    if (card.track) try { const res = await fetch(`/api/tracks/${encodeURIComponent(card.track)}`); if (res.ok) { pts = await res.json(); paint(); } } catch {}
  }
  const pushOnNote = () => (state.push?.on ? ", and you'll get a notification" : ". Turn on notifications in More to hear when it is");

  // ---------- notifications (push.py): the Run Log app on your Home Screen hears when a review is ready ----------
  const b64bytes = (s) => { const b = atob((s + "===".slice((s.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
  const pushPost = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) })
    .then(async (r) => { const out = await r.json().catch(() => ({})); if (!r.ok) throw new Error(out.error || r.statusText); return out; });
  async function pushView(msg) {
    const note = $("#push-note"), btn = $("#push-btn"), test = $("#push-test");
    const say = (t, b, on) => { note.textContent = t; btn.hidden = !b; btn.textContent = b || ""; test.hidden = !on; };
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !isSecureContext)
      return say(ios && !standalone ? "Add Run Log to your Home Screen (Share → Add to Home Screen), open it from there and turn them on" : "This browser can't show notifications");
    if (isOff()) return say("Can be changed when you're back online");
    try {
      const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
      const st = await pushPost("/api/push", { endpoint: sub?.endpoint });
      if (!st.available) return say("Not set up on the server yet");
      state.push = { on: !!(sub && st.subscribed), key: st.key, reg, sub };
      if (Notification.permission === "denied") return say("Blocked for Run Log: allow its notifications in Settings");
      say(msg || (state.push.on ? "On: you'll hear when your year in review is ready" : "Hear when your year in review is ready"), state.push.on ? "Turn off" : "Turn on", state.push.on);
    } catch (err) { say(`Couldn't check: ${err.message}`); }
  }
  $("#push-btn").addEventListener("click", async () => {
    const P = state.push; if (!P) return;
    try {
      if (P.on) {
        await pushPost("/api/push/unsubscribe", { endpoint: P.sub?.endpoint }); await P.sub?.unsubscribe();
        return pushView();
      }
      if ((await Notification.requestPermission()) !== "granted") return pushView("Not allowed: you can change this in your phone's settings");
      const sub = await P.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(P.key) });
      const ua = navigator.userAgent, device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : "Computer";
      await pushPost("/api/push/subscribe", { sub: sub.toJSON(), device });
      pushView();
    } catch (err) { pushView(`Couldn't change it: ${err.message}`); }
  });
  $("#push-test").addEventListener("click", async () => {
    try { await pushPost("/api/push/test", { endpoint: state.push?.sub?.endpoint }); pushView("Sent: it should show in a moment"); }
    catch { pushView("Couldn't send it: try turning notifications off and on again"); }
  });

  // ---------- backups (backup.py) ----------
  async function backupView() {
    const note = $("#backup-note");
    try {
      const res = await fetch("/api/backup"), b = await res.json();
      if (!res.ok) throw new Error(b.error || res.statusText);
      $("#backup-row").hidden = !b.available;
      if (!b.available) return;
      const at = b.last && new Date(b.last), days = at && Math.round((new Date(dayKey(new Date()) + "T00:00") - new Date(dayKey(at) + "T00:00")) / 864e5);
      const when = at && (days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);
      const bad = b.error || days > 1;
      note.classList.toggle("bad", !!bad);
      note.textContent = b.error ? `The last backup failed: ${b.error}. ${at ? `Latest: ${when}` : "None made yet"}`
        : !at ? "The first one is made a minute after the app starts"
        : `Latest: ${when}, ${b.count} kept.${b.same_disk ? " They're on the same disk as the app, so download one now and then" : ""}`;
    } catch { if ($("#backup-row").hidden) return; note.textContent = "Couldn't check"; }
  }

  // ---------- pages (#/, #/schedule, #/pbs, #/runs) ----------
  const PAGES = { overview: "Overview", schedule: "Workout Schedule", pbs: "All-time PBs", predictions: "Predictions", runs: "Runs", walks: "Walks", routes: "Routes", places: "Places", strength: "Strength", lifts: "Strength progress", hevy: "Hevy import", shoes: "Shoes", photos: "Photos from Strava", workout: "Workout", more: "More", review: "Year in review", badges: "Badges" };
  const RANGE_PAGES = new Set(["overview", "runs", "strength", "lifts"]);
  // Strength progress (behind More on a phone) is the Strength page's lifts, muscle groups and records
  const sectionOf = (page) => (page === "lifts" || page === "hevy" ? "strength" : page === "shoes" ? "runs" : page);
  // on a phone the schedule is home, and the pages other than Plan, Runs, Workout and Strength sit behind More
  const currentPage = () => { const p = location.hash.replace(/^#\/?/, "").split("/")[0]; return PAGES[p] ? p : phone() ? "schedule" : "overview"; };
  const tabOf = (page) => page === "schedule" ? "plan" : page === "shoes" ? "runs" : ["runs", "walks", "strength", "workout"].includes(page) ? page : "more";
  function showPage() {
    const page = currentPage();
    document.querySelectorAll(".page").forEach((s) => { s.hidden = s.dataset.page !== sectionOf(page); });
    document.body.dataset.page = page;
    document.querySelectorAll(".tabs a").forEach((a) => {
      if (a.dataset.page === sectionOf(page)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    document.querySelectorAll(".tabbar a").forEach((a) => {
      if (a.dataset.tab === tabOf(page)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    const fromRuns = page === "shoes";            // Shoes opens from Runs' cards, so it goes back there
    $("#back").hidden = !phone() || (tabOf(page) !== "more" && !fromRuns) || page === "more";
    $("#back").href = fromRuns ? "#/runs" : "#/more"; $("#back").textContent = fromRuns ? "‹ Runs" : "‹ More";
    // on a phone the tabs are one swipeable row: keep the current one in view
    const cur = document.querySelector(".tabs a[aria-current]"), row = cur?.parentElement;
    if (row && row.scrollWidth > row.clientWidth) row.scrollTo({ left: cur.offsetLeft - row.offsetLeft - 16, behavior: "smooth" });
    $("#range").hidden = !RANGE_PAGES.has(page);
    document.title = `${PAGES[page]} · Run Log`;
    hideTip();
    render();   // charts measure their width, so draw them once their page is visible
    if (page === "more") { pushView(); backupView(); }
    if (page === "review") loadReview();
    if (page === "places") loadPlaces();
    if (page === "badges") { loadPlaces(); loadBadges(); } else state.arranging = false;
  }
  addEventListener("hashchange", () => { showPage(); scrollTo(0, 0); });

  function render() {
    if (!state.data) return;
    const all = allRuns();
    const start = rangeStart(), end = tomorrow();
    const runs = inWindow(all, start, end);
    // "previous" = the same number of days immediately before the range
    const prevStart = new Date(start); prevStart.setDate(prevStart.getDate() - Math.round((end - start) / 864e5));
    const covered = all.length && all[0].date <= new Date(prevStart.getTime() + 7 * 864e5);
    const prev = covered ? inWindow(all, prevStart, start) : [];
    const synced = state.data.synced_at ? new Date(state.data.synced_at) : null;
    const sv = state.data.strava;
    const stravaTxt = !sv ? "" : sv.connected ? ` · Strava${sv.source === "export" ? " export" : ""}: ${sv.matched} matched${sv.added ? `, ${sv.added} Strava-only` : ""}` : " · Strava not connected";
    $("#meta").textContent = `${state.data.athlete || "Garmin"} · ${all.length} runs · ${state.data.source === "demo" ? "sample data" : "synced " + (synced ? synced.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "–")}${stravaTxt}`;
    $("#note").textContent = sv?.note || ""; $("#note").hidden = !sv?.note;
    renderPlan(all); renderGlance(); renderGlide(all); renderW12(all); renderCal12(all); renderPredCard(); renderYou(all); renderKpis(runs, prev); renderFitness(all); renderWeekly(runs); renderPace(runs); renderBests(runs); renderAllTime(all); renderHeat(all); renderTable(runs); renderShoes();
    if (sectionOf(currentPage()) === "strength") renderStrength();
    if (currentPage() === "workout") renderWorkoutPage();
    if (currentPage() === "walks") renderWalks();
    if (currentPage() === "predictions") renderPredictions();
    if (currentPage() === "routes") renderRoutes();
    if (currentPage() === "review") renderReview();
    if (currentPage() === "places") renderPlaces();
    if (currentPage() === "badges") renderBadges();
  }

  // Opening the app: draw the copy of the data saved on this device straight away, then the fresh one when it
  // comes. Only a copy from this version of the app: after an update its data may not be what the new code expects.
  const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content;
  async function savedCopy(url) {
    try {
      const hit = "caches" in window && await caches.match(url);
      if (!hit || !APP_VERSION || hit.headers.get("x-app-version") !== APP_VERSION) return null;
      const body = await hit.json();
      return body && !body.error ? body : null;
    } catch { return null; }
  }
  // the server is fetching a stale plan or fitness data from Garmin in the background: ask again in a bit
  const askAgain = (res, fn, most = 8) => {
    if (!res.headers.get("x-refreshing")) { fn.tries = 0; return; }
    if ((fn.tries = (fn.tries || 0) + 1) > most) return;
    clearTimeout(fn.timer); fn.timer = setTimeout(fn, 4000);
  };

  // a sync answers as soon as it has your runs and plan, then fetches new runs' maps and best efforts and your fitness data
  // in the background: ask whether that's done, then get everything it added
  function followSync(tries = 0) {
    clearTimeout(followSync.timer);
    if (tries > 90) return;
    followSync.timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/sync"), b = await res.json();
        if (b.working || res.headers.get("x-offline")) return followSync(tries + 1);
      } catch { return followSync(tries + 1); }
      load("/api/runs", null, true); loadPred(); loadPlaces(); loadGoals(); loadPathsAgain();
    }, 2000);
  }

  async function load(url, opts, quiet = false) {
    const btn = $("#sync"); if (!quiet) btn.classList.add("busy");
    if (!opts && !state.data) savedCopy(url).then((b) => { if (b && !state.data) { state.data = overlay(b); render(); } });
    const began = Date.now(), overtaken = () => (load.answered || 0) > began;     // a later request has got through since
    const slow = setTimeout(() => { if (!opts && !quiet && !overtaken()) { state.connecting = true; renderOffline(); } }, 1500);
    try {
      const res = await fetch(url, opts), saved = res.headers.get("x-offline");
      if (saved && overtaken()) return;                      // don't put an old copy over newer data
      const back = state.offline && !saved;
      if (!opts || !saved) state.offline = saved ? (res.headers.get("x-saved-at") || true) : null;
      if (!saved) { load.answered = Date.now(); state.connecting = false; }
      if (back) { loadPlan(); loadPred(); loadReview(); loadPlaces(); loadBadges(); loadGoals(); loadPathsAgain(); }      // those had saved copies too
      const body = await res.json();
      if (!res.ok || body.error) throw new Error(body.error || res.statusText);
      if (res.headers.get("x-refreshing")) followSync();
      state.data = overlay(body); $("#error").hidden = true; render(); renderOffline();
      if (!maybeShowConflict()) maybeShowNewRun();
      if (!isOff()) flush();
    } catch (e) {
      const unreachable = e instanceof TypeError;            // no connection to the dashboard at all
      if (unreachable && overtaken()) return;
      if (unreachable) { state.offline ||= true; renderOffline(); }
      $("#error").textContent = unreachable ? `Can't reach Run Log right now${opts ? ", so it can't sync with Garmin" : ""}.` : `Couldn't load runs: ${e.message}`;
      $("#error").hidden = false;
      if (!state.data) $("#meta").textContent = "No data yet";
    } finally {
      clearTimeout(slow);
      if (!quiet) btn.classList.remove("busy");
      if (!opts && !quiet && state.connecting) { state.connecting = false; renderOffline(); }
      retrySoon();
    }
  }

  const seg = (id, attr, apply) => $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    apply(b.dataset[attr]); render();
  });
  seg("#range", "days", (v) => (state.days = +v));
  seg("#pace-mode", "m", (v) => { state.paceMode = v; localStorage.setItem("paceMode", v); });
  seg("#pred-dist", "k", (v) => (state.predDist = v));
  $("#tag-filter").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tag]"); if (!b) return;
    state.tagFilter = b.dataset.tag; render();
  });
  $("#easy-link").addEventListener("click", () => {
    state.paceMode = "easy"; localStorage.setItem("paceMode", "easy");
    $("#pace-mode").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.m === "easy"));
  });
  $("#pace-mode").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.m === state.paceMode));
  const setUnit = (v) => { state.unit = v; localStorage.setItem("unit", v);
    ["#units", "#units2"].forEach((id) => $(id).querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.u === v))); };
  seg("#units", "u", setUnit); seg("#units2", "u", setUnit);
  seg("#vo2sex", "s", (v) => localStorage.setItem("vo2sex", v));
  $("#vo2sex").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.s === localStorage.getItem("vo2sex")));
  setUnit(state.unit);
  $("#sync").addEventListener("click", () => load("/api/sync", { method: "POST" }).then(() => { loadPlan(); loadPred(); loadGoals(); loadPathsAgain(); }));
  addEventListener("scroll", hideTip, { passive: true });
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(showPage, 120); });   // phone <-> wide can change the home page

  showPage();
  load("/api/runs");
  // after a sync: your paths and route ideas are worked out again when the Routes page next shows
  const loadPathsAgain = () => { state.paths = null; state.pathsLoading = false; state.ideasKey = null; if (currentPage() === "routes") render(); };
  const applyPlan = (b) => { state.plan = b.plan; state.earlier = b.earlier || []; state.skipped = new Set(b.skipped || []); applySkips(); state.planLoaded = true; render(); };
  const loadPlan = () => {
    let fresh = false;
    if (!state.planLoaded) savedCopy("/api/plan").then((b) => { if (b && !fresh) applyPlan(b); });
    return fetch("/api/plan").then((r) => { askAgain(r, loadPlan); return r.json(); })
      .then((b) => { fresh = true; applyPlan(b); loadHomeRoutes(); })
      .catch(() => { fresh = true; state.planLoaded = true; render(); });
  };
  loadPlan();
  const loadPred = () => {
    let fresh = false;
    if (!state.pred) savedCopy("/api/predictions").then((b) => { if (b && !fresh) { state.pred = b; render(); } });
    return fetch("/api/predictions").then((r) => { askAgain(r, loadPred); return r.json(); })
      .then((b) => { fresh = true; state.pred = b; render(); })
      .catch((e) => { fresh = true; state.pred = { error: `Couldn't work out predictions: ${e.message}` }; render(); });
  };
  loadPred();
  loadReview();
  loadPlaces();
  loadBadges();
  loadGoals();

  // Back to the app after a while (e.g. reopening it from the home screen after a run): pick up anything the
  // background sync has fetched since, which also brings up "How did it go?" for new runs. Not while a pop-up is open.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 2 * 60e3 && $("#wkt").hidden) { load("/api/runs"); loadPlan(); loadPred(); loadReview(); loadPlaces(); loadBadges(); loadGoals(); loadPathsAgain(); }
  });
})();
