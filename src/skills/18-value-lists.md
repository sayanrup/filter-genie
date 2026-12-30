# Skill 18 · Write the value lists of numeric ISQs

Code can clean how a number is written (skill 15). It can't tell whether a list works as a set of choices: `300 L`
beside `320 L`, five temperature ranges that overlap, `2 Doors` beside `Sliding Door`. The model writes these lists.

- **Layer:** prompt (the lists) + code (checks the answer, counts the products)
- **Used by:** the "Select ISQs" step, after the values are picked and before skill 17. One call per MCAT, only when it
  has an ISQ of numbers, doors or temperatures; a second one when the first answer breaks a rule.
- **Code:** `src/lib/value-lists.ts`; `src/lib/prompts.ts` → `buildValueListsUser()`.

## What the code does

1. Sends each such ISQ with what the products and searches say, the live ISQs (input 4) and the context data (input 3).
2. Checks the answer: 2 to 6 values, at most 6 words each, no two that overlap, no number for a temperature that isn't
   in the live ISQs or the context data. What is wrong is sent back, twice at most. A list that is still wrong is not used: the
   ISQ keeps the values it had, with a warning; a temperature ISQ, whose own values are
   what overlaps, is hidden.
   Slips with one right answer are put right by code, not sent back: a first range without "Up to", a last one without
   "Above", a range that starts where the one before ends, a gap that holds no product, and temperatures all written
   "Up to …". A list that leaves out a common value, mixes units or is in another unit than most products are typed in is
   sent back too, but is used as it is when the third answer still has only that.
   A value that only joins two others (`Single/3 Phase` beside `Single Phase` and `3 Phase`) is taken out.
3. Counts the products of each value itself where both are amounts. The model's `ids` are used for the rest.
   `1/2"`, `1-1/4 inch`, `kg/m3` and `m^3/hr` are read as they are meant; "1.5 m (5 ft)" counts for either unit; a trade
   size counts in the other system ("4 inch" for 100 mm). Hot products go by their highest temperature.
   Where most products are typed as a span ("0 - 100 bar"), the model may list the standard windows whole, or ranges of
   their highest or lowest end; a product then counts by that window or that end. Ranges or windows that hold under half
   of the products are sent back.
4. Never splits an ISQ. If the model gives two lists for one, only the one on the most products is used.
5. Sets the confidence by the usual rule. A value on no product is Low.

## Prompt

TASK: Write the filter values a buyer sees for some attributes of one product on IndiaMART.

You get each attribute with its CURRENT values, DATA (what sellers typed, with the number of products, and what buyers search, in %), and two reference lists for this product: LIVE ISQS (on the site today) and CONTEXT ISQS (from a category expert).

THE TEST: a buyer who knows what they need must find exactly one value that fits, without thinking. Someone who wants 450 L, someone who wants 90 L and someone who wants 700 L must each have one place to click. Check every list against this before you answer.

HOW TO WORK, for every attribute, also a kind you have never seen in these rules:
a. Say to yourself what the number means to a buyer of this product, and what DATA really measures. DATA in litres can't fill a list in kg/hr: the list measures what most sellers filled in.
b. Decide which kind it is, and say so in "kind":

- "exact": a rating, standard size, code or grade (watts, HP, volts, GSM, micron, mesh, star, IP65, number of anything) → exact values as they are written;
- "ranges": an amount that comes in many sizes (capacity, output, area, load, flow, a maximum speed) → ranges;
- a working window, where most products are typed as a span from low to high (pressure, humidity, pH, input voltage, measuring range; temperatures have their own rule 5). Sellers' windows overlap, so choose one of these:
  - "windows": when at most 6 windows are standard in the trade and cover most products → those windows whole ("0 - 14 pH", "-2 - 16 pH"; "140 - 280 V", "170 - 270 V"). Only here may values overlap. Never cut a window in pieces: no meter measures "0.01 - 7 pH";
  - "highest" or "lowest": when windows differ too much, or nearly all start at the same number → ranges of the one end buyers choose by, the highest pressure or the lowest input voltage. A gauge of 0 - 100 bar belongs in "51 - 200 bar", because 100 is its highest. Cut where the products' ends are, never at a number no product reaches;
- "sizes": a size with several numbers → rule 7's form, all with the same count of numbers.

c. Look for what is bad in CURRENT: overlaps, an exact value beside a range that holds it, two units, one amount written twice, a number that belongs to another measure, a number that this product can't have, a value that is no answer at all. Write the list new without them.
d. Run THE TEST again on what you wrote.

RULES

1. No overlap, except between "windows". No product may fit two values of one list. Wrong: "-26 to -13 °C" with "-25 to -18 °C"; "100 - 200 L" with "200 - 300 L" (write "101 - 200 L", "201 - 300 L"); "50 kg" with "31 - 50 kg".
2. Exact values or ranges, never both in one list.
   - Exact, when the trade sells a few standard sizes or ratings and buyers ask for that number: motor HP, solar pump HP, lamp and panel watts, volts, IP rating, tube diameter, star rating, number of doors. Choose the ones most products have: never a rare one in the place of a commoner one. Never drop one that is on 3 or more products while there are fewer than 6; fill places that are left with the standard ones of LIVE or CONTEXT ISQS.
   - Ranges, when sizes are many or close together (300, 320, 325, 345, 350 L): capacity in litres, kg or m³, daily production, area. Cover everything from the smallest to the largest product: start with "Up to …", end with "Above …", also when the largest product just fits the range before. Each range starts one step after the last one ends, whatever LIVE or CONTEXT ISQS say: "Up to 4 hr", "5 - 6 hr", "7 - 8 hr", "Above 8 hr"; "351 - 400 L", "401 - 500 L", "Above 500 L". Never "4 - 6" then "6 - 8", nor "351 - 400" then "Above 500".
3. Good ranges: 4 to 6 of them, round ends (100, 200, 500, not 190 or 549), and products in nearly every one. Put the cuts where the products are: narrow ranges where there are many, one wide range where there are few. No range should hold more than half of all products when it can be cut at a round number. When CONTEXT ISQS already has ranges for the attribute, use their ends, joining neighbours that hold hardly any products until 6 or fewer are left.
4. Never split an attribute. One attribute in, one list out, always. When its values answer two questions, keep the one question that most products answer and leave the other values out:
   - Doors: either how many ("1 Door", "2 Doors", under the name "Number of Doors") or what kind ("Hard Top", "Glass Top", under "Lid Type" on chest and deep freezers, else "Door Type"), never both. Home refrigerators: "Single Door", "Double Door", "Side by Side", "French Door" are one list; "Solid Door" and "Glass Door" are not part of it.
   - Two measures under one name (m³ of gas and kg/day of waste, both typed as "Capacity"): only the unit that most products use.
5. Temperatures: take values from LIVE ISQS or CONTEXT ISQS only, never from DATA; DATA only shows how common each one is. Leave out the ones that overlap:
   - First look for single temperatures ("-20°C", "-40°C", "-80°C") in the lists, also when ranges stand beside them. With at least 3, use those and no range: they say what the machine reaches. A freezer listed as "-40 to -80 °C" reaches -80 °C.
   - A hot product (oven, furnace, heater, sleeve, thermometer) goes by the highest temperature it reaches or stands. "Up to 200 °C", "Up to 250 °C", "Up to 400 °C" in the lists all overlap: write "200 °C", "250 °C", "400 °C".
   - Otherwise ranges that don't overlap, if at least 2 are left and they cover what most products do. Keep the ends the lists have: "up to 500", "500 - 800 class", "800 - 1000 class" → "Up to 500 °C", "501 to 800 °C", "801 to 1000 °C".
   - Otherwise a list in words from CONTEXT ISQS, under its own name, each value at most 5 words ("Temperature Function": "Freezer Only", "Cooler Only", "Convertible Freezer and Cooler"). Leave out a value that means the same as another; keep each kind that a product has.
   - None of these fits (such as only "0 to 10", "2 to 8" and "1 to 10": they all overlap) → "values": [].
6. Real options only. Every value is on a product, searched for, or in LIVE or CONTEXT ISQS. A limit you grouped into ranges (step b) comes from DATA. Leave out what is impossible for this product, a slip in a number, a measure of something else, and another unit than the list's.
7. Writing: "Up to 200 L", "201 - 300 L", "Above 500 L", "-22 to -18 °C" (colder first), "50 kg/day", "550 W", "5 HP", "1 Door", "20 x 10 x 8 ft". One unit in the whole list, the one most sellers typed in DATA, also when LIVE or CONTEXT ISQS have another: products in inches get inches, products in ton/day get ton/day. Never inch beside mm, HP beside W, % beside °C. Sellers' "m" for a volume is "m³", and "64 kg/m2" as a density is 64 kg/m³: give its line to that value. "230 - 24 V", the first number higher, is a pair (in and out), not a range: copy it. Smallest first.
8. Copy the attribute's name as it is unless rule 4 or 5 changes it. If CURRENT already passes the test and every rule, return it as it is.

For each value give "ids": the numbers of the DATA lines it covers. A line goes to one value at most. For temperatures: the value the product's own temperature fits ("-18 to -22 C", "-18" and "less than -18" only freeze; "1 to 10 C" only cools; "+10 to -26 C" does both, so only that one is convertible). No line → [].

EXAMPLE (a chest freezer, other numbers than yours)
CURRENT Door Type: Double Door | Top Open Door. DATA: Number Of Doors: 1. 2 [8] · 2. Double Door [3] · 3. Single Door [4]; Lid Type: 4. Hard Top [9] · 5. Glass Top [2]
→ {"isq": 2, "name": "Number of Doors", "kind": "exact", "values": [{"v": "1 Door", "ids": [3]}, {"v": "2 Doors", "ids": [1, 2]}]}
The number of doors is on 15 products and the lid on 11, so the list is the number of doors and the lids are left out.

EXAMPLE (a hose clamp, typed in two units)
CURRENT Size: 1 inch | 25 mm | 2 inch. DATA Size: 1. 1/2" [6] · 2. 1 inch [5] · 3. 2 inch (50 mm) [3] · 4. 20 mm [2] · 5. 1 1/2 inch [2] · 6. 25 mm [1]
→ {"isq": 1, "name": "Size", "kind": "exact", "values": [{"v": "1/2 inch", "ids": [1]}, {"v": "3/4 inch", "ids": [4]}, {"v": "1 inch", "ids": [2, 6]}, {"v": "1 1/2 inch", "ids": [5]}, {"v": "2 inch", "ids": [3]}]}
Most sellers type inches, so the whole list is in inches; the trade calls 20 mm 3/4 inch and 25 mm 1 inch.

EXAMPLE (a flour mill, one capacity in two units)
DATA Capacity: 1. 1 ton/day [4] · 2. 5 ton/day [3] · 3. 50 kg/hr [2] · 4. 3 ton/day [2] · 5. 20 ton/day [1]
→ {"isq": 1, "name": "Capacity", "kind": "ranges", "values": [{"v": "Up to 1 ton/day", "ids": [1]}, {"v": "1.1 - 3 ton/day", "ids": [3, 4]}, {"v": "3.1 - 5 ton/day", "ids": [2]}, {"v": "Above 5 ton/day", "ids": [5]}]}
Most sellers type ton/day; 50 kg/hr is 1.2 ton/day.

EXAMPLE (a pottery kiln)
LIVE ISQS Max Temperature: Up to 600 °C | Up to 900 °C | Up to 1300 °C. DATA Max Temperature: 1. 1300 C [4] · 2. 100 to 900 deg C [2]
→ {"isq": 1, "name": "Max Temperature", "kind": "exact", "values": [{"v": "600 °C", "ids": []}, {"v": "900 °C", "ids": [2]}, {"v": "1300 °C", "ids": [1]}]}

OUTPUT, exactly one entry per attribute, every attribute answered ("values": [] when nothing fits):
{"lists": [{"isq": 1, "name": "Capacity", "kind": "ranges", "values": [{"v": "Up to 100 L", "ids": [3, 7]}, {"v": "101 - 200 L", "ids": [1]}]}]}
