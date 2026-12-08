# Decision Policy: Dublin Bike Tours (v1 draft)

Operator: a typical, fictional Dublin tour operator. Sheet values are fictional. A person makes the final decision.

**1. Who decides, and by when**
1.1 The Tour Coordinator decides by **10:00** each day: GO, GO-SHORT or NO-GO for the day tours, and a provisional decision for the optional City-by-Night tours at **18:00** and **20:00**. **Summer time (clocks on IST):** long tours at **14:00** and **16:00**. **Winter time (GMT):** one long tour at **12:00**, **short tours of 1.5 hours** at **14:00**, and the **Phoenix Park Twilight** tour (1.5 hours, the name flags the low light) at **16:00**.
1.2 The forecast is least reliable for the evening. The coordinator **re-checks at 16:00** and confirms or cancels the 18:00 and 20:00 tours then. Everything below is applied again at the re-check.

**2. The numbers that count**
2.1 Weather score (per tour hour) = 100 × the product of these factors, from the Dublinbikes x weather model (5-minute era, 12,132 network-hours, season and hour held constant), capped at 100:
rain: drizzle 0.91, light 0.79, heavy 0.74 · mean wind: 15-25 km/h 0.96, 25-35 0.91, over 35 0.78 · temperature: under 5 C 0.93, 5-10 C 0.95, over 15 C 1.05 · after dark 0.94.
2.2 A tour's score is the **average of its tour hours**. Levels: **GO at 85 or more**; **GO-SHORT from 70 to 84** (a long tour defaults to its best 2-hour window); **NO-GO below 70**.
2.3 Daylight: day tours (Phoenix Park and coastal) must finish **30 minutes before sunset**, or be shortened or cancelled. This rules out day tours at 16:00 from about November to early March; Phoenix Park Twilight replaces them. Twilight and City-by-Night are run in low light by design: the daylight rule does not apply, but the after-dark factor does, and bike lights and hi-vis are required. City-by-Night may run after dark; the after-dark factor applies.

**3. How the live sources change the advice**
3.1 At each question the tool reads the Open-Meteo hourly forecast (rain, mean wind, gusts, visibility, temperature, sunset) for each destination, and the Met Eireann warnings feed.
3.2 **Safety overrides come before the score, the tie-break and any rehearsal value** and show their reason:
(a) rain over 2 mm/h in any tour hour: NO-GO; (b) gusts of **60 km/h or more**: NO-GO for coastal tours, **70 km/h or more** for city tours; (c) mean wind of **45 km/h or more**: NO-GO for all; (c2) visibility **under 1,000 m** (fog) in any hour of a Twilight or City-by-Night tour: NO-GO; (d) a yellow wind, rain or thunderstorm warning covering the tour's county (Dublin EI07, Wicklow EI31 for Bray) during the tour: NO-GO for tours in that county; an orange or red warning of any type: NO-GO for all tours.
3.3 If a live source cannot be read, the tool says so and does not guess; the coordinator checks by hand.

**4. Rehearsal columns and notes**
4.1 `rehearse_weather`, if filled, replaces the live weather for that row (for example `rain=1.5;wind=30;gust=55`). `rehearse_resource`, if filled, replaces that row's guide or bike count (for example `guide=0` or `bikes=8`). Results are labelled REHEARSAL.
4.2 `notes` are read for every row. A note can only make the advice **more cautious** (closure, rail disruption, private hire, injury), never less.

**5. Limited resource and sharing**
5.1 Three guides, one per region, each with a hub of **12 bikes**: South (Bray, Killiney, South Bull Wall), North (Howth, Portmarnock, Dollymount Strand), City (Phoenix Park, City-by-Night). A guide runs **at most one** afternoon day tour. In winter time the City guide also runs **Phoenix Park Twilight at 16:00**, then City-by-Night.
5.2 Each regional guide runs the highest-scoring destination in their region that is GO or GO-SHORT. If two scores are within **5 points**, the one with **more bookings** (counted up to 12) wins; if still equal, the **shorter travel time**.
5.3 A tour runs only with at least `min_group` bookings. Bookings above 12 are waitlisted.
5.4 City-by-Night: one tour per night per guide. If a regional guide is NO-GO and City-by-Night bookings exceed 12, that guide and their 12 bikes are reassigned, up to 24 bikes.

**6. Not covered, and where it goes**
Prices, refunds and customer messages (Operations Manager); sea state, tides and train timetables (Safety Lead, checked by hand); bookings forecasts (Operations Manager: the bike data shows how cyclists respond to weather, not how many customers book); anything outside Dublin and Wicklow.

*Evidence limit: the after-dark factor comes from riders on lit city streets; Phoenix Park is darker than that, so Twilight is less well evidenced. Weather factors come from public-bike demand in the city and are a proxy for tour demand. The 45, 60 and 70 km/h limits, the 2 mm/h rain limit and the 1,000 m visibility limit (the meteorological definition of fog) are operator precautions, not from the data or from Met Eireann.*
