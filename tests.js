/*
 * Engine tests. Run on macOS with:
 *   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc site/engine.js site/tests.js
 * Every expected value below was worked out by hand from DECISION_POLICY.md and the Sheet BEFORE the engine was run.
 */
var E = TourEngine;
var SUMMARY = JSON.parse(readFile('site/summary.json'));
var SHEET = E.parseCSV(readFile('sheet/sheet_template.csv'));
var F = SUMMARY.weather_factors, P = SUMMARY.policy_numbers;
var pass = 0, fail = 0;
function check(name, got, want) {
  var ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else fail++;
  print((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   got ' + JSON.stringify(got) + '   want ' + JSON.stringify(want)));
}
function near(name, got, want, tol) {
  var ok = Math.abs(got - want) <= (tol || 0.05);
  if (ok) pass++; else fail++;
  print((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   got ' + got + '   want ' + want));
}

// Build a day of hourly forecast. offset = hours local is ahead of UTC (1 in summer, 0 in winter).
function day(y, m, d, offset, sunriseUTC, sunsetUTC, fn) {
  var hours = [], t;
  for (var h = 0; h < 24; h++) {
    t = Date.UTC(y, m - 1, d, h - offset) / 1000;
    var w = fn(h);
    hours.push({ t: t, localHour: h, temp: w.temp, rain: w.rain, wind: w.wind, gust: w.gust });
  }
  return { hours: hours, sunrise: Date.UTC(y, m - 1, d, sunriseUTC[0], sunriseUTC[1]) / 1000, sunset: Date.UTC(y, m - 1, d, sunsetUTC[0], sunsetUTC[1]) / 1000 };
}
var calm = function () { return { temp: 12, rain: 0, wind: 12, gust: 25 }; };
function june(fn) { return day(2026, 6, 22, 1, [3, 57], [20, 56], fn || calm); }
function dec(fn) { return day(2026, 12, 7, 0, [8, 25], [16, 7], fn || calm); }
function allUnits(fc) { var o = {}; SHEET.forEach(function (r) { o[r.unit] = fc; }); return o; }
function go(today, forecasts, warnings, rows, useRehearsal) {
  return E.run({ rows: rows || SHEET, forecasts: forecasts, warnings: warnings || [], F: F, P: P, today: today, useRehearsal: useRehearsal });
}
function res(out, unit) { return out.results.filter(function (r) { return r.unit.unit === unit; })[0]; }
function copyRows(mod) { return SHEET.map(function (r) { var c = {}; for (var k in r) c[k] = r[k]; if (mod) mod(c); return c; }); }

// ---------- 0. sheet and basics ----------
check('Sheet has 9 rows', SHEET.length, 9);
check('Sheet has 18 columns', Object.keys(SHEET[0]).length, 18);
check('parseKV', E.parseKV('rain=1.5;wind=30;gust=55'), { rain: 1.5, wind: 30, gust: 55 });
check('clock: 12:00 UTC on 22 Jun 2026 is 13:00 in Dublin', E.dublinParts(Date.UTC(2026, 5, 22, 12) / 1000).hour, 13);
check('clock: 12:00 UTC on 7 Dec 2026 is 12:00 in Dublin', E.dublinParts(Date.UTC(2026, 11, 7, 12) / 1000).hour, 12);

// ---------- T1. Perfect June day ----------
// Hand work: temp 12 (x1.00), rain 0 (x1.00), wind 12 (x1.00), daylight all day (20:00 local = 19:00 UTC, sunset 20:56 UTC).
// Every hour scores 100. Everything is GO. Slot ties go to the earlier slot (14:00; night 18:00).
// South: bray 9, killiney 6, south_bull_wall 10 bookings, all 100: most bookings -> south_bull_wall.
// North: howth 11, portmarnock 7, dollymount 5 -> howth. City: phoenix_park 8 runs. Night: 14 bookings, 12 bikes -> 12 riders, 2 waitlisted.
var t1 = go('2026-06-22', allUnits(june()));
check('T1 bray score', Math.round(res(t1, 'bray').best.score), 100);
check('T1 all GO except Phoenix Park Twilight, which is winter only', t1.results.filter(function (r) { return r.unit.type !== 'twilight'; }).every(function (r) { return r.best.level === 'GO'; }), true);
check('T1 Phoenix Park Twilight not offered in summer', [res(t1, 'phoenix_twilight').best.level, res(t1, 'phoenix_twilight').status.code], ['NOT-OFFERED', 'NOT-OFFERED']);
check('T1 south guide runs south_bull_wall', t1.guides['south:afternoon'], 'south_bull_wall');
check('T1 north guide runs howth', t1.guides['north:afternoon'], 'howth');
check('T1 city afternoon is phoenix_park at 14:00', [t1.guides['city:afternoon'], res(t1, 'phoenix_park').best.window.startLocal], ['phoenix_park', '14:00']);
check('T1 night at 18:00', res(t1, 'city_by_night').best.window.startLocal, '18:00');
check('T1 night riders and waitlist', [res(t1, 'city_by_night').status.riders, res(t1, 'city_by_night').status.waitlist], [12, 2]);
check('T1 bray not run', res(t1, 'bray').status.code, 'NOT-RUN');
check('T1 summer schedule offers only 14:00 and 16:00 to day tours (no noon slot)', res(t1, 'bray').slots.map(function (s) { return s.slot; }), [14, 16]);

// ---------- T2. Scores, margin and tie-break ----------
// Hand work (temp 12 unless stated): bray wind 20 -> x0.96 = 96.0; killiney wind 36 -> x0.78 = 78.0 (GO-SHORT);
// south_bull_wall temp 4 -> x0.93 = 93.0. bray 96 vs sbw 93: difference 3 <= 5 margin -> more bookings wins: sbw 10 > bray 9.
// north: howth gust 62 >= 60 coastal limit -> NO-GO even with the most bookings; portmarnock 100 (7) beats dollymount 100 (5).
var f2 = allUnits(june());
f2.bray = june(function () { return { temp: 12, rain: 0, wind: 20, gust: 30 }; });
f2.killiney = june(function () { return { temp: 12, rain: 0, wind: 36, gust: 45 }; });
f2.south_bull_wall = june(function () { return { temp: 4, rain: 0, wind: 12, gust: 25 }; });
f2.howth = june(function () { return { temp: 12, rain: 0, wind: 12, gust: 62 }; });
var t2 = go('2026-06-22', f2);
near('T2 bray score 96', res(t2, 'bray').best.score, 96);
near('T2 killiney score 78', res(t2, 'killiney').best.score, 78);
check('T2 killiney is GO-SHORT', res(t2, 'killiney').best.level, 'GO-SHORT');
near('T2 sbw score 93', res(t2, 'south_bull_wall').best.score, 93);
check('T2 south tie-break: more bookings wins within 5 points', t2.guides['south:afternoon'], 'south_bull_wall');
check('T2 howth NO-GO on gusts', res(t2, 'howth').best.level, 'NO-GO');
check('T2 north runs portmarnock', t2.guides['north:afternoon'], 'portmarnock');

// ---------- T3. A scheduled tour that is already GO keeps its place, even when another destination scores higher ----------
// bray 96 vs sbw with temp 4 and wind 20: 0.93*0.96 = 89.28, which is GO (>= 85). sbw is the region's scheduled tour (most booked, 10) and GO, so it runs
// although bray scores 6.72 points higher (rule 5.2: no retiming or rerouting of a tour that is fine). Before this rule, bray won.
var f3 = allUnits(june());
f3.bray = june(function () { return { temp: 12, rain: 0, wind: 20, gust: 30 }; });
f3.south_bull_wall = june(function () { return { temp: 4, rain: 0, wind: 20, gust: 30 }; });
f3.killiney = june(function () { return { temp: 12, rain: 0, wind: 36, gust: 45 }; });
var t3 = go('2026-06-22', f3);
near('T3 sbw score 89.28', res(t3, 'south_bull_wall').best.score, 89.28);
check('T3 south keeps the scheduled GO tour (sbw) although bray scores higher', t3.guides['south:afternoon'], 'south_bull_wall');

// ---------- T4. Warnings ----------
// Yellow wind warning for Dublin EI07 from 15:00 to 20:00 local (14:00 to 19:00 UTC). It overlaps 14:00-16:00 and 16:00-18:00 tours
// and the night tours. Bray is EI31 (Wicklow), not covered -> Bray runs. All EI07 units NO-GO.
var warnY = [{ level: 'yellow', type: 'Wind', regions: ['EI07'], onset: '2026-06-22T15:00:00+01:00', expiry: '2026-06-22T20:00:00+01:00', headline: 'Wind warning for Dublin' }];
var t4 = go('2026-06-22', allUnits(june()), warnY);
check('T4 bray still runs (Wicklow not covered)', t4.guides['south:afternoon'], 'bray');
check('T4 howth NO-GO under yellow warning', res(t4, 'howth').best.level, 'NO-GO');
check('T4 phoenix_park NO-GO', res(t4, 'phoenix_park').best.level, 'NO-GO');
check('T4 night NO-GO', res(t4, 'city_by_night').best.level, 'NO-GO');
// An orange warning of any type, any county, stops everything.
var warnO = [{ level: 'orange', type: 'Rain', regions: ['EI31'], onset: '2026-06-22T00:00:00+01:00', expiry: '2026-06-22T23:59:00+01:00', headline: 'Rain warning' }];
var t4b = go('2026-06-22', allUnits(june()), warnO);
check('T4b orange stops all offered tours', t4b.results.filter(function (r) { return r.unit.type !== 'twilight'; }).every(function (r) { return r.best.level === 'NO-GO'; }), true);
// A yellow low-temperature warning is not a wind/rain/thunderstorm warning -> ignored.
var warnL = [{ level: 'yellow', type: 'Low Temperature', regions: ['EI07'], onset: '2026-06-22T00:00:00+01:00', expiry: '2026-06-22T23:59:00+01:00', headline: 'Low temp' }];
check('T4c yellow low-temperature warning ignored', go('2026-06-22', allUnits(june()), warnL).results.filter(function (r) { return r.unit.type !== 'twilight'; }).every(function (r) { return r.best.level === 'GO'; }), true);

// ---------- T5. December (winter time): long tours at noon, short tours at 14:00 and 16:00 ----------
// Sunset 16:07 GMT, day tours must finish by 15:37. Calm mild day: every daylight hour scores 100.
// 12:00 long: bray and killiney 3 h end 15:00 -> GO; south_bull_wall 2 h ends 14:00 -> GO.
// 14:00 short = 1.5 h, ends 15:30 <= 15:37 -> GO. 16:00 short ends 17:30 -> NO-GO (daylight). Ties go to the earlier slot -> 12:00.
// South: sbw 10 bookings beats bray 9 and killiney 6. North: howth 11. City: phoenix_park 8, all at 12:00.
// Night 18:00 and 20:00 are dark -> x0.94 = 94 -> GO at 18:00. Bookings 14, base 12 bikes; both regional guides have tours -> no spare -> riders 12, waitlist 2.
var t5 = go('2026-12-07', allUnits(dec()));
check('T5 winter detected', t5.winter, true);
check('T5 winter schedule offers 12, 14 and 16', res(t5, 'bray').slots.map(function (s) { return s.slot; }), [12, 14, 16]);
check('T5 slot modes long, short, short', res(t5, 'bray').slots.map(function (s) { return s.mode; }), ['long', 'short', 'short']);
var bray5 = res(t5, 'bray').slots;
check('T5 bray noon long GO to 15:00', [bray5[0].level, bray5[0].window.startLocal, bray5[0].window.endLocal], ['GO', '12:00', '15:00']);
check('T5 bray 14:00 short GO, ends 15:30', [bray5[1].level, bray5[1].window.endLocal], ['GO', '15:30']);
check('T5 bray 16:00 short NO-GO on daylight', bray5[2].level, 'NO-GO');
check('T5 guides run at noon', [t5.guides['south:afternoon'], t5.guides['north:afternoon'], t5.guides['city:afternoon'], res(t5, 'howth').best.slot], ['south_bull_wall', 'howth', 'phoenix_park', 12]);
near('T5 night score 94', res(t5, 'city_by_night').best.score, 94);
check('T5 night GO at 18:00', [res(t5, 'city_by_night').best.level, res(t5, 'city_by_night').best.window.startLocal], ['GO', '18:00']);
check('T5 night riders 12, waitlist 2, no spare guide', [res(t5, 'city_by_night').status.riders, res(t5, 'city_by_night').status.waitlist, t5.spares], [12, 2, []]);

// ---------- T10. Long tour defaults to short when the weather is poorer (winter, noon) ----------
// Howth, 7 Dec: rain 1 mm/h at 12:00 and 13:00 (light x0.79), wind 20 km/h all day (x0.96), temp 12.
// Hour scores: 12:00 and 13:00 = 75.84; 14:00 = 96. Full 3 h average = (75.84 + 75.84 + 96) / 3 = 82.56 -> below 85 -> GO-SHORT.
// Best 2-hour window: 12-14 = 75.84; 13-15 = (75.84 + 96) / 2 = 85.92 -> window 13:00 to 15:00 (ends 15:00, before 15:37).
// The 14:00 short tour (hours 14 and 15, dry, x0.96) scores 96 -> GO, so the engine's best slot for howth is 14:00.
var f10 = allUnits(dec());
f10.howth = dec(function (h) { return { temp: 12, rain: (h === 12 || h === 13) ? 1 : 0, wind: 20, gust: 30 }; });
var t10 = go('2026-12-07', f10);
var h10 = res(t10, 'howth').slots;
near('T10 noon full 3 h score 82.56', h10[0].full.score, 82.56);
check('T10 noon long defaults to GO-SHORT', h10[0].level, 'GO-SHORT');
near('T10 noon shortened window score 85.92', h10[0].window.score, 85.92);
check('T10 shortened window 13:00 to 15:00', [h10[0].window.startLocal, h10[0].window.endLocal], ['13:00', '15:00']);
check('T10 best slot for howth is the dry 14:00 short tour', [res(t10, 'howth').best.slot, res(t10, 'howth').best.level], [14, 'GO']);
near('T10 14:00 short score 96', h10[1].score, 96);

// ---------- T11. Where the 16:00 short tour comes back, and the clock change dates ----------
// 10 March 2026 (still GMT): sunset 18:10, limit 17:40. 16:00 short ends 17:30 -> GO.
var t11 = go('2026-03-10', allUnits(day(2026, 3, 10, 0, [6, 40], [18, 10], calm)));
check('T11 16:00 short tour GO in March, ends 17:30', [res(t11, 'bray').slots[2].level, res(t11, 'bray').slots[2].window.endLocal], ['GO', '17:30']);
check('T11 clock change dates', [E.isWinterTime('2026-03-28'), E.isWinterTime('2026-03-29'), E.isWinterTime('2026-10-24'), E.isWinterTime('2026-10-25')], [true, false, false, true]);

// ---------- T12. Phoenix Park Twilight (winter only, 16:00, low light by design, 1.5 h) ----------
// 7 Dec, calm: tour hours 16 and 17 are both after sunset (16:07) -> dark factor 0.94 on each -> score 94 -> GO.
// The daylight rule does not apply to a twilight tour, so it is GO even though the day-tour limit is 15:37. Window 16:00 to 17:30.
// Riders = min(7 bookings, 12 bikes) = 7, waitlist 0. The City guide still runs Phoenix Park at 12:00 and City-by-Night at 18:00.
var t12 = go('2026-12-07', allUnits(dec()));
near('T12 twilight score 94', res(t12, 'phoenix_twilight').best.score, 94);
check('T12 twilight GO, 16:00 to 17:30, mode twilight', [res(t12, 'phoenix_twilight').best.level, res(t12, 'phoenix_twilight').best.window.startLocal, res(t12, 'phoenix_twilight').best.window.endLocal, res(t12, 'phoenix_twilight').best.mode], ['GO', '16:00', '17:30', 'twilight']);
check('T12 twilight runs with 7 riders and no waitlist', [t12.guides['city:twilight'], res(t12, 'phoenix_twilight').status.riders, res(t12, 'phoenix_twilight').status.waitlist], ['phoenix_twilight', 7, 0]);
check('T12 city guide also runs Phoenix Park and the night tour', [t12.guides['city:afternoon'], t12.guides['city:night']], ['phoenix_park', 'city_by_night']);
// 10 March (winter time, sunset 18:10): hours 16 and 17 are light -> score 100.
var t12b = go('2026-03-10', allUnits(day(2026, 3, 10, 0, [6, 40], [18, 10], calm)));
near('T12b twilight score 100 in March daylight', res(t12b, 'phoenix_twilight').best.score, 100);
// Twilight is still subject to the safety overrides: gusts 75 km/h at 17:00 (city limit 70) -> NO-GO.
var f12 = allUnits(dec());
f12.phoenix_twilight = dec(function (h) { return { temp: 12, rain: 0, wind: 12, gust: h === 17 ? 75 : 25 }; });
check('T12c twilight NO-GO on gusts', res(go('2026-12-07', f12), 'phoenix_twilight').best.level, 'NO-GO');

// ---------- T13. Visibility override (low-light tours only) ----------
// Dec 7 calm. Twilight 16:00-17:30 uses hours 16 and 17. Visibility 800 m at 16:00 (< 1000) -> NO-GO.
// Exactly 1000 m is not "under 1 km" -> still GO (94). City-by-Night 18:00-20:00 with 900 m at 18:00 -> NO-GO at 18:00 slot;
// the 20:00 slot (clear) is still GO, so the night tour runs at 20:00. A coastal day tour at noon with 300 m is NOT affected.
// A missing visibility value never triggers the rule.
function decVis(fn) { var d = day(2026, 12, 7, 0, [8, 25], [16, 7], function (h) { return { temp: 12, rain: 0, wind: 12, gust: 25 }; }); d.hours.forEach(function (x) { x.vis = fn(x.localHour); }); return d; }
var f13 = allUnits(dec());
f13.phoenix_twilight = decVis(function (h) { return h === 16 ? 800 : 20000; });
f13.city_by_night = decVis(function (h) { return h === 18 ? 900 : 20000; });
f13.howth = decVis(function (h) { return h === 12 ? 300 : 20000; });
var t13 = go('2026-12-07', f13);
check('T13 twilight NO-GO at 800 m', res(t13, 'phoenix_twilight').best.level, 'NO-GO');
check('T13 reason names visibility', /Visibility 800 m/.test(res(t13, 'phoenix_twilight').best.reasons.join(' ')), true);
check('T13 night: 18:00 slot NO-GO, 20:00 slot GO, runs at 20:00', [res(t13, 'city_by_night').slots[0].level, res(t13, 'city_by_night').slots[1].level, res(t13, 'city_by_night').best.window.startLocal], ['NO-GO', 'GO', '20:00']);
check('T13 coastal day tour unaffected by low visibility', res(t13, 'howth').best.level, 'GO');
var f13b = allUnits(dec());
f13b.phoenix_twilight = decVis(function () { return 1000; });
check('T13b exactly 1000 m is not under the limit', res(go('2026-12-07', f13b), 'phoenix_twilight').best.level, 'GO');
check('T13c missing visibility does not trigger', res(go('2026-12-07', allUnits(dec())), 'phoenix_twilight').best.level, 'GO');
var rows13 = copyRows(function (r) { if (r.unit === 'phoenix_twilight') r.rehearse_weather = 'vis=400'; });
check('T13d rehearsal vis=400 makes twilight NO-GO', res(go('2026-12-07', allUnits(dec()), [], rows13), 'phoenix_twilight').best.level, 'NO-GO');

// ---------- T6. Rehearsal columns ----------
// Baseline: all good (T1). Row phoenix_park gets rehearse_weather rain=3 (heavy, > 2 mm/h) -> NO-GO. Row howth gets rehearse_resource guide=0 ->
// north guide off -> howth, portmarnock, dollymount not run.
var rows6 = copyRows(function (r) {
  if (r.unit === 'phoenix_park') r.rehearse_weather = 'rain=3';
  if (r.unit === 'howth') r.rehearse_resource = 'guide=0';
});
var before = go('2026-06-22', allUnits(june()), [], rows6, false);
var after = go('2026-06-22', allUnits(june()), [], rows6, true);
check('T6 before: phoenix_park GO', res(before, 'phoenix_park').best.level, 'GO');
check('T6 before: north guide runs howth', before.guides['north:afternoon'], 'howth');
check('T6 after: phoenix_park NO-GO', res(after, 'phoenix_park').best.level, 'NO-GO');
check('T6 after: north guide off, nothing runs', [after.guides['north:afternoon'], res(after, 'howth').status.code], [null, 'NOT-RUN']);
check('T6 after flags rehearsal use', after.usedRehearsal, true);
check('T6 before does not', before.usedRehearsal, false);

// ---------- T7. Notes can only make advice more cautious ----------
var rows7 = copyRows(function (r) { if (r.unit === 'bray') r.notes = 'DART closed between Bray and Greystones'; if (r.unit === 'killiney') r.notes = 'private school group in the morning'; });
var t7 = go('2026-06-22', allUnits(june()), [], rows7);
check('T7 bray note -> NO-GO', res(t7, 'bray').best.level, 'NO-GO');
check('T7 harmless note leaves killiney GO', res(t7, 'killiney').best.level, 'GO');

// ---------- T8. Bookings below min group, bikes ----------
var rows8 = copyRows(function (r) { if (r.unit === 'dollymount') r.bookings = '3'; if (r.unit === 'portmarnock') r.bookings = '3'; if (r.unit === 'howth') r.bookings = '3'; });
var t8 = go('2026-06-22', allUnits(june()), [], rows8);
check('T8 below min_group: no north tour, weather still GO', [t8.guides['north:afternoon'], res(t8, 'howth').best.level], [null, 'GO']);
var rows8b = copyRows(function (r) { if (r.unit === 'bray') r.rehearse_resource = 'bikes=8'; if (r.unit === 'bray') r.bookings = '9'; });
var t8b = go('2026-06-22', allUnits(june()), [], rows8b);
check('T8b bikes=8 limits capacity and waitlists the rest (tie: sbw has 10 bookings so sbw still wins)', t8b.guides['south:afternoon'], 'south_bull_wall');

// ---------- T9. GO-SHORT picks the best 2-hour window of a 3-hour tour ----------
// Howth 3-hour tour at 14:00 (hours 14,15,16). Rain 0.3 mm/h (drizzle x0.91) at 14 and 15, dry at 16 (x1.0), temp 12, wind 12.
// Full score = (91 + 91 + 100)/3 = 94.0 -> GO. Now make 14 and 15 'light' rain 1 mm (x0.79): full = (79+79+100)/3 = 86.0 -> still GO.
// Rain 1 mm at 14 and 15 and wind 20 for all (x0.96): hours 75.84, 75.84, 96 -> full 82.56 -> GO-SHORT; best 2h window = 15:00-17:00? hours 15,16 -> (75.84+96)/2 = 85.92.
var f9 = allUnits(june());
f9.howth = june(function (h) { return { temp: 12, rain: (h === 14 || h === 15) ? 1 : 0, wind: 20, gust: 30 }; });
var t9 = go('2026-06-22', f9);
var h9 = res(t9, 'howth').slots.filter(function (s) { return s.slot === 14; })[0];
near('T9 full 3-hour score 82.56', h9.full.score, 82.56);
check('T9 slot 14 is GO-SHORT', h9.level, 'GO-SHORT');
near('T9 best 2-hour window score 85.92', h9.window.score, 85.92);
check('T9 window starts at 15:00', h9.window.startLocal, '15:00');

// ---------- T16. Scheduled tour is only GO-SHORT -> the guide reroutes ----------
// June. south_bull_wall light rain 1 mm/h (x0.79), wind 12, temp 12 -> 79 at every slot: GO-SHORT, so it does not keep its place.
// Candidates: bray 100 GO (9 bookings), killiney 100 GO (6), sbw 79 GO-SHORT. Within 5 of the top: bray and killiney; more bookings -> bray.
var f16 = allUnits(june());
f16.south_bull_wall = june(function () { return { temp: 12, rain: 1, wind: 12, gust: 25 }; });
var t16 = go('2026-06-22', f16);
near('T16 sbw 79', res(t16, 'south_bull_wall').best.score, 79);
check('T16 sbw is GO-SHORT, bray takes the south tour', [res(t16, 'south_bull_wall').best.level, t16.guides['south:afternoon']], ['GO-SHORT', 'bray']);

// ---------- T17. A GO tour keeps its scheduled slot even if a later slot scores higher ----------
// 7 Dec (winter). howth wind 20 (x0.96) at 12:00 and 13:00, calm after. Noon long tour = hours 12, 13, 14: (96 + 96 + 100) / 3 = 97.33 GO.
// 14:00 short tour = hours 14, 15 = 100 GO. Both GO; the scheduled noon tour stays (before the rule the engine moved it to 14:00).
var f17 = allUnits(dec());
f17.howth = dec(function (h) { return { temp: 12, rain: 0, wind: (h === 12 || h === 13) ? 20 : 5, gust: 30 }; });
var t17 = go('2026-12-07', f17), h17 = res(t17, 'howth');
check('T17 howth keeps the 12:00 tour', [h17.best.slot, h17.best.window.startLocal, h17.status.code], [12, '12:00', 'RUN']);
near('T17 noon score 97.33', h17.best.score, 97.33);
near('T17 the 14:00 slot would have scored 100', h17.slots[1].score, 100);
check('T17 reason says the scheduled tour is GO', /scheduled tour is GO/.test(h17.status.why), true);

// ---------- T14. hour grid ----------
// Dec 7, howth: rain 3 mm/h at 13:00 and gusts 65 at 15:00 (coastal limit 60), temp 12, wind 12 otherwise.
// Hour 13: flagged rain; hour 15: flagged gusts; hour 12: no flags, score 100. Grid covers 10..21 -> 12 rows.
var u14 = E.toUnit(SHEET.filter(function (r) { return r.unit === 'howth'; })[0]);
var fc14 = dec(function (h) { return { temp: 12, rain: h === 13 ? 3 : 0, wind: 12, gust: h === 15 ? 65 : 25 }; });
var g14 = E.hourGrid(u14, fc14, F, P, null, 10, 21);
check('T14 grid has 12 hours', g14.length, 12);
check('T14 hour 12 clean, 100', [g14[2].h, g14[2].flags.length, Math.round(g14[2].score)], [12, 0, 100]);
check('T14 hour 13 flags rain', g14[3].flags, ['rain 3 mm/h']);
check('T14 hour 15 flags gusts', g14[5].flags, ['gusts 65 km/h']);

// ---------- T15. Weather condition -> score and action (the plain-numbers table) ----------
// Hand work (mild 12 C, daylight unless stated): dry wind 12 = 1 x 1 = 100 GO. Drizzle 0.3, wind 30 = 0.91 x 0.91 = 82.81 GO-SHORT.
// Light rain 1, wind 12 = 0.79 GO-SHORT. Light rain 1, wind 40 = 0.79 x 0.78 = 61.62 NO-GO by score. Dry wind 40 = 0.78 GO-SHORT.
// Drizzle 0.3, wind 20 = 0.91 x 0.96 = 87.36 GO. Dry wind 30, 4 C, after dark = 0.91 x 0.93 x 0.94 = 79.55 GO-SHORT.
// Wind 50 (>= 45) and rain 3 (> 2) are overrides: NO-GO. Gust 65 is an override for coastal (limit 60) but not for city (limit 70).
function ca(c) { return E.cellAction(c, F, P); }
near('T15 dry calm 100', ca({ rain: 0, wind: 12 }).score, 100);
check('T15 dry calm GO', ca({ rain: 0, wind: 12 }).level, 'GO');
near('T15 drizzle + wind 30 = 82.81', ca({ rain: 0.3, wind: 30 }).score, 82.81);
check('T15 drizzle + wind 30 GO-SHORT', ca({ rain: 0.3, wind: 30 }).level, 'GO-SHORT');
near('T15 light rain calm = 79', ca({ rain: 1, wind: 12 }).score, 79);
check('T15 light rain calm GO-SHORT', ca({ rain: 1, wind: 12 }).level, 'GO-SHORT');
near('T15 light rain + wind 40 = 61.62', ca({ rain: 1, wind: 40 }).score, 61.62);
check('T15 light rain + wind 40 NO-GO by score, no override', [ca({ rain: 1, wind: 40 }).level, ca({ rain: 1, wind: 40 }).override], ['NO-GO', []]);
check('T15 dry wind 40 = 78 GO-SHORT', [Math.round(ca({ rain: 0, wind: 40 }).score), ca({ rain: 0, wind: 40 }).level], [78, 'GO-SHORT']);
near('T15 drizzle + wind 20 = 87.36', ca({ rain: 0.3, wind: 20 }).score, 87.36);
check('T15 drizzle + wind 20 GO', ca({ rain: 0.3, wind: 20 }).level, 'GO');
near('T15 cold + dark + wind 30 = 79.55', ca({ rain: 0, wind: 30, temp: 4, dark: true }).score, 79.55);
check('T15 cold + dark + wind 30 GO-SHORT', ca({ rain: 0, wind: 30, temp: 4, dark: true }).level, 'GO-SHORT');
check('T15 wind 50 is an override', [ca({ rain: 0, wind: 50 }).level, ca({ rain: 0, wind: 50 }).override], ['NO-GO', ['wind']]);
check('T15 rain 3 is an override', [ca({ rain: 3, wind: 5 }).level, ca({ rain: 3, wind: 5 }).override], ['NO-GO', ['rain']]);
check('T15 gust 65: coastal NO-GO, city GO', [ca({ rain: 0, wind: 12, gust: 65, type: 'coastal' }).level, ca({ rain: 0, wind: 12, gust: 65, type: 'city' }).level], ['NO-GO', 'GO']);

print('\n' + pass + ' passed, ' + fail + ' failed');
