"use client";

import { useState } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import type { LifecycleRule, StorageClass } from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { S3TagEditor } from "./S3Ui";
import { formatBytes, storageClassLabel } from "./format";

const TRANSITION_CLASSES: StorageClass[] = [
  "STANDARD_IA",
  "INTELLIGENT_TIERING",
  "ONEZONE_IA",
  "GLACIER_IR",
  "GLACIER",
  "DEEP_ARCHIVE",
];

type TransitionDraft = { storageClass: StorageClass; days: string };
type NoncurrentTransitionDraft = {
  storageClass: StorageClass;
  noncurrentDays: string;
  newerNoncurrentVersions: string;
};

const CLASS_ORDER: Record<StorageClass, number> = {
  STANDARD: 0,
  INTELLIGENT_TIERING: 1,
  STANDARD_IA: 2,
  ONEZONE_IA: 3,
  GLACIER_IR: 4,
  GLACIER: 5,
  DEEP_ARCHIVE: 6,
};

export function LifecycleRuleModal({
  initial,
  existingRules,
  busy,
  onClose,
  onSave,
}: {
  initial: LifecycleRule | null;
  existingRules: LifecycleRule[];
  busy: boolean;
  onClose: () => void;
  onSave: (rule: LifecycleRule) => Promise<string | null>;
}) {
  const initialHasFilter = initial
    ? Boolean(
        initial.filter.prefix ||
          initial.filter.tags.length > 0 ||
          initial.filter.objectSizeGreaterThan !== null ||
          initial.filter.objectSizeLessThan !== null,
      )
    : false;

  const [id, setId] = useState(initial?.id ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [scope, setScope] = useState<"filter" | "all">(initial ? (initialHasFilter ? "filter" : "all") : "filter");
  const [allAck, setAllAck] = useState(!initialHasFilter && !!initial);

  // Filter fields
  const [prefix, setPrefix] = useState(initial?.filter.prefix ?? "");
  const [tags, setTags] = useState<Tag[]>(initial?.filter.tags.map((t) => ({ ...t })) ?? []);
  const [minSize, setMinSize] = useState(
    initial?.filter.objectSizeGreaterThan !== null && initial?.filter.objectSizeGreaterThan !== undefined
      ? String(initial.filter.objectSizeGreaterThan)
      : "",
  );
  const [maxSize, setMaxSize] = useState(
    initial?.filter.objectSizeLessThan !== null && initial?.filter.objectSizeLessThan !== undefined
      ? String(initial.filter.objectSizeLessThan)
      : "",
  );

  // 5 AWS lifecycle action checkboxes
  const [actTransitions, setActTransitions] = useState((initial?.transitions.length ?? 0) > 0);
  const [transitions, setTransitions] = useState<TransitionDraft[]>(
    initial && initial.transitions.length > 0
      ? initial.transitions.map((t) => ({ storageClass: t.storageClass, days: String(t.days) }))
      : [{ storageClass: "STANDARD_IA", days: "30" }],
  );

  const [actNoncurrentTransitions, setActNoncurrentTransitions] = useState(
    (initial?.noncurrentTransitions.length ?? 0) > 0,
  );
  const [noncurrentTransitions, setNoncurrentTransitions] = useState<NoncurrentTransitionDraft[]>(
    initial && initial.noncurrentTransitions.length > 0
      ? initial.noncurrentTransitions.map((t) => ({
          storageClass: t.storageClass,
          noncurrentDays: String(t.noncurrentDays),
          newerNoncurrentVersions:
            t.newerNoncurrentVersions !== null ? String(t.newerNoncurrentVersions) : "",
        }))
      : [{ storageClass: "STANDARD_IA", noncurrentDays: "30", newerNoncurrentVersions: "" }],
  );

  const [actExpireCurrent, setActExpireCurrent] = useState(
    initial?.expirationDays !== null && initial?.expirationDays !== undefined,
  );
  const [expirationDays, setExpirationDays] = useState(String(initial?.expirationDays ?? 365));

  const [actDeleteNoncurrent, setActDeleteNoncurrent] = useState(!!initial?.noncurrentExpiration);
  const [ncExpDays, setNcExpDays] = useState(String(initial?.noncurrentExpiration?.noncurrentDays ?? 90));
  const [ncExpNewer, setNcExpNewer] = useState(
    initial?.noncurrentExpiration?.newerNoncurrentVersions !== null &&
      initial?.noncurrentExpiration?.newerNoncurrentVersions !== undefined
      ? String(initial.noncurrentExpiration.newerNoncurrentVersions)
      : "",
  );

  const [actCleanup, setActCleanup] = useState(
    Boolean(initial?.expiredObjectDeleteMarker || initial?.abortIncompleteMultipartDays),
  );
  const [expiredDeleteMarkers, setExpiredDeleteMarkers] = useState(initial?.expiredObjectDeleteMarker ?? false);
  const [useAbortMultipart, setUseAbortMultipart] = useState(
    initial?.abortIncompleteMultipartDays !== null && initial?.abortIncompleteMultipartDays !== undefined,
  );
  const [abortMultipartDays, setAbortMultipartDays] = useState(String(initial?.abortIncompleteMultipartDays ?? 7));

  const [localError, setLocalError] = useState<string | null>(null);

  async function handleSave() {
    setLocalError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setLocalError("Enter a lifecycle rule name.");
      return;
    }
    if (existingRules.some((r) => r.id === trimmedId && r.id !== initial?.id)) {
      setLocalError(`A rule named "${trimmedId}" already exists.`);
      return;
    }
    if (scope === "all" && !allAck) {
      setLocalError("Acknowledge that this rule will apply to all objects in the bucket.");
      return;
    }

    const parseIntRange = (raw: string, label: string, min: number, max = 36500): number | null => {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) {
        setLocalError(`${label} must be a whole number between ${min} and ${max}.`);
        return null;
      }
      return n;
    };

    let objectSizeGreaterThan: number | null = null;
    let objectSizeLessThan: number | null = null;
    if (scope === "filter") {
      if (minSize.trim()) {
        const n = Number(minSize);
        if (!Number.isInteger(n) || n < 0) {
          setLocalError("Minimum object size must be a non-negative integer (bytes).");
          return;
        }
        objectSizeGreaterThan = n;
      }
      if (maxSize.trim()) {
        const n = Number(maxSize);
        if (!Number.isInteger(n) || n < 1) {
          setLocalError("Maximum object size must be a positive integer (bytes).");
          return;
        }
        objectSizeLessThan = n;
      }
      if (
        objectSizeGreaterThan !== null &&
        objectSizeLessThan !== null &&
        objectSizeGreaterThan >= objectSizeLessThan
      ) {
        setLocalError("Maximum object size must be greater than minimum object size.");
        return;
      }
    }

    const parsedTransitions: { days: number; storageClass: StorageClass }[] = [];
    if (actTransitions) {
      if (transitions.length === 0) {
        setLocalError("Add at least one current-version transition or uncheck that action.");
        return;
      }
      const seenClasses = new Set<StorageClass>();
      for (const row of transitions) {
        if (seenClasses.has(row.storageClass)) {
          setLocalError(`Duplicate transition storage class: ${storageClassLabel(row.storageClass)}.`);
          return;
        }
        seenClasses.add(row.storageClass);
        const minDays = row.storageClass === "STANDARD_IA" || row.storageClass === "ONEZONE_IA" ? 30 : 0;
        const days = parseIntRange(row.days, `${storageClassLabel(row.storageClass)} transition days`, minDays);
        if (days === null) return;
        parsedTransitions.push({ days, storageClass: row.storageClass });
      }
      parsedTransitions.sort((a, b) => a.days - b.days);
      for (let i = 1; i < parsedTransitions.length; i++) {
        if (parsedTransitions[i].days <= parsedTransitions[i - 1].days) {
          setLocalError("Each current-version transition must have a strictly greater number of days than the previous one.");
          return;
        }
        if (CLASS_ORDER[parsedTransitions[i].storageClass] <= CLASS_ORDER[parsedTransitions[i - 1].storageClass]) {
          setLocalError("Transition order must move from warmer storage classes toward colder archive classes.");
          return;
        }
      }
    }

    const parsedNcTransitions: LifecycleRule["noncurrentTransitions"] = [];
    if (actNoncurrentTransitions) {
      if (noncurrentTransitions.length === 0) {
        setLocalError("Add at least one noncurrent-version transition or uncheck that action.");
        return;
      }
      const seenNcClasses = new Set<StorageClass>();
      for (const row of noncurrentTransitions) {
        if (seenNcClasses.has(row.storageClass)) {
          setLocalError(`Duplicate noncurrent transition storage class: ${storageClassLabel(row.storageClass)}.`);
          return;
        }
        seenNcClasses.add(row.storageClass);
        const minDays = row.storageClass === "STANDARD_IA" || row.storageClass === "ONEZONE_IA" ? 30 : 0;
        const ncDays = parseIntRange(
          row.noncurrentDays,
          `Noncurrent ${storageClassLabel(row.storageClass)} days`,
          minDays,
        );
        if (ncDays === null) return;
        let newer: number | null = null;
        if (row.newerNoncurrentVersions.trim()) {
          newer = parseIntRange(row.newerNoncurrentVersions, "Number of newer versions to retain", 1, 100);
          if (newer === null) return;
        }
        parsedNcTransitions.push({
          storageClass: row.storageClass,
          noncurrentDays: ncDays,
          newerNoncurrentVersions: newer,
        });
      }
      parsedNcTransitions.sort((a, b) => a.noncurrentDays - b.noncurrentDays);
      for (let i = 1; i < parsedNcTransitions.length; i++) {
        if (parsedNcTransitions[i].noncurrentDays <= parsedNcTransitions[i - 1].noncurrentDays) {
          setLocalError("Each noncurrent transition must have a strictly greater number of days than the previous one.");
          return;
        }
        if (
          CLASS_ORDER[parsedNcTransitions[i].storageClass] <= CLASS_ORDER[parsedNcTransitions[i - 1].storageClass]
        ) {
          setLocalError(
            "Noncurrent transition order must move from warmer storage classes toward colder archive classes.",
          );
          return;
        }
      }
    }

    let parsedExpDays: number | null = null;
    if (actExpireCurrent) {
      parsedExpDays = parseIntRange(expirationDays, "Expire current versions days", 1);
      if (parsedExpDays === null) return;
      const lastTransition = parsedTransitions.at(-1);
      if (lastTransition && parsedExpDays <= lastTransition.days) {
        setLocalError("Current-version expiration days must be greater than the latest transition days.");
        return;
      }
    }

    let parsedNcExp: LifecycleRule["noncurrentExpiration"] = null;
    if (actDeleteNoncurrent) {
      const ncDays = parseIntRange(ncExpDays, "Permanently delete noncurrent versions days", 1);
      if (ncDays === null) return;
      let newer: number | null = null;
      if (ncExpNewer.trim()) {
        newer = parseIntRange(ncExpNewer, "Number of newer versions to retain", 1, 100);
        if (newer === null) return;
      }
      parsedNcExp = { noncurrentDays: ncDays, newerNoncurrentVersions: newer };
    }

    const parsedExpiredDm = actCleanup && !actExpireCurrent && expiredDeleteMarkers;
    let parsedAbortDays: number | null = null;
    if (actCleanup && useAbortMultipart) {
      parsedAbortDays = parseIntRange(abortMultipartDays, "Abort incomplete multipart uploads days", 1);
      if (parsedAbortDays === null) return;
    }

    if (
      parsedTransitions.length === 0 &&
      parsedNcTransitions.length === 0 &&
      parsedExpDays === null &&
      parsedNcExp === null &&
      !parsedExpiredDm &&
      parsedAbortDays === null
    ) {
      setLocalError("Select at least one lifecycle rule action.");
      return;
    }

    const rule: LifecycleRule = {
      id: trimmedId,
      enabled,
      filter:
        scope === "filter"
          ? {
              prefix: prefix.trim(),
              tags: tags.filter((t) => t.key.trim() !== ""),
              objectSizeGreaterThan,
              objectSizeLessThan,
            }
          : { prefix: "", tags: [], objectSizeGreaterThan: null, objectSizeLessThan: null },
      transitions: parsedTransitions,
      expirationDays: parsedExpDays,
      expiredObjectDeleteMarker: parsedExpiredDm,
      noncurrentTransitions: parsedNcTransitions,
      noncurrentExpiration: parsedNcExp,
      abortIncompleteMultipartDays: parsedAbortDays,
    };

    const err = await onSave(rule);
    if (err) setLocalError(err);
  }

  // Timeline preview items
  const currentTimeline: { day: string; label: string }[] = [{ day: "Day 0", label: "Objects uploaded" }];
  if (actTransitions) {
    const sorted = [...transitions]
      .map((t) => ({ sc: t.storageClass, d: Number(t.days) }))
      .filter((x) => Number.isFinite(x.d) && x.d >= 0)
      .sort((a, b) => a.d - b.d);
    for (const t of sorted) {
      currentTimeline.push({ day: `Day ${t.d}`, label: `Objects move to ${storageClassLabel(t.sc)}` });
    }
  }
  if (actExpireCurrent && Number(expirationDays) > 0) {
    currentTimeline.push({ day: `Day ${expirationDays}`, label: "Current versions expire" });
  }

  const ncTimeline: { day: string; label: string }[] = [{ day: "Day 0", label: "Objects become noncurrent" }];
  if (actNoncurrentTransitions) {
    const sorted = [...noncurrentTransitions]
      .map((t) => ({ sc: t.storageClass, d: Number(t.noncurrentDays), n: t.newerNoncurrentVersions }))
      .filter((x) => Number.isFinite(x.d) && x.d >= 0)
      .sort((a, b) => a.d - b.d);
    for (const t of sorted) {
      ncTimeline.push({
        day: `Day ${t.d}`,
        label: `Noncurrent versions move to ${storageClassLabel(t.sc)}${t.n ? ` (keep ${t.n} newer)` : ""}`,
      });
    }
  }
  if (actDeleteNoncurrent && Number(ncExpDays) > 0) {
    ncTimeline.push({
      day: `Day ${ncExpDays}`,
      label: `Noncurrent versions permanently deleted${ncExpNewer ? ` (keep ${ncExpNewer} newer)` : ""}`,
    });
  }

  return (
    <Modal
      title={initial ? `Edit lifecycle rule: ${initial.id}` : "Create lifecycle rule"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={handleSave}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create rule"}
          </button>
        </>
      }
    >
      <ErrorAlert message={localError} />

      <div className="space-y-5 text-sm">
        {/* Rule configuration */}
        <div className="space-y-3">
          <label className="block font-bold">
            Lifecycle rule name
            <input
              className={`${field} mt-1 font-normal`}
              value={id}
              placeholder="archive-and-expire-logs"
              onChange={(e) => setId(e.target.value)}
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-bold">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Rule status: Enabled
          </label>
        </div>

        {/* Rule scope */}
        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <legend className="px-1 font-bold">Choose a rule scope</legend>
          <label className="flex cursor-pointer items-center gap-2 font-medium">
            <input
              type="radio"
              name="lc-scope"
              checked={scope === "filter"}
              onChange={() => setScope("filter")}
            />
            Limit the scope of this rule using one or more filters
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-medium">
            <input
              type="radio"
              name="lc-scope"
              checked={scope === "all"}
              onChange={() => setScope("all")}
            />
            Apply to all objects in the bucket
          </label>

          {scope === "filter" ? (
            <div className="space-y-3 border-t border-line pt-3">
              <label className="block text-xs font-bold">
                Prefix <span className="font-normal italic text-muted">- optional</span>
                <input
                  className={`${field} mt-1 font-normal`}
                  value={prefix}
                  placeholder="logs/"
                  onChange={(e) => setPrefix(e.target.value)}
                />
              </label>
              <div>
                <div className="text-xs font-bold">Object tags - optional</div>
                <div className="mt-1">
                  <S3TagEditor tags={tags} onChange={setTags} max={10} />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-bold">
                  Minimum object size (bytes) <span className="font-normal italic text-muted">- optional</span>
                  <input
                    type="number"
                    min={0}
                    className={`${field} mt-1 font-normal`}
                    value={minSize}
                    placeholder="131072 (128 KiB)"
                    onChange={(e) => setMinSize(e.target.value)}
                  />
                  {minSize && Number(minSize) > 0 && (
                    <span className="mt-0.5 block text-[11px] font-normal text-muted">
                      ≈ {formatBytes(Number(minSize))}
                    </span>
                  )}
                </label>
                <label className="block text-xs font-bold">
                  Maximum object size (bytes) <span className="font-normal italic text-muted">- optional</span>
                  <input
                    type="number"
                    min={1}
                    className={`${field} mt-1 font-normal`}
                    value={maxSize}
                    placeholder="104857600"
                    onChange={(e) => setMaxSize(e.target.value)}
                  />
                  {maxSize && Number(maxSize) > 0 && (
                    <span className="mt-0.5 block text-[11px] font-normal text-muted">
                      ≈ {formatBytes(Number(maxSize))}
                    </span>
                  )}
                </label>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#664900]">
              <label className="flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={allAck}
                  onChange={(e) => setAllAck(e.target.checked)}
                />
                <span>I acknowledge that this rule will apply to all objects in the bucket.</span>
              </label>
            </div>
          )}
        </fieldset>

        {/* The 5 AWS lifecycle rule actions */}
        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <legend className="px-1 font-bold">Lifecycle rule actions</legend>

          {/* 1. Move current versions */}
          <div className="space-y-2 border-b border-line pb-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={actTransitions}
                onChange={(e) => setActTransitions(e.target.checked)}
              />
              Move current versions of objects between storage classes
            </label>
            {actTransitions && (
              <div className="ml-6 space-y-2">
                <p className="flex items-start gap-1.5 text-xs text-muted">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0 text-[#d4a017]" aria-hidden />
                  Standard-IA and One Zone-IA require at least 30 days. Objects smaller than 128 KiB do not transition.
                </p>
                {transitions.map((t, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Transition ${idx + 1} storage class`}
                      className={`${field} min-w-[200px] flex-1`}
                      value={t.storageClass}
                      onChange={(e) =>
                        setTransitions((prev) =>
                          prev.map((x, j) => (j === idx ? { ...x, storageClass: e.target.value as StorageClass } : x)),
                        )
                      }
                    >
                      {TRANSITION_CLASSES.map((sc) => (
                        <option key={sc} value={sc}>
                          {storageClassLabel(sc)}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-1.5 text-xs">
                      Days:
                      <input
                        type="number"
                        min={0}
                        className={`${field} w-24`}
                        value={t.days}
                        onChange={(e) =>
                          setTransitions((prev) =>
                            prev.map((x, j) => (j === idx ? { ...x, days: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className={btn}
                      onClick={() => setTransitions((prev) => prev.filter((_, j) => j !== idx))}
                      aria-label="Remove transition"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className={btn}
                  onClick={() => setTransitions((prev) => [...prev, { storageClass: "GLACIER", days: "90" }])}
                >
                  <Plus size={13} aria-hidden /> Add transition
                </button>
              </div>
            )}
          </div>

          {/* 2. Move noncurrent versions */}
          <div className="space-y-2 border-b border-line pb-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={actNoncurrentTransitions}
                onChange={(e) => setActNoncurrentTransitions(e.target.checked)}
              />
              Move noncurrent versions of objects between storage classes
            </label>
            {actNoncurrentTransitions && (
              <div className="ml-6 space-y-2">
                {noncurrentTransitions.map((t, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Noncurrent transition ${idx + 1} storage class`}
                      className={`${field} min-w-[180px] flex-1`}
                      value={t.storageClass}
                      onChange={(e) =>
                        setNoncurrentTransitions((prev) =>
                          prev.map((x, j) => (j === idx ? { ...x, storageClass: e.target.value as StorageClass } : x)),
                        )
                      }
                    >
                      {TRANSITION_CLASSES.map((sc) => (
                        <option key={sc} value={sc}>
                          {storageClassLabel(sc)}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-1.5 text-xs">
                      Days:
                      <input
                        type="number"
                        min={0}
                        className={`${field} w-20`}
                        value={t.noncurrentDays}
                        onChange={(e) =>
                          setNoncurrentTransitions((prev) =>
                            prev.map((x, j) => (j === idx ? { ...x, noncurrentDays: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-xs">
                      Keep newer:
                      <input
                        type="number"
                        min={1}
                        max={100}
                        placeholder="Optional"
                        className={`${field} w-24`}
                        value={t.newerNoncurrentVersions}
                        onChange={(e) =>
                          setNoncurrentTransitions((prev) =>
                            prev.map((x, j) => (j === idx ? { ...x, newerNoncurrentVersions: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className={btn}
                      onClick={() => setNoncurrentTransitions((prev) => prev.filter((_, j) => j !== idx))}
                      aria-label="Remove noncurrent transition"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className={btn}
                  onClick={() =>
                    setNoncurrentTransitions((prev) => [
                      ...prev,
                      { storageClass: "GLACIER", noncurrentDays: "90", newerNoncurrentVersions: "" },
                    ])
                  }
                >
                  <Plus size={13} aria-hidden /> Add transition
                </button>
              </div>
            )}
          </div>

          {/* 3. Expire current versions */}
          <div className="space-y-2 border-b border-line pb-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={actExpireCurrent}
                onChange={(e) => setActExpireCurrent(e.target.checked)}
              />
              Expire current versions of objects
            </label>
            {actExpireCurrent && (
              <label className="ml-6 flex items-center gap-2 text-xs text-[#414d5c]">
                Days after object creation:
                <input
                  type="number"
                  min={1}
                  className={`${field} w-28`}
                  value={expirationDays}
                  onChange={(e) => setExpirationDays(e.target.value)}
                />
              </label>
            )}
          </div>

          {/* 4. Permanently delete noncurrent versions */}
          <div className="space-y-2 border-b border-line pb-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={actDeleteNoncurrent}
                onChange={(e) => setActDeleteNoncurrent(e.target.checked)}
              />
              Permanently delete noncurrent versions of objects
            </label>
            {actDeleteNoncurrent && (
              <div className="ml-6 flex flex-wrap gap-4 text-xs text-[#414d5c]">
                <label className="flex items-center gap-2">
                  Days after objects become noncurrent:
                  <input
                    type="number"
                    min={1}
                    className={`${field} w-24`}
                    value={ncExpDays}
                    onChange={(e) => setNcExpDays(e.target.value)}
                  />
                </label>
                <label className="flex items-center gap-2">
                  Number of newer versions to retain (optional):
                  <input
                    type="number"
                    min={1}
                    max={100}
                    placeholder="All"
                    className={`${field} w-24`}
                    value={ncExpNewer}
                    onChange={(e) => setNcExpNewer(e.target.value)}
                  />
                </label>
              </div>
            )}
          </div>

          {/* 5. Delete expired object delete markers or incomplete multipart uploads */}
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={actCleanup}
                onChange={(e) => setActCleanup(e.target.checked)}
              />
              Delete expired object delete markers or incomplete multipart uploads
            </label>
            {actCleanup && (
              <div className="ml-6 space-y-2 text-xs">
                <label className={`flex items-center gap-2 ${actExpireCurrent ? "text-muted" : "cursor-pointer"}`}>
                  <input
                    type="checkbox"
                    disabled={actExpireCurrent}
                    checked={!actExpireCurrent && expiredDeleteMarkers}
                    onChange={(e) => setExpiredDeleteMarkers(e.target.checked)}
                  />
                  Delete expired object delete markers
                  {actExpireCurrent && <span>(cannot be combined with Expire current versions)</span>}
                </label>
                <div>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={useAbortMultipart}
                      onChange={(e) => setUseAbortMultipart(e.target.checked)}
                    />
                    Delete incomplete multipart uploads
                  </label>
                  {useAbortMultipart && (
                    <label className="ml-6 mt-1.5 flex items-center gap-2 text-[#414d5c]">
                      Number of days:
                      <input
                        type="number"
                        min={1}
                        className={`${field} w-24`}
                        value={abortMultipartDays}
                        onChange={(e) => setAbortMultipartDays(e.target.value)}
                      />
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>
        </fieldset>

        {/* AWS-style Timeline summary */}
        <div className="rounded-xl border border-line bg-white p-4">
          <h3 className="text-sm font-bold">Review transition and expiration actions</h3>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wide text-muted">Current version actions</div>
              <ol className="mt-2 space-y-2 border-l-2 border-link pl-3 text-xs">
                {currentTimeline.map((step, i) => (
                  <li key={i}>
                    <span className="font-bold text-[#0f141a]">{step.day}</span>
                    <div className="text-[#414d5c]">{step.label}</div>
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <div className="text-xs font-bold uppercase tracking-wide text-muted">Noncurrent versions actions</div>
              <ol className="mt-2 space-y-2 border-l-2 border-[#2ea597] pl-3 text-xs">
                {ncTimeline.map((step, i) => (
                  <li key={i}>
                    <span className="font-bold text-[#0f141a]">{step.day}</span>
                    <div className="text-[#414d5c]">{step.label}</div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
