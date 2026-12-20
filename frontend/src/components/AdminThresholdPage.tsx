import { useEffect, useState } from "react";
import { AdminNavigation } from "./AdminNavigation";
import {
  commitThresholdBatch,
  fetchAdminSession,
  fetchEconomicEngineInfo,
  fetchGuardrails,
  fetchThresholdDetail,
  fetchThresholdHistory,
  fetchThresholds,
  ThresholdBatchError,
  updateThreshold,
  validateThresholdBatch,
  type AdminSession,
  type BatchValidationResult,
  type EconomicEngineInfo,
  type GuardrailInfo,
  type ThresholdEntry,
  type ThresholdEvaluation,
  type ThresholdHistoryItem,
} from "../api";
import {
  buildBatchItems,
  clientValidateDraft,
  draftKey,
  isDraftChanged,
} from "../features/admin/thresholdDraft";
import "./admin-source-card.css";

function directionLabel(entry: ThresholdEntry): string {
  if (entry.direction === "lower") return "Batas bawah";
  if (entry.evaluator === "fx_volatility") return "Volatilitas harian";
  if (entry.evaluator === "fx_spread") return "Spread harian";
  if (entry.evaluator === "deviation_30d") return "Deviasi 30 hari";
  return "Batas atas";
}

function statusLabel(status: string): string {
  if (status === "melebihi") return "Melebihi batas";
  if (status === "di-bawah-batas") return "Di bawah batas";
  if (status === "normal") return "Normal";
  if (status === "tidak-tersedia") return "Belum tersedia";
  if (status === "tidak-valid") return "Tidak valid";
  if (status === "tidak-cukup-data") return "Data belum cukup";
  return status;
}

export function AdminThresholdPage() {
  const [items, setItems] = useState<ThresholdEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<ThresholdEntry | null>(null);
  const [evaluation, setEvaluation] = useState<ThresholdEvaluation | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<ThresholdHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftStatuses, setDraftStatuses] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<BatchValidationResult | null>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [validating, setValidating] = useState(false);
  const [savingAll, setSavingAll] = useState(false);
  const [confirmSaveAll, setConfirmSaveAll] = useState(false);
  const [guardrails, setGuardrails] = useState<GuardrailInfo | null>(null);
  const [formulaInfo, setFormulaInfo] = useState<EconomicEngineInfo | null>(null);
  const [account, setAccount] = useState<AdminSession | null>(null);
  const [readonlyError, setReadonlyError] = useState<string | null>(null);

  function initializeDrafts(list: ThresholdEntry[]) {
    const nextDrafts: Record<string, string> = {};
    const nextStatuses: Record<string, string> = {};
    for (const entry of list) {
      const key = draftKey(entry);
      nextDrafts[key] = entry.value;
      nextStatuses[key] = entry.status;
    }
    setDrafts(nextDrafts);
    setDraftStatuses(nextStatuses);
  }

  async function load() {
    setLoading(true);
    try {
      const list = await fetchThresholds();
      setItems(list);
      initializeDrafts(list);
      setError(null);
    } catch {
      setError("Tidak dapat memuat konfigurasi threshold. Pastikan login Admin.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchGuardrails(), fetchEconomicEngineInfo(), fetchAdminSession()]).then((results) => {
      if (!active) return;
      const labels = ["guardrail", "formula", "akun"];
      const failed: string[] = [];
      const [guard, econ, session] = results;
      if (guard.status === "fulfilled") setGuardrails(guard.value);
      else failed.push(labels[0]);
      if (econ.status === "fulfilled") setFormulaInfo(econ.value);
      else failed.push(labels[1]);
      if (session.status === "fulfilled") setAccount(session.value);
      else failed.push(labels[2]);
      if (failed.length > 0) {
        setReadonlyError(`Sebagian informasi read-only belum dapat dimuat: ${failed.join(", ")}.`);
      }
    });
    return () => { active = false; };
  }, []);

  async function openEdit(item: ThresholdEntry) {
    setMsg(null);
    setFormError(null);
    setConfirming(false);
    setHistoryLoading(true);
    try {
      const detail = await fetchThresholdDetail(item.indicatorCode, item.paramKey);
      setSelected(detail.threshold);
      setEvaluation(detail.evaluation);
      const key = draftKey(detail.threshold);
      setDrafts((prev) => (key in prev ? prev : { ...prev, [key]: detail.threshold.value }));
      setDraftStatuses((prev) => (key in prev ? prev : { ...prev, [key]: detail.threshold.status }));
    } catch (e) {
      setSelected(item);
      setEvaluation(null);
      const key = draftKey(item);
      setDrafts((prev) => (key in prev ? prev : { ...prev, [key]: item.value }));
      setDraftStatuses((prev) => (key in prev ? prev : { ...prev, [key]: item.status }));
      setFormError(e instanceof Error ? e.message : "Detail threshold tidak dapat dimuat.");
    }
    try {
      setHistory(await fetchThresholdHistory(item.indicatorCode, item.paramKey));
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }

  function closeEdit() {
    setSelected(null);
    setEvaluation(null);
    setFormError(null);
    setConfirming(false);
    setHistory([]);
  }

  function updateDraft(entry: ThresholdEntry, value: string) {
    const key = draftKey(entry);
    setDrafts((prev) => ({ ...prev, [key]: value }));
    setValidationErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setValidation(null);
    setConfirming(false);
  }

  function updateDraftStatus(entry: ThresholdEntry, status: string) {
    const key = draftKey(entry);
    setDraftStatuses((prev) => ({ ...prev, [key]: status }));
    setValidation(null);
    setConfirming(false);
  }

  function dirtyItems() {
    return buildBatchItems(items, drafts, draftStatuses);
  }

  async function confirmSave() {
    if (!selected) return;
    const key = draftKey(selected);
    const value = (drafts[key] ?? selected.value).trim();
    const status = draftStatuses[key] ?? selected.status;
    setSaving(true);
    setFormError(null);
    try {
      const out = await updateThreshold(selected.indicatorCode, selected.paramKey, { value, status });
      setMsg(out.message || "Konfigurasi tersimpan");
      setConfirming(false);
      setSelected(out.threshold);
      setEvaluation(out.evaluation);
      setDrafts((prev) => ({ ...prev, [key]: out.threshold.value }));
      setDraftStatuses((prev) => ({ ...prev, [key]: out.threshold.status }));
      const list = await fetchThresholds();
      setItems(list);
      setHistory(await fetchThresholdHistory(selected.indicatorCode, selected.paramKey));
      setValidation(null);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Gagal menyimpan");
    } finally {
      setSaving(false);
    }
  }

  function requestSave() {
    if (!selected) return;
    const key = draftKey(selected);
    const draftValue = drafts[key] ?? selected.value;
    const problem = clientValidateDraft(selected, draftValue);
    if (problem) {
      setFormError(problem);
      return;
    }
    setFormError(null);
    setConfirming(true);
  }

  async function runValidation() {
    const pending = dirtyItems();
    setValidationErrors({});
    if (pending.length === 0) {
      setValidation(null);
      setMsg("Tidak ada perubahan untuk divalidasi.");
      return;
    }
    for (const item of pending) {
      const entry = items.find((e) => e.indicatorCode === item.indicatorCode && e.paramKey === item.paramKey);
      if (!entry) continue;
      const localError = clientValidateDraft(entry, item.value);
      if (localError) {
        setValidationErrors({ [`${item.indicatorCode}/${item.paramKey}`]: localError });
        setValidation(null);
        setMsg("Validasi gagal. Periksa nilai yang ditandai.");
        return;
      }
    }
    setValidating(true);
    setMsg(null);
    try {
      const result = await validateThresholdBatch(pending);
      setValidation(result);
      const errors: Record<string, string> = {};
      for (const item of result.items) {
        if (!item.ok && item.error) errors[`${item.indicatorCode}/${item.paramKey}`] = item.error;
      }
      setValidationErrors(errors);
      setMsg(result.valid
        ? "Validasi berhasil. Semua perubahan siap disimpan."
        : "Validasi gagal. Periksa nilai yang ditandai.");
    } catch (e) {
      setValidation(null);
      setMsg(e instanceof Error ? e.message : "Validasi gagal.");
    } finally {
      setValidating(false);
    }
  }

  function requestSaveAll() {
    const pending = dirtyItems();
    if (pending.length === 0) {
      setMsg("Tidak ada perubahan untuk disimpan.");
      return;
    }
    setConfirmSaveAll(true);
  }

  async function confirmCommitAll() {
    const pending = dirtyItems();
    if (pending.length === 0) {
      setConfirmSaveAll(false);
      return;
    }
    setSavingAll(true);
    setMsg(null);
    try {
      const result = await commitThresholdBatch(pending);
      setMsg(result.message || "Konfigurasi tersimpan");
      setConfirmSaveAll(false);
      setValidation(null);
      setValidationErrors({});
      const list = await fetchThresholds();
      setItems(list);
      initializeDrafts(list);
      if (selected) {
        const refreshed = list.find(
          (e) => e.indicatorCode === selected.indicatorCode && e.paramKey === selected.paramKey,
        );
        if (refreshed) {
          setSelected(refreshed);
          setEvaluation(refreshed.evaluation ?? null);
        }
      }
    } catch (e) {
      if (e instanceof ThresholdBatchError) {
        setMsg(e.message);
        const errors: Record<string, string> = {};
        for (const item of e.payload?.items ?? []) {
          if (!item.ok && item.error) errors[`${item.indicatorCode}/${item.paramKey}`] = item.error;
        }
        setValidationErrors(errors);
      } else {
        setMsg(e instanceof Error ? e.message : "Gagal menyimpan");
      }
      setConfirmSaveAll(false);
    } finally {
      setSavingAll(false);
    }
  }

  const dirtyCount = dirtyItems().length;

  return (
    <section className="sources-page" aria-labelledby="threshold-title">
      <div className="section-head">
        <div>
          <h2 className="section-title" id="threshold-title">Konfigurasi Diagnostik</h2>
          <p className="section-sub">
            Area Admin. Ambang diagnostik yang dapat dikonfigurasi; rumus inti Economic Engine tidak diubah.
            Setiap perubahan tercatat berversi di audit log.
          </p>
        </div>
      </div>

      <AdminNavigation active="thresholds" />

      {loading && <p className="summary-loading">Memuat konfigurasi threshold...</p>}
      {!loading && error && <p className="summary-error">{error}</p>}

      {!loading && !error && (
        <>
          {msg && <p className="summary-loading" role="status">{msg}</p>}
          {readonlyError && <p className="summary-loading" role="status">{readonlyError}</p>}

          <article className="trace-panel" aria-label="Validasi dan simpan konfigurasi">
            <div className="trace-head">
              <div>
                <p className="trace-kicker">VALIDASI DAN SIMPAN</p>
                <h3 className="trace-title">Perubahan Konfigurasi</h3>
              </div>
              <span className="trace-badge">{dirtyCount} belum disimpan</span>
            </div>
            <p className="trace-note">
              Validasi memeriksa format dan rentang seluruh perubahan tanpa menulis database.
              Simpan semua menulis secara atomik dan menolak bila versi berubah.
            </p>
            {validation && (
              <p className="trace-note" role="status">
                Total {validation.summary.total}, valid {validation.summary.validCount},
                tidak valid {validation.summary.invalidCount}.
              </p>
            )}
            <div className="admin-source-card__actions">
              <button
                type="button"
                className="source-trace-link admin-source-card__review"
                onClick={() => void runValidation()}
                disabled={validating || savingAll || dirtyCount === 0}
              >
                {validating ? "Memvalidasi..." : "Validasi konfigurasi"}
              </button>
              <button
                type="button"
                className="source-trace-link admin-source-card__review"
                onClick={requestSaveAll}
                disabled={savingAll || dirtyCount === 0}
              >
                {savingAll ? "Menyimpan..." : "Simpan semua perubahan"}
              </button>
            </div>
            {confirmSaveAll && (
              <div role="dialog" aria-modal="true" aria-labelledby="batch-confirm-title">
                <h4 className="trace-title" id="batch-confirm-title">Simpan semua perubahan?</h4>
                <p className="trace-note">
                  {dirtyCount} parameter akan diperbarui. Batal tidak mengubah apa pun.
                </p>
                <div className="admin-source-card__actions">
                  <button
                    type="button"
                    className="source-trace-link admin-source-card__review"
                    onClick={() => setConfirmSaveAll(false)}
                    disabled={savingAll}
                  >
                    Batalkan
                  </button>
                  <button
                    type="button"
                    className="source-trace-link admin-source-card__review"
                    onClick={() => void confirmCommitAll()}
                    disabled={savingAll}
                  >
                    {savingAll ? "Menyimpan..." : "Konfirmasi simpan"}
                  </button>
                </div>
              </div>
            )}
          </article>

          {items.length === 0 ? (
            <p className="summary-empty">Belum ada parameter threshold yang dapat dikonfigurasi.</p>
          ) : (
            <div className="sources-grid admin-sources-grid">
              {items.map((t) => {
                const key = draftKey(t);
                const draftValue = drafts[key] ?? t.value;
                const draftStatus = draftStatuses[key] ?? t.status;
                const changed = isDraftChanged(t, draftValue, draftStatus);
                const itemError = validationErrors[key];
                const itemEvaluation = t.evaluation;
                return (
                  <article
                    key={key}
                    className="source-card admin-source-card"
                    aria-current={selected?.paramKey === t.paramKey && selected?.indicatorCode === t.indicatorCode ? "true" : undefined}
                  >
                    <div className="admin-source-card__heading">
                      <p className="source-institution">
                        {t.category} - {directionLabel(t)} - {draftStatus === "active" ? "AKTIF" : "NONAKTIF"}
                      </p>
                      <p className="source-name">{t.label}</p>
                      <p className="source-desc">{t.description}</p>
                    </div>
                    <div className="admin-source-card__meta">
                      <p className="source-meta">Nilai: {draftValue} {t.unit}</p>
                      <p className="source-meta">Rentang: {t.minAllowed}-{t.maxAllowed} {t.unit}</p>
                      <p className="source-meta">Parameter: {t.paramKey}</p>
                      <p className="source-meta">Versi: v{t.version}{t.updatedAt ? ` - ${t.updatedAt}` : ""}</p>
                      {t.evaluator !== "level" && (
                        <p className="source-meta">Evaluator: {t.evaluator}{t.minSamples ? ` (min ${t.minSamples} sampel)` : ""}</p>
                      )}
                      {t.latestValue !== null && <p className="source-meta">Nilai terbaru: {t.latestValue} {t.unit}</p>}
                      {itemEvaluation && (
                        <p className="source-meta">
                          Status: {statusLabel(itemEvaluation.status)} - {itemEvaluation.impact}
                        </p>
                      )}
                      {changed && <p className="source-meta">Perubahan belum disimpan.</p>}
                      {itemError && <p className="source-meta" role="alert">{itemError}</p>}
                    </div>
                    <div className="admin-source-card__actions">
                      <button
                        type="button"
                        className="source-trace-link admin-source-card__review"
                        onClick={() => void openEdit(t)}
                      >
                        Ubah
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {selected && (
            <article className="trace-panel" aria-label={`Ubah ${selected.label}`}>
              <div className="trace-head">
                <div>
                  <p className="trace-kicker">UBAH THRESHOLD</p>
                  <h3 className="trace-title">{selected.label}</h3>
                </div>
                <span className="trace-badge">v{selected.version}</span>
              </div>
              <p className="trace-note">
                {selected.indicatorName} - {selected.paramKey} - {directionLabel(selected)} - Satuan: {selected.unit} -
                Rentang: {selected.minAllowed}-{selected.maxAllowed} {selected.unit}
              </p>
              {evaluation && <p className="trace-note">Dampak saat ini: {evaluation.impact}</p>}
              <label className="trace-row">
                Nilai threshold baru
                <input
                  value={drafts[draftKey(selected)] ?? selected.value}
                  onChange={(e) => updateDraft(selected, e.target.value)}
                  inputMode="decimal"
                  aria-label="Nilai threshold baru"
                />
              </label>
              <label className="trace-row">
                Status parameter
                <select
                  value={draftStatuses[draftKey(selected)] ?? selected.status}
                  onChange={(e) => updateDraftStatus(selected, e.target.value)}
                  aria-label="Status parameter"
                >
                  <option value="active">Aktif</option>
                  <option value="inactive">Nonaktif</option>
                </select>
              </label>
              {formError && <p className="trace-error" role="alert">{formError}</p>}
              {!confirming && (
                <div className="admin-source-card__actions">
                  <button type="button" className="source-trace-link admin-source-card__review" onClick={closeEdit}>
                    Batalkan
                  </button>
                  <button type="button" className="source-trace-link admin-source-card__review" onClick={requestSave} disabled={saving}>
                    Simpan perubahan
                  </button>
                </div>
              )}
              {confirming && (
                <div role="dialog" aria-modal="true" aria-labelledby="threshold-confirm-title">
                  <h4 className="trace-title" id="threshold-confirm-title">Simpan perubahan?</h4>
                  <dl className="trace-grid">
                    <div className="trace-row"><dt>Indikator</dt><dd>{selected.indicatorName}</dd></div>
                    <div className="trace-row"><dt>Parameter</dt><dd>{selected.paramKey}</dd></div>
                    <div className="trace-row"><dt>Nilai sebelumnya</dt><dd>{selected.value} {selected.unit}</dd></div>
                    <div className="trace-row"><dt>Nilai baru</dt><dd>{(drafts[draftKey(selected)] ?? selected.value).trim()} {selected.unit}</dd></div>
                    <div className="trace-row"><dt>Status</dt><dd>{(draftStatuses[draftKey(selected)] ?? selected.status) === "active" ? "Aktif" : "Nonaktif"}</dd></div>
                  </dl>
                  {evaluation && <p className="trace-note">Dampak yang diketahui sistem: {evaluation.impact}</p>}
                  <div className="admin-source-card__actions">
                    <button type="button" className="source-trace-link admin-source-card__review" onClick={() => setConfirming(false)} disabled={saving}>
                      Batalkan
                    </button>
                    <button
                      type="button"
                      className="source-trace-link admin-source-card__review"
                      onClick={() => void confirmSave()}
                      disabled={saving}
                    >
                      {saving ? "Menyimpan..." : "Konfirmasi simpan"}
                    </button>
                  </div>
                </div>
              )}
              <div className="trace-foot">
                <h4>Riwayat perubahan</h4>
                {historyLoading ? (
                  <p className="trace-note">Memuat riwayat...</p>
                ) : history.length === 0 ? (
                  <p className="trace-note">Belum ada riwayat perubahan.</p>
                ) : (
                  <ul className="trace-history">
                    {history.map((h, i) => (
                      <li key={i}>
                        <span>{h.createdAt ?? "-"}</span>
                        <span className="trace-history-type">{h.actor ?? "-"}</span>
                        <span>v{h.oldValue.version ?? "?"} -&gt; v{h.newValue.version ?? "?"}</span>
                        <span>{h.newValue.value ?? ""} {h.newValue.unit ?? ""}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="source-trace-link"
                  onClick={() => {
                    if (!selected) return;
                    setHistoryLoading(true);
                    fetchThresholdHistory(selected.indicatorCode, selected.paramKey)
                      .then(setHistory)
                      .catch(() => setHistory([]))
                      .finally(() => setHistoryLoading(false));
                  }}
                >
                  Muat ulang riwayat
                </button>
              </div>
            </article>
          )}

          <article className="trace-panel" aria-label="Guardrail AI">
            <div className="trace-head">
              <div>
                <p className="trace-kicker">GROUNDED AI GUARDRAILS</p>
                <h3 className="trace-title">Prinsip dan Batasan Analisis AI</h3>
              </div>
              <span className="trace-badge">Ditegakkan sistem</span>
            </div>
            <p className="trace-note">
              Guardrail diterapkan pada alur analisis AI dan tidak dapat dinonaktifkan dari konfigurasi operasional.
            </p>
            {guardrails ? (
              <>
                <dl className="trace-grid">
                  {guardrails.guardrails.map((g) => (
                    <div className="trace-row" key={g.key}>
                      <dt>{g.label}</dt>
                      <dd>{g.description} (Ditegakkan sistem)</dd>
                    </div>
                  ))}
                </dl>
                <p className="trace-note">
                  Versi prompt: {guardrails.promptVersion} - Versi validator: {guardrails.validatorVersion} -
                  AI: {guardrails.aiEnabled ? "Aktif" : "Belum diaktifkan"}.
                </p>
                <p className="trace-note">Guardrail tidak dapat dinonaktifkan dari konfigurasi operasional.</p>
              </>
            ) : (
              <p className="trace-note">Guardrail belum dapat dimuat.</p>
            )}
          </article>

          <article className="trace-panel" aria-label="Formula Economic Engine">
            <div className="trace-head">
              <div>
                <p className="trace-kicker">CORE ENGINE</p>
                <h3 className="trace-title">Formula Economic Engine</h3>
              </div>
              <span className="trace-badge">Sistem inti - terkunci</span>
            </div>
            {formulaInfo ? (
              <>
                <p className="trace-note">
                  {formulaInfo.note} Schema: {formulaInfo.schemaVersion} - Metode: {formulaInfo.methodVersion}.
                  Sistem inti - tidak dapat diubah dari konfigurasi.
                </p>
                <dl className="trace-grid">
                  {formulaInfo.metrics.map((m) => (
                    <div className="trace-row" key={m.id}>
                      <dt>{m.name}</dt>
                      <dd>{m.formula} - Satuan: {m.unit} - Versi formula: {m.formulaVersion}</dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : (
              <p className="trace-note">Informasi formula belum dapat dimuat.</p>
            )}
          </article>

          <article className="trace-panel" aria-label="Akun Administrator">
            <div className="trace-head">
              <div>
                <p className="trace-kicker">AKUN ADMINISTRATOR</p>
                <h3 className="trace-title">Identitas dan Hak Akses</h3>
              </div>
            </div>
            {account?.authenticated ? (
              <dl className="trace-grid">
                <div className="trace-row"><dt>Nama pengguna</dt><dd>{account.username ?? "-"}</dd></div>
                <div className="trace-row"><dt>Email</dt><dd>{account.email || "Belum diatur"}</dd></div>
                <div className="trace-row"><dt>Status akun</dt><dd>{account.isActive ? "Aktif" : "Nonaktif"}</dd></div>
                <div className="trace-row"><dt>Role</dt><dd>{account.role === "superuser" ? "Superuser" : account.role === "staff" ? "Staff Admin" : "-"}</dd></div>
                <div className="trace-row"><dt>Login terakhir</dt><dd>{account.lastLogin ?? "-"}</dd></div>
              </dl>
            ) : (
              <p className="trace-note">Informasi akun belum dapat dimuat.</p>
            )}
          </article>
        </>
      )}
    </section>
  );
}
