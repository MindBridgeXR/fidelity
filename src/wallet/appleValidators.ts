export interface PassConditions {
  ifModifiedSince?: string;
  ifNoneMatch?: string;
}

export function appleValidators(
  version: string,
  modifiedAt: Date,
  conditions: PassConditions = {},
  now = new Date(),
) {
  const etag = `W/"apple-${version}"`;
  const modifiedSecond = Math.floor(modifiedAt.getTime() / 1000) * 1000;
  // Never send a future Last-Modified, or a same-second validator that could
  // hide a rapid subsequent change. ETags remain usable at every instant.
  const stableDate = modifiedSecond < Math.floor(now.getTime() / 1000) * 1000;
  const lastModified = stableDate ? new Date(modifiedSecond).toUTCString() : undefined;
  let notModified = false;
  if (conditions.ifNoneMatch !== undefined) {
    notModified = conditions.ifNoneMatch
      .split(',')
      .some((entry) => entry.trim() === '*' || entry.trim().replace(/^W\//, '') === etag.slice(2));
  } else if (lastModified && conditions.ifModifiedSince) {
    const since = Date.parse(conditions.ifModifiedSince);
    notModified = Number.isFinite(since) && since >= modifiedSecond && since <= now.getTime();
  }
  return { etag, lastModified, notModified };
}
