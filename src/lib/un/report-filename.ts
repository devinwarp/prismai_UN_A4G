/** The download's file name: the use case's reference with anything outside letters, digits, dot, dash and underscore replaced, so a stored value cannot add a header parameter or break the quoting. */
export const reportFileName = (extId: string) => `pilot-report-${String(extId).replace(/[^A-Za-z0-9._-]/g, "_")}.md`;
