import test from "node:test";
import assert from "node:assert/strict";
import { justwatchSearchUrl } from "../src/recs/links.ts";

test("justwatchSearchUrl builds an encoded JustWatch search link with optional year", () => {
  assert.equal(
    justwatchSearchUrl("Inception", 2010),
    "https://www.justwatch.com/us/search?q=Inception%20(2010)",
  );
  assert.equal(
    justwatchSearchUrl("  Amélie  ", 2001),
    "https://www.justwatch.com/us/search?q=Am%C3%A9lie%20(2001)",
  );
  assert.equal(
    justwatchSearchUrl("Spider-Man: No Way Home", 2021),
    "https://www.justwatch.com/us/search?q=Spider-Man%3A%20No%20Way%20Home%20(2021)",
  );
  assert.equal(
    justwatchSearchUrl("Some Show"),
    "https://www.justwatch.com/us/search?q=Some%20Show",
  );
  assert.equal(
    justwatchSearchUrl("Anime & More?", 2024),
    "https://www.justwatch.com/us/search?q=Anime%20%26%20More%3F%20(2024)",
  );

  const parsed = new URL(justwatchSearchUrl("Heat", 1995));
  assert.equal(parsed.origin, "https://www.justwatch.com");
  assert.equal(parsed.pathname, "/us/search");
  assert.equal(parsed.searchParams.get("q"), "Heat (1995)");
});
