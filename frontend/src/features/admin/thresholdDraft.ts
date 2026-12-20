import { validateThresholdInput, type BatchThresholdItem, type ThresholdEntry } from "../../api";

export function draftKey(entry: ThresholdEntry): string {
  return `${entry.indicatorCode}/${entry.paramKey}`;
}

export function isDraftChanged(
  entry: ThresholdEntry,
  draftValue: string,
  draftStatus: string,
): boolean {
  return draftValue.trim() !== entry.value || draftStatus !== entry.status;
}

export function clientValidateDraft(entry: ThresholdEntry, value: string): string | null {
  return validateThresholdInput(value, entry.minAllowed, entry.maxAllowed, entry.unit, entry.unit);
}

export function buildBatchItems(
  entries: ThresholdEntry[],
  drafts: Record<string, string>,
  statuses: Record<string, string>,
): BatchThresholdItem[] {
  const items: BatchThresholdItem[] = [];
  for (const entry of entries) {
    const key = draftKey(entry);
    const value = drafts[key] ?? entry.value;
    const status = statuses[key] ?? entry.status;
    if (!isDraftChanged(entry, value, status)) continue;
    items.push({
      indicatorCode: entry.indicatorCode,
      paramKey: entry.paramKey,
      value: value.trim(),
      unit: entry.unit,
      status,
      expectedVersion: entry.version,
    });
  }
  return items;
}
