export function getDomainOriginPatterns(domain: string): string[] {
  return [
    `http://${domain}/*`,
    `http://*.${domain}/*`,
    `https://${domain}/*`,
    `https://*.${domain}/*`,
  ];
}

export function getContentScriptMatches(domain: string): string[] {
  return getDomainOriginPatterns(domain);
}

export function getContentScriptId(domain: string): string {
  const encodedDomain = Array.from(domain)
    .map((character) => character.charCodeAt(0).toString(16))
    .join('_');

  return `doomscroll-overlay-${encodedDomain}`;
}
