/*
 * Decision engine for the Dublin bike tour tool. Pure functions: no network, no page, no key.
 * Implements DECISION_POLICY.md. Numbers come from summary.json (policy_numbers, weather_factors).
 * Code computes; the AI model only explains the results this file produces.
 */
(function (root) {
  'use strict';

  var TZ = 'Europe/Dublin';
  var NOTE_WORDS = ['closed', 'closure', 'cancel', 'disruption', 'strike', 'no train', 'suspended',
                    'unavailable', 'injur', 'flood', 'sick', 'roadworks', 'out of service'];

  var fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  function dublinParts(unixSec) {
    var p = {};
    fmt.formatToParts(new Date(unixSec * 1000)).forEach(function (x) { p[x.type] = x.value; });
    return { date: p.year + '-' + p.month + '-' + p.day, hour: parseInt(p.hour, 10), minute: parseInt(p.minute, 10) };
  }

  function hhmm(unixSec) {
    var p = dublinParts(unixSec);
    return (p.hour < 10 ? '0' : '') + p.hour + ':' + (p.minute < 10 ? '0' : '') + p.minute;
  }

  function parseKV(s) {
    var o = {};
    if (s === null || s === undefined || !String(s).trim()) return o;
    String(s).split(/[;,]/).forEach(function (part) {
      var kv = part.split('=');
      if (kv.length === 2) {
        var k = kv[0].trim().toLowerCase(), v = parseFloat(kv[1]);
        if (k && !isNaN(v)) o[k] = v;
      }
    });
    return o;
  }

  // ---------- Sheet rows -> units ----------
  function toUnit(row) {
    var num = function (x, d) { var v = parseFloat(x); return isNaN(v) ? d : v; };
    return {
      unit: String(row.unit || '').trim(),
      region: String(row.region || '').trim().toLowerCase(),
      type: String(row.type || '').trim().toLowerCase(),
      county: String(row.county_code || '').trim(),
      lat: num(row.lat, NaN), lon: num(row.lon, NaN),
      tour_hours: num(row.tour_hours, 2),
      travel_mins: num(row.travel_mins, 0),
      bookings: num(row.bookings, 0),
      min_group: num(row.min_group, 4),
      hub_station_id: String(row.hub_station_id || '').trim(),
      bikes: num(row.bikes_available, 12),
      guide_available: num(row.guide_available, 1),
      slots: String(row.slots || '').split(/[;,]/).map(function (s) { return parseInt(s, 10); }).filter(function (n) { return !isNaN(n); }),
      notes: String(row.notes || '').trim(),
      rehearse_weather: String(row.rehearse_weather || '').trim(),
      rehearse_resource: String(row.rehearse_resource || '').trim()
    };
  }

  // ---------- forecast normalisation ----------
  // raw: one Open-Meteo location (hourly + daily, unixtime, UTC). Returns today's Dublin hours and sunrise/sunset.
  function normaliseForecast(raw, today) {
    var H = raw.hourly, hours = [];
    for (var i = 0; i < H.time.length; i++) {
      if (dublinParts(H.time[i]).date === today) {
        hours.push({ t: H.time[i], localHour: dublinParts(H.time[i]).hour,
                     temp: H.temperature_2m[i], rain: H.precipitation[i],
                     wind: H.wind_speed_10m[i], gust: H.wind_gusts_10m[i],
                     vis: H.visibility ? H.visibility[i] : null });
      }
    }
    var sunrise = null, sunset = null;
    for (var d = 0; d < raw.daily.sunrise.length; d++) {
      if (dublinParts(raw.daily.sunrise[d]).date === today) { sunrise = raw.daily.sunrise[d]; sunset = raw.daily.sunset[d]; }
    }
    return { hours: hours, sunrise: sunrise, sunset: sunset };
  }

  // ---------- weather score ----------
  function rainFactor(mm, F) {
    var r = F.rain_mm_per_h;
    if (mm <= 0.05) return r['dry (<=0.05)'];
    if (mm <= 0.5) return r['drizzle (0.05-0.5)'];
    if (mm <= 2) return r['light (0.5-2)'];
    return r['heavy (>2)'];
  }
  function windFactor(kmh, F) {
    var w = F.mean_wind_kmh;
    if (kmh <= 15) return w['<15'];
    if (kmh <= 25) return w['15-25'];
    if (kmh <= 35) return w['25-35'];
    return w['>35'];
  }
  function tempFactor(c, F) {
    var t = F.temperature_c;
    if (c <= 5) return t['<5'];
    if (c <= 10) return t['5-10'];
    if (c <= 15) return t['10-15'];
    return t['>15'];
  }

  function hourEval(h, fc, F, rehearsal) {
    var o = rehearsal || {};
    var v = {
      rain: o.rain !== undefined ? o.rain : h.rain,
      wind: o.wind !== undefined ? o.wind : h.wind,
      gust: o.gust !== undefined ? o.gust : h.gust,
      temp: o.temp !== undefined ? o.temp : h.temp,
      vis: o.vis !== undefined ? o.vis : h.vis
    };
    var mid = h.t + 1800;
    var dark = o.dark !== undefined ? o.dark === 1 : (mid < fc.sunrise || mid > fc.sunset);
    var fr = rainFactor(v.rain, F), fw = windFactor(v.wind, F), ft = tempFactor(v.temp, F), fd = dark ? F.after_dark : 1;
    return {
      t: h.t, local: hhmm(h.t), localHour: h.localHour,
      rain: v.rain, wind: v.wind, gust: v.gust, temp: v.temp, vis: v.vis, dark: dark,
      f_rain: fr, f_wind: fw, f_temp: ft, f_dark: fd,
      score: Math.min(100, fr * fw * ft * fd * 100)
    };
  }

  function mean(a) { var s = 0; a.forEach(function (x) { s += x; }); return a.length ? s / a.length : 0; }

  // ---------- warnings ----------
  function relevantWarnings(warnings, unit, startT, endT) {
    var out = [];
    (warnings || []).forEach(function (w) {
      var level = String(w.level || '').toLowerCase();
      var type = String(w.type || '').toLowerCase();
      if (level !== 'yellow' && level !== 'orange' && level !== 'red') return;
      var kindOk = level === 'yellow' ? (type === 'wind' || type === 'rain' || type === 'thunderstorm') : true;
      if (!kindOk) return;
      var regions = w.regions || [];
      var all = level !== 'yellow';
      if (!all && regions.indexOf(unit.county) < 0) return;
      var onset = Date.parse(w.onset) / 1000, expiry = Date.parse(w.expiry) / 1000;
      if (isNaN(onset) || isNaN(expiry)) { out.push(w); return; }
      if (onset <= endT && expiry >= startT) out.push(w);
    });
    return out;
  }

  // ---------- one window ----------
  function evalWindow(hourObjs, unit, fc, F, P, warnings, rehearsal, dur) {
    var per = hourObjs.map(function (h) { return hourEval(h, fc, F, rehearsal); });
    var reasons = [];
    var gustLimit = unit.type === 'coastal' ? P.gust_nogo_kmh.coastal : P.gust_nogo_kmh.city;
    per.forEach(function (p) {
      if (p.rain > P.rain_nogo_mm_per_h) reasons.push('Heavy rain ' + p.rain + ' mm/h at ' + p.local + ' (limit ' + P.rain_nogo_mm_per_h + ')');
      if (p.gust >= gustLimit) reasons.push('Gusts ' + p.gust + ' km/h at ' + p.local + ' (limit ' + gustLimit + ' for ' + (unit.type === 'coastal' ? 'coastal' : 'city') + ' tours)');
      if (p.wind >= P.mean_wind_nogo_kmh) reasons.push('Mean wind ' + p.wind + ' km/h at ' + p.local + ' (limit ' + P.mean_wind_nogo_kmh + ')');
      if ((unit.type === 'twilight' || unit.type === 'night') && p.vis !== null && p.vis !== undefined && p.vis < P.visibility_nogo_m)
        reasons.push('Visibility ' + Math.round(p.vis) + ' m at ' + p.local + ' (limit ' + P.visibility_nogo_m + ' m for low-light tours)');
    });
    var startT = per[0].t, endT = per[per.length - 1].t + 3600;
    var endDay = startT + dur * 3600;                       // real finish time (a 1.5 h tour ends on the half hour)
    var warn = relevantWarnings(warnings, unit, startT, endT);
    warn.forEach(function (w) { reasons.push('Met Eireann ' + w.level + ' ' + w.type + ' warning: ' + w.headline); });
    var daylightOk = true;
    if (unit.type !== 'night' && unit.type !== 'twilight') {
      var limit = fc.sunset - P.daylight_buffer_minutes * 60;
      if (endDay > limit) { daylightOk = false; reasons.push('Tour would end at ' + hhmm(endDay) + ', after ' + hhmm(limit) + ' (sunset ' + hhmm(fc.sunset) + ' minus ' + P.daylight_buffer_minutes + ' min)'); }
    }
    return {
      hours: per, start: startT, end: endDay, startLocal: hhmm(startT), endLocal: hhmm(endDay), duration: dur,
      score: mean(per.map(function (p) { return p.score; })),
      overrides: reasons.filter(function (r) { return !/^Tour would end/.test(r); }),
      daylightOk: daylightOk, daylightReason: reasons.filter(function (r) { return /^Tour would end/.test(r); }),
      warnings: warn
    };
  }

  function noteFlag(notes) {
    var n = String(notes || '').toLowerCase();
    for (var i = 0; i < NOTE_WORDS.length; i++) if (n.indexOf(NOTE_WORDS[i]) >= 0) return NOTE_WORDS[i];
    return null;
  }

  // ---------- one unit, one slot ----------
  function evaluateSlot(unit, plan, fc, F, P, warnings, rehearsal) {
    var slot = plan.slot, dur = plan.dur, mode = plan.mode;
    var byHour = {};
    fc.hours.forEach(function (h) { byHour[h.localHour] = h; });
    var need = [];
    for (var k = 0; k < Math.ceil(dur); k++) need.push(slot + k);
    var missing = need.filter(function (h) { return !byHour[h]; });
    if (missing.length) return { slot: slot, mode: mode, level: 'NO-GO', score: 0, reasons: ['Forecast missing for hour(s) ' + missing.join(', ')], window: null, full: null };

    var full = evalWindow(need.map(function (h) { return byHour[h]; }), unit, fc, F, P, warnings, rehearsal, dur);
    var fullOk = full.overrides.length === 0 && full.daylightOk;
    if (fullOk && full.score >= P.go_at_or_above) {
      return { slot: slot, mode: mode, level: 'GO', score: full.score, reasons: [], window: full, full: full };
    }
    var best = null, len = 2;
    var starts = need.length > len ? need.slice(0, need.length - len + 1) : [need[0]];
    starts.forEach(function (s) {
      var hs = need.length > len ? [byHour[s], byHour[s + 1]] : need.map(function (h) { return byHour[h]; });
      var w = evalWindow(hs, unit, fc, F, P, warnings, rehearsal, need.length > len ? len : dur);
      if (w.overrides.length === 0 && w.daylightOk && w.score >= P.go_short_from) {
        if (!best || w.score > best.score) best = w;
      }
    });
    if (best) {
      return { slot: slot, mode: mode, level: 'GO-SHORT', score: best.score, reasons: fullOk ? ['Full-length score ' + full.score.toFixed(1) + ' is below ' + P.go_at_or_above] : full.overrides.concat(full.daylightReason).slice(0, 3), window: best, full: full };
    }
    var why = full.overrides.concat(full.daylightReason);
    if (!why.length) why = ['Score ' + full.score.toFixed(1) + ' is below ' + P.go_short_from];
    return { slot: slot, mode: mode, level: 'NO-GO', score: full.score, reasons: why, window: full, full: full };
  }

  // ---------- seasonal schedule ----------
  // Winter time (clocks on GMT): long tours at 12:00, short tours at 14:00, Phoenix Park Twilight at 16:00. Summer time: long tours at 14:00 and 16:00.
  function isWinterTime(today) {
    return dublinParts(Date.parse(today + 'T12:00:00Z') / 1000).hour === 12;
  }
  function slotPlan(u, slot, winter, P) {
    if (u.type === 'night') return { slot: slot, dur: u.tour_hours, mode: 'night' };
    var S = P.season_schedule;
    if (u.type === 'twilight') {
      if (winter && S.winter.twilight_slots.indexOf(slot) >= 0) return { slot: slot, dur: Math.min(u.tour_hours, S.winter.twilight_tour_hours), mode: 'twilight' };
      return null;
    }
    if (winter) {
      if (S.winter.long_slots.indexOf(slot) >= 0) return { slot: slot, dur: u.tour_hours, mode: 'long' };
      if (S.winter.short_slots.indexOf(slot) >= 0) return { slot: slot, dur: Math.min(u.tour_hours, S.winter.short_tour_hours), mode: 'short' };
      return null;
    }
    if (S.summer.long_slots.indexOf(slot) >= 0) return { slot: slot, dur: u.tour_hours, mode: 'long' };
    return null;
  }



  // ---------- one weather condition -> score and action (used by the "what the numbers mean" grid and the tests) ----------
  // c = { rain mm/h, wind km/h, temp C (default 12), dark (true/false), gust km/h (optional), type 'coastal'|'city' }
  function scoreFor(c, F) {
    var t = c.temp === undefined ? 12 : c.temp;
    return Math.min(100, rainFactor(c.rain, F) * windFactor(c.wind, F) * tempFactor(t, F) * (c.dark ? F.after_dark : 1) * 100);
  }
  function cellAction(c, F, P) {
    var s = scoreFor(c, F), ov = [];
    if (c.rain > P.rain_nogo_mm_per_h) ov.push('rain');
    if (c.wind >= P.mean_wind_nogo_kmh) ov.push('wind');
    var gl = c.type === 'coastal' ? P.gust_nogo_kmh.coastal : P.gust_nogo_kmh.city;
    if (c.gust !== undefined && c.gust >= gl) ov.push('gust');
    var level = ov.length ? 'NO-GO' : s >= P.go_at_or_above ? 'GO' : s >= P.go_short_from ? 'GO-SHORT' : 'NO-GO';
    return { score: s, level: level, override: ov };
  }

  // ---------- hour-by-hour grid (for the heat table and detail chart) ----------
  // For each local hour in [from, to]: the weather score and any safety override that would trigger in that hour.
  function hourGrid(unit, fc, F, P, rehearsal, from, to) {
    var out = [], gustLimit = unit.type === 'coastal' ? P.gust_nogo_kmh.coastal : P.gust_nogo_kmh.city;
    fc.hours.forEach(function (h) {
      if (h.localHour < from || h.localHour > to) return;
      var e = hourEval(h, fc, F, rehearsal), flags = [];
      if (e.rain > P.rain_nogo_mm_per_h) flags.push('rain ' + e.rain + ' mm/h');
      if (e.gust >= gustLimit) flags.push('gusts ' + e.gust + ' km/h');
      if (e.wind >= P.mean_wind_nogo_kmh) flags.push('wind ' + e.wind + ' km/h');
      if ((unit.type === 'twilight' || unit.type === 'night') && e.vis !== null && e.vis !== undefined && e.vis < P.visibility_nogo_m) flags.push('visibility ' + Math.round(e.vis) + ' m');
      out.push({ h: h.localHour, e: e, score: e.score, flags: flags, gustLimit: gustLimit });
    });
    return out;
  }

  // ---------- allocation of guides and bikes ----------
  function capacityOf(u) { return Math.max(0, Math.min(u.bookings, u.bikes)); }

  function pickBest(cands, P) {
    if (!cands.length) return null;
    var top = Math.max.apply(null, cands.map(function (c) { return c.ev.score; }));
    var near = cands.filter(function (c) { return top - c.ev.score <= P.tie_margin_points; });
    near.sort(function (a, b) {
      return capacityOf(b.unit) - capacityOf(a.unit) || a.unit.travel_mins - b.unit.travel_mins || a.unit.unit.localeCompare(b.unit.unit);
    });
    return { chosen: near[0], top: top, near: near };
  }

  function run(input) {
    var P = input.P, F = input.F, today = input.today;
    var useRehearsal = input.useRehearsal !== false;
    var units = input.rows.map(toUnit).filter(function (u) { return u.unit; });
    var winter = isWinterTime(today);

    // guide availability and hub bikes per region (rehearsal can lower them)
    var guideOn = {}, hubBikes = {};
    units.forEach(function (u) {
      var rr = useRehearsal ? parseKV(u.rehearse_resource) : {};
      if (rr.bikes !== undefined) u.bikes = rr.bikes;
      var g = rr.guide !== undefined ? rr.guide : u.guide_available;
      u.rehearsedResource = rr.bikes !== undefined || rr.guide !== undefined;
      if (guideOn[u.region] === undefined || g < guideOn[u.region]) guideOn[u.region] = g;
      if (hubBikes[u.region] === undefined || u.bikes < hubBikes[u.region]) hubBikes[u.region] = u.bikes;
    });

    var results = [];
    units.forEach(function (u) {
      var fc = input.forecasts[u.unit];
      var rw = useRehearsal ? parseKV(u.rehearse_weather) : {};
      var hasRw = Object.keys(rw).length > 0;
      var slots = [];
      if (!fc || !fc.hours.length) {
        results.push({ unit: u, slots: [], best: { slot: null, level: 'NO-GO', score: 0, reasons: ['No forecast could be read for this place'], window: null }, rehearsedWeather: hasRw });
        return;
      }
      u.slots.forEach(function (s) {
        var plan = slotPlan(u, s, winter, P);
        if (plan) slots.push(evaluateSlot(u, plan, fc, F, P, input.warnings, hasRw ? rw : null));
      });
      if (!slots.length) {
        results.push({ unit: u, slots: [], best: { slot: null, level: 'NOT-OFFERED', score: 0, reasons: ['Not offered in the ' + (winter ? 'winter' : 'summer') + ' schedule'], window: null }, rehearsedWeather: hasRw });
        return;
      }
      var order = { 'GO': 2, 'GO-SHORT': 1, 'NO-GO': 0 };
      var best = slots.slice().sort(function (a, b) { return order[b.level] - order[a.level] || b.score - a.score || a.slot - b.slot; })[0];
      var nf = noteFlag(u.notes);
      if (nf) {
        best = { slot: best.slot, mode: best.mode, level: 'NO-GO', score: best.score, reasons: ['Note says "' + nf + '": ' + u.notes].concat(best.reasons), window: best.window, full: best.full };
        slots = slots.map(function (s) { return { slot: s.slot, mode: s.mode, level: 'NO-GO', score: s.score, reasons: ['Note says "' + nf + '"'], window: s.window, full: s.full }; });
      }
      results.push({ unit: u, slots: slots, best: best, rehearsedWeather: hasRw, noteFlag: nf, guideOn: guideOn[u.region] !== 0 });
    });

    // ----- allocation -----
    var viable = function (r) { return (r.best.level === 'GO' || r.best.level === 'GO-SHORT') && r.unit.bookings >= r.unit.min_group && guideOn[r.unit.region] !== 0 && r.unit.bikes >= r.unit.min_group; };
    var status = {};
    results.forEach(function (r) {
      var u = r.unit;
      if (r.best.level === 'NOT-OFFERED') status[u.unit] = { code: 'NOT-OFFERED', text: r.best.reasons[0] };
      else if (r.best.level === 'NO-GO') status[u.unit] = { code: 'NO-GO', text: 'NO-GO: ' + (r.best.reasons[0] || '') };
      else if (guideOn[u.region] === 0) status[u.unit] = { code: 'NOT-RUN', text: 'Weather allows it, but the ' + u.region + ' guide is not available' };
      else if (u.bookings < u.min_group) status[u.unit] = { code: 'NOT-RUN', text: 'Weather allows it, but bookings (' + u.bookings + ') are below the minimum group (' + u.min_group + ')' };
      else if (u.bikes < u.min_group) status[u.unit] = { code: 'NOT-RUN', text: 'Weather allows it, but only ' + u.bikes + ' bikes are available' };
      else status[u.unit] = { code: 'WAIT', text: '' };
    });

    var guides = {};
    // The scheduled slot of a tour: the season's first long slot (winter 12:00, summer 14:00), Twilight 16:00, City-by-Night 18:00.
    var schedSlot = function (u) {
      var S = P.season_schedule;
      if (u.type === 'night') return u.slots[0];
      if (u.type === 'twilight') return S.winter.twilight_slots[0];
      return winter ? S.winter.long_slots[0] : S.summer.long_slots[0];
    };
    var assign = function (region, kind, list) {
      var cands = list.filter(function (r) { return viable(r); }).map(function (r) { return { unit: r.unit, ev: r.best, r: r }; });
      // Rule 5.2: a scheduled tour that is already GO runs as planned (no retiming or rerouting of a tour that is fine).
      var sticky = false, pick = null;
      var ordered = list.slice().sort(function (a, b) { return capacityOf(b.unit) - capacityOf(a.unit) || a.unit.travel_mins - b.unit.travel_mins || a.unit.unit.localeCompare(b.unit.unit); });
      var sc = ordered[0];
      if (sc && viable(sc)) {
        var sev = sc.slots.filter(function (s) { return s.slot === schedSlot(sc.unit); })[0];
        if (sev && sev.level === 'GO') {
          sc.best = { slot: sev.slot, mode: sev.mode, level: sev.level, score: sev.score, reasons: sev.reasons, window: sev.window, full: sev.full };
          var cc = { unit: sc.unit, ev: sc.best, r: sc };
          pick = { chosen: cc, top: sev.score, near: [cc] }; sticky = true;
          cands = cands.map(function (o) { return o.unit.unit === sc.unit.unit ? cc : o; });
        }
      }
      if (!pick) pick = pickBest(cands, P);
      if (!pick) { guides[region + ':' + kind] = null; return null; }
      var c = pick.chosen;
      var cap = capacityOf(c.unit);
      status[c.unit.unit] = {
        code: 'RUN', riders: cap, waitlist: Math.max(0, c.unit.bookings - c.unit.bikes),
        text: 'RUNS at ' + c.r.best.window.startLocal + ' (' + c.r.best.level + ')',
        why: sticky ? 'The scheduled tour is GO, so it runs as planned (' + c.r.best.score.toFixed(1) + ').' : pick.near.length > 1 ? 'Scores within ' + P.tie_margin_points + ' points of each other (' + pick.near.map(function (n) { return n.unit.unit + ' ' + n.ev.score.toFixed(1); }).join(', ') + '): most bookings (capped at the bikes available), then shorter travel, decided it.' : 'Highest score in the ' + region + ' region.'
      };
      cands.forEach(function (o) {
        if (o.unit.unit !== c.unit.unit) {
          var gap = pick.top - o.ev.score;
          if (sticky) { status[o.unit.unit] = { code: 'NOT-RUN', text: 'Weather allows it, but the ' + region + ' guide runs ' + c.unit.unit + ' as scheduled (it is GO)' }; return; }
          status[o.unit.unit] = { code: 'NOT-RUN', text: 'Weather allows it, but the ' + region + ' guide runs ' + c.unit.unit + ' instead (' + (gap > P.tie_margin_points ? 'score ' + o.ev.score.toFixed(1) + ' vs ' + c.r.best.score.toFixed(1) : 'scores within ' + P.tie_margin_points + ' points; ' + (capacityOf(c.unit) !== capacityOf(o.unit) ? c.unit.unit + ' has ' + capacityOf(c.unit) + ' riders vs ' + capacityOf(o.unit) : 'equal riders, so the shorter journey (' + c.unit.travel_mins + ' vs ' + o.unit.travel_mins + ' min) decides')) + ')' };
        }
      });
      guides[region + ':' + kind] = c.unit.unit;
      return c;
    };
    ['south', 'north'].forEach(function (rg) {
      assign(rg, 'afternoon', results.filter(function (r) { return r.unit.region === rg && r.unit.type !== 'night' && r.unit.type !== 'twilight'; }));
    });
    assign('city', 'afternoon', results.filter(function (r) { return r.unit.region === 'city' && r.unit.type !== 'night' && r.unit.type !== 'twilight'; }));
    assign('city', 'twilight', results.filter(function (r) { return r.unit.type === 'twilight'; }));
    var night = assign('city', 'night', results.filter(function (r) { return r.unit.type === 'night'; }));

    // spare guides: regional guides with no tour today and the guide available
    var spares = [];
    if (night) {
      var base = capacityOf(night.unit), bookings = night.unit.bookings;
      var riders = base, used = [];
      ['south', 'north'].forEach(function (rg) {
        var has = guides[rg + ':afternoon'];
        if (!has && guideOn[rg] !== 0 && bookings > riders) {
          var add = hubBikes[rg] || 0;
          if (add > 0) { riders = Math.min(bookings, riders + add); used.push(rg); }
        }
      });
      status[night.unit.unit].riders = riders;
      status[night.unit.unit].waitlist = Math.max(0, bookings - (base + used.reduce(function (a, rg) { return a + (hubBikes[rg] || 0); }, 0)));
      if (used.length) status[night.unit.unit].text += ' with ' + used.join(' and ') + ' guide(s) and bikes reassigned';
      spares = used;
    }

    results.forEach(function (r) { r.status = status[r.unit.unit]; });
    return {
      today: today, winter: winter, results: results, guides: guides, spares: spares, guideOn: guideOn, hubBikes: hubBikes,
      usedRehearsal: useRehearsal && results.some(function (r) { return r.rehearsedWeather || r.unit.rehearsedResource; })
    };
  }

  // Minimal CSV parser (handles quoted fields, commas and line breaks inside quotes). Returns an array of row objects.
  function parseCSV(text) {
    var rows = [], row = [], cell = '', q = false, i, c;
    text = String(text).replace(/^\uFEFF/, '');
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    if (!rows.length) return [];
    var head = rows[0].map(function (h) { return h.trim(); });
    return rows.slice(1).map(function (r) {
      var o = {};
      head.forEach(function (h, k) { o[h] = r[k] === undefined ? '' : r[k]; });
      return o;
    });
  }

  var api = { run: run, parseCSV: parseCSV, toUnit: toUnit, parseKV: parseKV, normaliseForecast: normaliseForecast,
              evaluateSlot: evaluateSlot, hourGrid: hourGrid, scoreFor: scoreFor, cellAction: cellAction, isWinterTime: isWinterTime, slotPlan: slotPlan, hourEval: hourEval, dublinParts: dublinParts, hhmm: hhmm, noteFlag: noteFlag };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TourEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
