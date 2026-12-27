/**
 * JustWatch search URL for a title. Includes the year when known so remakes
 * and same-name titles land on the right search results.
 */
export function justwatchSearchUrl(title: string, year?: number): string {
  const name = title.trim();
  const query =
    year !== undefined && Number.isFinite(year)
      ? `${name} (${Math.trunc(year)})`
      : name;
  return `https://www.justwatch.com/us/search?q=${encodeURIComponent(query)}`;
}
