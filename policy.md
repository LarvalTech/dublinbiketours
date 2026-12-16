# Decision Policy: Dublin Bike Tours (v2, one page)

Fictional operator and fictional Sheet values. A person makes the final decision.

**1. Who decides, and when**
1.1 The Tour Coordinator decides by **10:00** each day: GO, GO-SHORT or NO-GO for every tour. **Summer time (IST):** long tours at 14:00 and 16:00. **Winter time (GMT):** a long tour at 12:00, 1.5-hour short tours at 14:00, and **Phoenix Park Twilight** (1.5 hours, low light) at 16:00. City-by-Night (18:00, 20:00) runs all year.
1.2 The forecast is weakest for the evening: the coordinator **re-checks at 16:00** and confirms or cancels the night tours.

**2. The numbers that count**
2.1 Score per tour hour = 100 × rain × wind × temperature × dark factors, capped at 100 (from Dublinbikes demand joined to past weather). Rain: drizzle 0.91, light 0.79, heavy 0.74. Mean wind: 15-25 km/h 0.96, 25-35 0.91, over 35 0.78. Temperature: under 5 C 0.93, 5-10 C 0.95, over 15 C 1.05. After dark 0.94.
2.2 A tour's score is the average of its hours. **GO: 85 or more. GO-SHORT: 70 to 84** (best 2-hour window). **NO-GO: below 70.**
2.3 Day tours must finish 30 minutes before sunset. Twilight and City-by-Night run in low light by design: the after-dark factor applies; bike lights and hi-vis are required.
2.4 In plain numbers (mild, daylight). **GO:** dry with wind under 35 km/h; drizzle with wind under 25. **GO-SHORT:** dry with wind 35-44; drizzle with wind 25-44; light rain (0.5-2 mm/h) with wind under 35. **Cancel:** rain over 2 mm/h; wind 45 or more; light rain with wind 35 or more. Cold or dark can lower a level. **Reroute:** if a scheduled tour is shortened or cancelled, the region's guide runs the best-scoring other destination (5.2).

**3. How the live sources change the advice**
3.1 At every question the tool reads the Open-Meteo hourly forecast and the Met Eireann warnings feed.
3.2 **Safety overrides come first and cancel:** (a) rain over 2 mm/h; (b) gusts of 60 km/h or more (coastal) or 70 (city); (c) mean wind 45 or more; (c2) visibility under 1,000 m on Twilight or City-by-Night; (d) a yellow wind, rain or thunderstorm warning for the tour's county (Dublin EI07, Wicklow EI31), or any orange or red warning.
3.3 If a source cannot be read, the tool says so and the coordinator checks by hand.

**4. Rehearsal columns and notes**
4.1 `rehearse_weather` replaces the live weather for its row (`rain=1.5;wind=30`); `rehearse_resource` replaces its guides or bikes (`guide=0`, `bikes=8`). Results are labelled REHEARSAL.
4.2 `notes` are read for every row and can only make the advice more cautious.

**5. Limited resource (fictional values)**
5.1 **3 guides** (South, North, City) and **3 hubs of 12 bikes = 36 bikes**; minimum group **4**; up to **5 tours a day with Twilight** (winter: South 1, North 1, City 3) and 4 without it (summer: City 2). These are the tours currently in the Sheet, not a seasonal limit. A regional guide runs one afternoon tour.
5.2 A region's **scheduled tour** (its most-booked tour, at 12:00 in winter, 14:00 in summer; Twilight 16:00; City-by-Night 18:00) **runs as planned when it is GO.** Otherwise the guide runs the highest-scoring GO or GO-SHORT destination; scores within **5 points**: most bookings (up to 12) wins, then the shorter journey.
5.3 A tour needs at least the minimum group. Bookings above the hub's bikes are waitlisted.
5.4 If a regional guide has no tour and City-by-Night bookings exceed 12, that guide and bikes are reassigned (up to 24 bikes).
5.5 When fewer tours can run than are booked, 5.2 and 5.3 decide; customers of tours that do not run go to the Operations Manager (next tour or refund).

**6. Not covered, and who owns it**
Prices, refunds, rebooking, customer messages and bookings forecasts (Operations Manager); sea state, tides and train timetables (Safety Lead, by hand); anything outside Dublin and Wicklow.

*Limits: the factors come from public-bike demand in the city, a proxy for tour demand; the after-dark factor comes from lit streets (Phoenix Park is darker). The 45, 60 and 70 km/h, 2 mm/h and 1,000 m limits are operator precautions, not from the data or Met Eireann.*
