// samet-define:literal
const ITEMS = ['count', 'sum', 'avg', 'min', 'max'] as const;
/** A value of each group of a report: how many records, or the sum, average, least or most of a field. */
export type ReportFn = (typeof ITEMS)[number];
/** Every value of `ReportFn`. */
export const ReportFnItems: readonly [ReportFn, ...ReportFn[]] = ITEMS;
