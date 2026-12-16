export function normalizeDomain(value: string): string | null {
  const input = value.trim();

  if (!input) {
    return null;
  }

  try {
    const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(input);
    const url = new URL(hasScheme ? input : `https://${input}`);

    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }

    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const normalized = hostname.startsWith('www.')
      ? hostname.slice(4)
      : hostname;
    const labels = normalized.split('.');

    if (
      normalized.length > 253 ||
      labels.length < 2 ||
      labels.some(
        (label) =>
          label.length > 63 || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i.test(label),
      )
    ) {
      return null;
    }

    return normalized;
  } catch {
    return null;
  }
}

export function resolveTrackedDomain(
  hostname: string,
  trackedDomains: readonly string[],
): string | null {
  const normalizedHost = normalizeDomain(hostname);

  if (!normalizedHost) {
    return null;
  }

  const matches = trackedDomains
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== null)
    .filter(
      (domain) =>
        normalizedHost === domain || normalizedHost.endsWith(`.${domain}`),
    )
    .sort((left, right) => right.length - left.length);

  return matches[0] ?? null;
}
