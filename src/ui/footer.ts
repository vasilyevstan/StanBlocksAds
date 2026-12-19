// scripts/build.mjs stamps the build time into the page bundles; unbundled code (unit tests) has none.
declare const __BUILD_TIME__: string | undefined;

export interface ReleaseLine { version: string; when?: string; iso?: string; year?: string }

/** "Version 1.5.2" plus when this copy was built, in the reader's time zone; the version alone without a valid time. */
export function releaseLine(version: string, builtAt: string | undefined, locale?: string, timeZone?: string): ReleaseLine {
  const date = builtAt ? new Date(builtAt) : undefined;
  if (!date || Number.isNaN(date.getTime())) return { version: `Version ${version}` };
  const when = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone }).format(date);
  return { version: `Version ${version}`, when, iso: date.toISOString(), year: String(date.getUTCFullYear()) };
}

/** Fills the copyright line: © year of the build, the installed version and the build time. */
export function showRelease(): void {
  const line = releaseLine(chrome.runtime.getManifest().version, typeof __BUILD_TIME__ === "string" ? __BUILD_TIME__ : undefined);
  for (const slot of document.querySelectorAll<HTMLElement>("[data-release]")) {
    const parts: (string | Node)[] = [` · ${line.version}`];
    if (line.when && line.iso) {
      const time = document.createElement("time");
      time.dateTime = line.iso;
      time.textContent = line.when;
      // A no-break space keeps "built" with its date when the line wraps.
      parts.push(" · built\u00a0", time);
    }
    slot.replaceChildren(...parts);
  }
  if (line.year) for (const year of document.querySelectorAll("[data-build-year]")) year.textContent = line.year;
}
