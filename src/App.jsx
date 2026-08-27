import React, { useState, useEffect, useRef } from 'react';

/* ---------------- THEME ---------------- */
const T = {
  bg: "#0A0E13",
  surface: "#12171F",
  surface2: "#1A2029",
  border: "#232B36",
  hi: "#EAF0F6",
  mid: "#9AA6B4",
  low: "#616D7C",
  accent: "#6C7CE8",
  green: "#4FBE8C",
  red: "#E2635C",
  amber: "#D9A24B",
  blue: "#5B8DEF",
  gray: "#4A5563",
};

const STORAGE_KEY = "discipline-state-v1"; // storage version 1

function getAccountSizeNum(sizeStr) {
  if (!sizeStr) return 0;
  const clean = String(sizeStr).replace(/[^0-9.]/g, '');
  const parsed = parseFloat(clean);
  return isNaN(parsed) ? 0 : parsed;
}

function migrateState(parsed) {
  if (!parsed) return defaultState();
  if (parsed.accounts && parsed.accounts.length > 0) {
    if (!parsed.currentAccountId) {
      parsed.currentAccountId = parsed.accounts[0].id;
    }
    return parsed;
  }

  const oldConfig = parsed.config || defaultConfig();
  const oldRules = parsed.rules || { evaluacion: defaultRules("ev"), fondeada: defaultRules("fd") };
  const oldDays = parsed.days || {};
  const oldBestStreak = parsed.bestStreak || 0;
  const oldOnboarded = parsed.onboarded !== undefined ? parsed.onboarded : false;

  const defaultAcc = {
    id: "account-1",
    name: oldConfig.accountName || oldConfig.company || "Cuenta Principal",
    config: oldConfig,
    rules: oldRules,
    days: oldDays,
    bestStreak: oldBestStreak,
  };

  return {
    onboarded: oldOnboarded,
    currentAccountId: "account-1",
    accounts: [defaultAcc],
  };
}

function ensureCategories(rules, phase) {
  if (!rules) return [];
  return rules.map((r, i) => {
    if (r.category) return r;
    // Guess category based on text content
    let category = "pre";
    const text = (r.text || "").toLowerCase();
    if (text.includes("reversal") || text.includes("sweep") || text.includes("mss") || text.includes("1:2")) {
      category = "reversal";
    } else if (text.includes("continuación") || text.includes("rango") || text.includes("retroceso")) {
      category = "continuation";
    } else if (text.includes("aceleración") || text.includes("protección") || text.includes("límite diario") || text.includes("regla maestra") || text.includes("pérdida diaria") || text.includes("límite de pérdida")) {
      category = "post";
    } else if (i >= 11) {
      category = "post";
    }
    return { ...r, category };
  });
}

function defaultRules(phase) {
  return [
    { id: `${phase}-1`, text: "¿Sesgo HTF claro? (si no es claro, no se opera)", active: true, category: "pre" },
    { id: `${phase}-2`, text: "¿Definiste el Draw on Liquidity (DOL)? (saber hacia dónde es atraído el precio)", active: true, category: "pre" },
    { id: `${phase}-4`, text: "¿Sweep de liquidez limpio en 15M?", active: true, category: "reversal" },
    { id: `${phase}-5`, text: "¿Confirmación estructural (MSS) en 5M o 1M con displacement fuerte?", active: true, category: "reversal" },
    { id: `${phase}-6`, text: "¿RR mínimo obligatorio de 1:2?", active: true, category: "reversal" },
    { id: `${phase}-7`, text: "¿Evitaste entrar porque el mercado estaba en rango?", active: true, category: "continuation" },
    { id: `${phase}-8`, text: "¿Retroceso profundo del impulso (mínimo 50%, ideal 62%-79%)?", active: true, category: "continuation" },
    { id: `${phase}-12`, text: "¿Gestión de Riesgo: aplicaste Ciclo de Aceleración (% sobre balance) o de Protección (escalón anterior)?", active: true, category: "post" },
    { id: `${phase}-13`, text: "¿Límite de Pérdida Diaria: máximo 1 trade con apagado obligatorio de la plataforma?", active: true, category: "post" },
    { id: `${phase}-14`, text: "¿Regla Maestra: no hay trade si falta una sola pieza del sistema?", active: true, category: "post" },
  ];
}

function defaultConfig() {
  return {
    duration: 30,
    accountName: "",
    company: "",
    accountSize: "",
    marketType: "CFD",
    phase: "evaluacion",
    currentDay: 1,
    fundedSinceDay: null,
    resultUnit: "both",
    appName: "30 Days of Discipline",
  };
}

function defaultState() {
  return {
    onboarded: false,
    currentAccountId: null,
    accounts: [],
  };
}

/* ---------------- persistence (localStorage) ---------------- */
function useAppState() {
  const [state, setState] = useState(null);
  const loaded = useRef(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.rules) {
          if (parsed.rules.evaluacion) {
            parsed.rules.evaluacion = ensureCategories(parsed.rules.evaluacion, "ev");
          }
          if (parsed.rules.fondeada) {
            parsed.rules.fondeada = ensureCategories(parsed.rules.fondeada, "fd");
          }
        }
        setState(migrateState(parsed));
      } else {
        setState(defaultState());
      }
    } catch {
      setState(defaultState());
    }
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current || state === null) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }, [state]);

  return [state, setState];
}

/* ---------------- derived stats ---------------- */
function computeStats(state) {
  const { config, days } = state;
  let disciplined = 0, failed = 0, noTrade = 0;
  let pnlUsd = 0, pnlPct = 0;
  let curStreak = 0, bestStreak = 0;
  const ruleFailCount = {};
  const models = { "Modelo 1: Reversal": 0, "Modelo 2: Continuación": 0, "Trade Fuera de Sistema / Indisciplina": 0 };

  for (let d = 1; d <= config.duration; d++) {
    const rec = days[d];
    if (!rec) continue;
    if (rec.status === "disciplined") {
      disciplined++;
      curStreak++;
      bestStreak = Math.max(bestStreak, curStreak);
    } else if (rec.status === "failed") {
      failed++;
      curStreak = 0;
      (rec.answers || []).forEach(a => {
        if (!a.ok) ruleFailCount[a.text] = (ruleFailCount[a.text] || 0) + 1;
      });
    } else if (rec.status === "no-trade") {
      noTrade++;
    }
    if (rec.traded && rec.model) {
      models[rec.model] = (models[rec.model] || 0) + 1;
    }
    if (rec.result) {
      if (typeof rec.result.usd === "number") pnlUsd += rec.result.usd;
      if (typeof rec.result.pct === "number") pnlPct += rec.result.pct;
    }
  }

  const operated = disciplined + failed;
  const disciplinePct = operated > 0 ? Math.round((disciplined / operated) * 100) : 0;
  const topRuleFails = Object.entries(ruleFailCount).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const registeredDays = Object.keys(days).length;

  return {
    disciplined,
    failed,
    noTrade,
    operated,
    pnlUsd,
    pnlPct,
    curStreak,
    bestStreak: Math.max(bestStreak, state.bestStreak || 0),
    disciplinePct,
    topRuleFails,
    registeredDays,
    models,
  };
}

/* ---------------- UI atoms ---------------- */
function Card({ children, style, className = "" }) {
  return (
    <div
      className={`rounded-2xl p-4 ${className}`}
      style={{ background: T.surface, border: `1px solid ${T.border}`, ...style }}
    >
      {children}
    </div>
  );
}

function Badge({ children, color = T.mid, bg = T.surface2 }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold tracking-wide"
      style={{ color, background: bg, border: `1px solid ${color}33` }}
    >
      {children}
    </span>
  );
}

function BigButton({ children, onClick, tone = "accent", disabled, className = "" }) {
  const bg = tone === "accent" ? T.accent : tone === "danger" ? T.red : T.surface2;
  const txt = tone === "ghost" ? T.hi : "#0A0E13";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full rounded-2xl py-4 text-base font-semibold active:scale-[0.98] transition-transform cursor-pointer ${className}`}
      style={{
        background: tone === "ghost" ? "transparent" : bg,
        color: tone === "ghost" ? T.hi : txt,
        border: tone === "ghost" ? `1px solid ${T.border}` : "none",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {children}
    </button>
  );
}

function CircleProgress({ pct, size = 148, stroke = 12 }) {
  const r = (size - stroke) / 2,
    c = 2 * Math.PI * r,
    offset = c - (pct / 100) * c;
  return (
    <svg width={size} height={size} className="-rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} stroke={T.surface2} strokeWidth={stroke} fill="none" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        stroke={T.accent}
        strokeWidth={stroke}
        fill="none"
        strokeDasharray={c}
        strokeDashoffset={offset}
        strokeLinecap="round"
        style={{ transition: "stroke-dashoffset 0.6s ease" }}
      />
    </svg>
  );
}

function statusMeta(status) {
  switch (status) {
    case "disciplined":
      return { emoji: "🟢", color: T.green, label: "Disciplinado" };
    case "failed":
      return { emoji: "🔴", color: T.red, label: "Fallido" };
    case "no-trade":
      return { emoji: "⚪", color: T.amber, label: "Sin operar" };
    default:
      return { emoji: "🔵", color: T.gray, label: "Pendiente" };
  }
}

/* ================= ONBOARDING ================= */
function Onboarding({ onFinish, initial }) {
  const [duration, setDuration] = useState(initial?.duration || 30);
  const [accountName, setAccountName] = useState(initial?.accountName || "");
  const [company, setCompany] = useState(initial?.company || "");
  const [accountSize, setAccountSize] = useState(initial?.accountSize || "");
  const [marketType, setMarketType] = useState(initial?.marketType || "CFD");
  const [showAccount, setShowAccount] = useState(!!initial?.accountName);

  return (
    <div className="min-h-screen flex flex-col px-5 py-8" style={{ background: T.bg, color: T.hi }}>
      <div className="flex-1 flex flex-col justify-center max-w-md w-full mx-auto">
        <p className="text-xs tracking-widest font-semibold mb-2" style={{ color: T.accent }}>
          NUEVO RETO
        </p>
        <h1 className="text-2xl font-bold mb-1">Configura tu reto</h1>
        <p className="text-sm mb-8" style={{ color: T.mid }}>
          30 días. Una estrategia. Cero excusas.
        </p>

        <Card className="mb-4">
          <label className="text-xs font-semibold" style={{ color: T.mid }}>
            DURACIÓN
          </label>
          <div className="flex items-center justify-between mt-3">
            <button
              onClick={() => setDuration(d => Math.max(5, d - 1))}
              className="w-11 h-11 rounded-full flex items-center justify-center text-lg cursor-pointer"
              style={{ background: T.surface2 }}
            >
              −
            </button>
            <div className="text-3xl font-bold tabular-nums">
              {duration} <span className="text-base font-medium" style={{ color: T.mid }}>días</span>
            </div>
            <button
              onClick={() => setDuration(d => Math.min(90, d + 1))}
              className="w-11 h-11 rounded-full flex items-center justify-center text-lg cursor-pointer"
              style={{ background: T.surface2 }}
            >
              +
            </button>
          </div>
        </Card>

        <Card className="mb-4">
          <button
            className="w-full flex items-center justify-between cursor-pointer"
            onClick={() => setShowAccount(s => !s)}
          >
            <div className="text-left">
              <div className="text-sm font-semibold">Cuenta del reto</div>
              <div className="text-xs" style={{ color: T.low }}>
                Opcional — el reto funciona igual sin esto
              </div>
            </div>
            <span
              style={{
                color: T.mid,
                transform: showAccount ? "rotate(90deg)" : "none",
                display: "inline-block",
                transition: "transform .2s",
              }}
            >
              ›
            </span>
          </button>
          {showAccount && (
            <div className="mt-4 space-y-3">
              <input
                value={accountName}
                onChange={e => setAccountName(e.target.value)}
                placeholder="Nombre de la cuenta (ej. 5K Challenge)"
                className="w-full rounded-xl px-3 py-3 text-sm outline-none"
                style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
              />
              <input
                value={company}
                onChange={e => setCompany(e.target.value)}
                placeholder="Empresa / prop firm"
                className="w-full rounded-xl px-3 py-3 text-sm outline-none"
                style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
              />
              <input
                value={accountSize}
                onChange={e => setAccountSize(e.target.value)}
                placeholder="Tamaño de cuenta (ej. $5,000)"
                className="w-full rounded-xl px-3 py-3 text-sm outline-none"
                style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
              />
              <div className="flex gap-2">
                {["CFD", "Futuros", "Otro"].map(t => (
                  <button
                    key={t}
                    onClick={() => setMarketType(t)}
                    className="flex-1 rounded-xl py-2.5 text-sm font-medium cursor-pointer"
                    style={{
                      background: marketType === t ? T.accent : T.surface2,
                      color: marketType === t ? "#0A0E13" : T.mid,
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
        </Card>

        <BigButton
          onClick={() =>
            onFinish({
              duration: Number(duration),
              accountName,
              company,
              accountSize,
              marketType,
            })
          }
        >
          Comenzar reto
        </BigButton>
      </div>
    </div>
  );
}

/* ================= DAILY REGISTER WIZARD ================= */
function getRulesForModel(model, activeRules) {
  if (model === "Trade Fuera de Sistema / Indisciplina") {
    return [];
  }

  const rulesList = activeRules || [];
  
  const preRules = rulesList.filter(r => r.category === "pre" || (!r.category && r.active));
  const reversalRules = rulesList.filter(r => r.category === "reversal");
  const continuationRules = rulesList.filter(r => r.category === "continuation");
  const postRules = rulesList.filter(r => r.category === "post");

  if (model === "Modelo 1: Reversal") {
    return [
      ...preRules,
      ...reversalRules,
      ...postRules,
    ];
  } else if (model === "Modelo 2: Continuación") {
    return [
      ...preRules,
      ...continuationRules,
      ...postRules,
    ];
  }

  // Fallback for custom or general
  return [
    ...preRules,
    ...postRules,
  ];
}

function RegisterWizard({ dayNumber, phase, activeRules, resultUnit, accountSize, existing, onCancel, onSave }) {
  const isEditing = !!existing;
  const accountSizeNum = getAccountSizeNum(accountSize);

  // Edit Mode state
  const [editTraded, setEditTraded] = useState(existing ? existing.traded : true);
  const [editMotive, setEditMotive] = useState(existing?.motive || "No hubo escenario o faltaba alguna pieza del sistema");
  const [editResultType, setEditResultType] = useState(existing?.result?.type || "gain");
  const [editUsd, setEditUsd] = useState(existing?.result?.usd != null ? String(Math.abs(existing.result.usd)) : "");
  const [editPct, setEditPct] = useState(existing?.result?.pct != null ? String(Math.abs(existing.result.pct)) : "");
  const [editModel, setEditModel] = useState(existing?.model || "Modelo 1: Reversal");
  const [editIndisciplineReasons, setEditIndisciplineReasons] = useState(existing?.indisciplineReasons || []);
  const [editAnswers, setEditAnswers] = useState(() => {
    if (existing && existing.answers && existing.answers.length > 0) {
      return existing.answers;
    }
    const initialModel = existing?.model || "Modelo 1: Reversal";
    return getRulesForModel(initialModel, activeRules).map(r => ({ text: r.text, ok: true }));
  });

  // Standard Wizard state
  const [step, setStep] = useState("ask");
  const [motive, setMotive] = useState(existing?.motive || "");
  const [qIndex, setQIndex] = useState(0);
  const [selectedModel, setSelectedModel] = useState(existing?.model || "Modelo 1: Reversal");
  const [selectedIndiscipline, setSelectedIndiscipline] = useState(existing?.indisciplineReasons || []);
  
  const currentRules = getRulesForModel(selectedModel, activeRules);
  const totalQ = currentRules.length;
  const [answers, setAnswers] = useState(() => {
    if (existing && existing.answers) {
      return existing.answers.map(a => a.ok);
    }
    return [];
  });

  const [resultType, setResultType] = useState(existing?.result?.type || null);
  const [usd, setUsd] = useState(existing?.result?.usd != null ? String(Math.abs(existing.result.usd)) : "");
  const [pct, setPct] = useState(existing?.result?.pct != null ? String(Math.abs(existing.result.pct)) : "");

  function handleUsdChange(val) {
    setUsd(val);
    const num = parseFloat(val);
    if (!isNaN(num) && accountSizeNum > 0) {
      const calculatedPct = (num / accountSizeNum) * 100;
      setPct(String(Math.round(calculatedPct * 1000) / 1000));
    } else if (val === "") {
      setPct("");
    }
  }

  function handlePctChange(val) {
    setPct(val);
    const num = parseFloat(val);
    if (!isNaN(num) && accountSizeNum > 0) {
      const calculatedUsd = (num / 100) * accountSizeNum;
      setUsd(String(Math.round(calculatedUsd * 100) / 100));
    } else if (val === "") {
      setUsd("");
    }
  }

  function handleEditUsdChange(val) {
    setEditUsd(val);
    const num = parseFloat(val);
    if (!isNaN(num) && accountSizeNum > 0) {
      const calculatedPct = (num / accountSizeNum) * 100;
      setEditPct(String(Math.round(calculatedPct * 1000) / 1000));
    } else if (val === "") {
      setEditPct("");
    }
  }

  function handleEditPctChange(val) {
    setEditPct(val);
    const num = parseFloat(val);
    if (!isNaN(num) && accountSizeNum > 0) {
      const calculatedUsd = (num / 100) * accountSizeNum;
      setEditUsd(String(Math.round(calculatedUsd * 100) / 100));
    } else if (val === "") {
      setEditUsd("");
    }
  }

  function answerCurrent(ok) {
    const next = [...answers];
    next[qIndex] = ok;
    setAnswers(next);
    if (qIndex < totalQ - 1) setQIndex(qIndex + 1);
    else setStep("result");
  }

  function back() {
    if (step === "motive") setStep("ask");
    else if (step === "model-select") setStep("ask");
    else if (step === "indiscipline-select") setStep("model-select");
    else if (step === "q") {
      if (qIndex === 0) setStep("model-select");
      else setQIndex(qIndex - 1);
    } else if (step === "result") {
      if (selectedModel === "Trade Fuera de Sistema / Indisciplina") {
        setStep("indiscipline-select");
      } else {
        setStep("q");
        setQIndex(totalQ - 1);
      }
    } else if (step === "summary") setStep("result");
  }

  function finalizeNoTrade() {
    onSave({
      day: dayNumber,
      phase,
      traded: false,
      motive: motive || null,
      answers: [],
      rulesTotal: 0,
      rulesOk: 0,
      status: "no-trade",
      result: null,
    });
  }

  function finalizeTraded() {
    const isIndiscipline = selectedModel === "Trade Fuera de Sistema / Indisciplina";
    const rulesOk = isIndiscipline ? 0 : answers.filter(Boolean).length;
    const rulesTotalValue = isIndiscipline ? 0 : totalQ;
    const status = isIndiscipline ? "failed" : (totalQ === 0 || rulesOk === totalQ ? "disciplined" : "failed");
    const sign = resultType === "loss" ? -1 : resultType === "be" ? 0 : 1;
    const result = resultType
      ? {
          type: resultType,
          usd: resultUnit !== "pct" && usd !== "" ? parseFloat(usd) * sign : null,
          pct: resultUnit !== "usd" && pct !== "" ? parseFloat(pct) * sign : null,
        }
      : null;
    onSave({
      day: dayNumber,
      phase,
      traded: true,
      motive: isIndiscipline ? `Indisciplina: ${selectedIndiscipline.join(", ")}` : null,
      indisciplineReasons: isIndiscipline ? selectedIndiscipline : null,
      answers: isIndiscipline ? [] : currentRules.map((r, i) => ({ text: r.text, ok: !!answers[i] })),
      rulesTotal: rulesTotalValue,
      rulesOk,
      status,
      result,
      model: selectedModel,
    });
  }

  // If in Edit Mode, render single-screen editor instead of step-by-step wizard
  if (isEditing) {
    const isIndisciplineEdit = editModel === "Trade Fuera de Sistema / Indisciplina";
    const editRulesOk = isIndisciplineEdit ? 0 : editAnswers.filter(a => a.ok).length;
    const editTotalQ = isIndisciplineEdit ? 0 : editAnswers.length;
    const editDisciplined = isIndisciplineEdit ? false : (editTotalQ === 0 || editRulesOk === editTotalQ);

    function changeEditModel(mName) {
      setEditModel(mName);
      if (mName === "Trade Fuera de Sistema / Indisciplina") {
        setEditAnswers([]);
      } else {
        const newRules = getRulesForModel(mName, activeRules);
        const nextAnswers = newRules.map(r => {
          const match = editAnswers.find(a => a.text === r.text);
          return { text: r.text, ok: match ? match.ok : true };
        });
        setEditAnswers(nextAnswers);
      }
    }

    function handleToggleTraded(isTraded) {
      setEditTraded(isTraded);
      if (isTraded && editAnswers.length === 0 && editModel !== "Trade Fuera de Sistema / Indisciplina") {
        const newRules = getRulesForModel(editModel, activeRules);
        setEditAnswers(newRules.map(r => ({ text: r.text, ok: true })));
      }
    }

    function handleSaveEdit() {
      if (editTraded) {
        const isIndiscipline = editModel === "Trade Fuera de Sistema / Indisciplina";
        const rulesOk = isIndiscipline ? 0 : editAnswers.filter(a => a.ok).length;
        const rulesTotalValue = isIndiscipline ? 0 : editTotalQ;
        const status = isIndiscipline ? "failed" : (editTotalQ === 0 || rulesOk === editTotalQ ? "disciplined" : "failed");
        const sign = editResultType === "loss" ? -1 : editResultType === "be" ? 0 : 1;
        const result = editResultType
          ? {
              type: editResultType,
              usd: resultUnit !== "pct" && editUsd !== "" ? parseFloat(editUsd) * sign : null,
              pct: resultUnit !== "usd" && editPct !== "" ? parseFloat(editPct) * sign : null,
            }
          : null;

        onSave({
          day: dayNumber,
          phase,
          traded: true,
          motive: isIndiscipline ? `Indisciplina: ${editIndisciplineReasons.join(", ")}` : null,
          indisciplineReasons: isIndiscipline ? editIndisciplineReasons : null,
          answers: isIndiscipline ? [] : editAnswers,
          rulesTotal: rulesTotalValue,
          rulesOk,
          status,
          result,
          model: editModel,
        });
      } else {
        onSave({
          day: dayNumber,
          phase,
          traded: false,
          motive: editMotive || null,
          answers: [],
          rulesTotal: 0,
          rulesOk: 0,
          status: "no-trade",
          result: null,
        });
      }
    }

    return (
      <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto pb-8" style={{ background: T.bg, color: T.hi }}>
        <div className="flex items-center justify-between px-4 pt-5 pb-3 shrink-0">
          <button
            onClick={onCancel}
            className="w-9 h-9 flex items-center justify-center rounded-full text-lg cursor-pointer"
            style={{ background: T.surface2 }}
          >
            ✕
          </button>
          <div className="text-sm font-bold">
            Editar Registro · Día {dayNumber}
          </div>
          <button
            onClick={handleSaveEdit}
            className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
            style={{ background: T.accent, color: "#0A0E13" }}
          >
            Guardar
          </button>
        </div>

        <div className="flex-1 px-5 space-y-5 max-w-md w-full mx-auto mt-2">
          {/* Traded Toggle */}
          <Card>
            <label className="text-xs font-semibold block mb-2" style={{ color: T.mid }}>
              ¿OPERASTE ESTE DÍA?
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleToggleTraded(true)}
                className="flex-1 rounded-xl py-3 text-sm font-medium cursor-pointer border transition-colors"
                style={{
                  background: editTraded ? `${T.accent}15` : T.surface2,
                  borderColor: editTraded ? T.accent : T.border,
                  color: editTraded ? T.accent : T.mid,
                }}
              >
                Sí, operé
              </button>
              <button
                type="button"
                onClick={() => handleToggleTraded(false)}
                className="flex-1 rounded-xl py-3 text-sm font-medium cursor-pointer border transition-colors"
                style={{
                  background: !editTraded ? `${T.amber}15` : T.surface2,
                  borderColor: !editTraded ? T.amber : T.border,
                  color: !editTraded ? T.amber : T.mid,
                }}
              >
                No operé
              </button>
            </div>
          </Card>

          {editTraded ? (
            <>
              {/* Rules List / Indiscipline Reasons selection */}
              {editModel === "Trade Fuera de Sistema / Indisciplina" ? (
                <Card>
                  <label className="text-xs font-semibold block mb-3" style={{ color: T.red }}>
                    DESENCADENANTES DE INDISCIPLINA (Selecciona uno o más)
                  </label>
                  <div className="grid grid-cols-1 gap-2 text-left">
                    {[
                      "FOMO (Fear of Missing Out)",
                      "Revenge Trading (Revancha)",
                      "Overtrading (Sobreoperar)",
                      "Sobre-lotaje / Riesgo Excesivo",
                      "Operar sin Setup (Gambling / Corazonada)",
                      "Operar fuera de horario"
                    ].map(reason => {
                      const active = editIndisciplineReasons.includes(reason);
                      return (
                        <button
                          key={reason}
                          type="button"
                          onClick={() => {
                            if (active) {
                              setEditIndisciplineReasons(editIndisciplineReasons.filter(r => r !== reason));
                            } else {
                              setEditIndisciplineReasons([...editIndisciplineReasons, reason]);
                            }
                          }}
                          className="rounded-xl px-4 py-3 text-sm text-left cursor-pointer transition-all border"
                          style={{
                            background: active ? `${T.red}15` : T.surface2,
                            borderColor: active ? T.red : T.border,
                            color: active ? T.red : T.hi,
                          }}
                        >
                          {reason}
                        </button>
                      );
                    })}
                  </div>
                </Card>
              ) : (
                editTotalQ > 0 && (
                  <Card>
                    <div className="flex items-center justify-between mb-3">
                      <label className="text-xs font-semibold" style={{ color: T.mid }}>
                        CUMPLIMIENTO DE REGLAS
                      </label>
                      <span className="text-xs font-semibold" style={{ color: editDisciplined ? T.green : T.red }}>
                        {editRulesOk} / {editTotalQ} cumplidas
                      </span>
                    </div>
                    <div className="space-y-3">
                      {editAnswers.map((ans, idx) => (
                        <div key={idx} className="flex items-start justify-between gap-3 py-2 border-b border-dashed" style={{ borderColor: T.border }}>
                          <span className="text-sm flex-1 leading-snug" style={{ color: ans.ok ? T.hi : T.mid }}>
                            {ans.text}
                          </span>
                          <div className="flex rounded-lg overflow-hidden shrink-0" style={{ border: `1px solid ${T.border}` }}>
                            <button
                              type="button"
                              onClick={() => {
                                const next = [...editAnswers];
                                next[idx] = { ...next[idx], ok: true };
                                setEditAnswers(next);
                              }}
                              className="px-3 py-1.5 text-xs font-semibold cursor-pointer"
                              style={{
                                background: ans.ok ? T.green : "transparent",
                                color: ans.ok ? "#0A0E13" : T.mid,
                              }}
                            >
                              Sí
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const next = [...editAnswers];
                                next[idx] = { ...next[idx], ok: false };
                                setEditAnswers(next);
                              }}
                              className="px-3 py-1.5 text-xs font-semibold cursor-pointer"
                              style={{
                                background: !ans.ok ? T.red : "transparent",
                                color: !ans.ok ? "#0A0E13" : T.mid,
                              }}
                            >
                              No
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Card>
                )
              )}

              {/* Financial Outcome */}
              <Card>
                <label className="text-xs font-semibold block mb-3" style={{ color: T.mid }}>
                  RESULTADO FINANCIERO
                </label>
                <div className="grid grid-cols-3 gap-2 mb-4">
                  {[
                    { k: "gain", l: "Ganancia", c: T.green },
                    { k: "be", l: "Break Even", c: T.blue },
                    { k: "loss", l: "Pérdida", c: T.red },
                  ].map(o => (
                    <button
                      key={o.k}
                      type="button"
                      onClick={() => setEditResultType(o.k)}
                      className="rounded-xl py-3 text-xs font-semibold cursor-pointer transition-colors"
                      style={{
                        background: editResultType === o.k ? `${o.c}22` : T.surface2,
                        border: `1px solid ${editResultType === o.k ? o.c : T.border}`,
                        color: editResultType === o.k ? o.c : T.mid,
                      }}
                    >
                      {o.l}
                    </button>
                  ))}
                </div>

                {editResultType && editResultType !== "be" && (
                  <div className="space-y-3 text-left">
                    {resultUnit !== "pct" && (
                      <div>
                        <label className="text-xs" style={{ color: T.mid }}>
                          Monto (USD)
                        </label>
                        <input
                          value={editUsd}
                          onChange={e => handleEditUsdChange(e.target.value)}
                          inputMode="decimal"
                          placeholder="70"
                          className="w-full rounded-xl px-3 py-3 text-sm outline-none mt-1"
                          style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
                        />
                      </div>
                    )}
                    {resultUnit !== "usd" && (
                      <div>
                        <label className="text-xs" style={{ color: T.mid }}>
                          Porcentaje (%)
                        </label>
                        <input
                          value={editPct}
                          onChange={e => handleEditPctChange(e.target.value)}
                          inputMode="decimal"
                          placeholder="1.4"
                          className="w-full rounded-xl px-3 py-3 text-sm outline-none mt-1"
                          style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </Card>

              {/* Model Selector in Edit Mode */}
              <Card>
                <label className="text-xs font-semibold block mb-2.5" style={{ color: T.mid }}>
                  MODELO OPERADO
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    "Modelo 1: Reversal",
                    "Modelo 2: Continuación",
                    "Trade Fuera de Sistema / Indisciplina",
                  ].map(mName => (
                    <button
                      key={mName}
                      type="button"
                      onClick={() => changeEditModel(mName)}
                      className="rounded-xl py-3 text-[10px] font-bold cursor-pointer transition-colors"
                      style={{
                        background: editModel === mName ? `${T.accent}22` : T.surface2,
                        border: `1px solid ${editModel === mName ? T.accent : T.border}`,
                        color: editModel === mName ? T.accent : T.mid,
                      }}
                    >
                      {mName === "Trade Fuera de Sistema / Indisciplina" ? "Fuera de Sistema" : (mName.split(":")[1]?.trim() || mName)}
                    </button>
                  ))}
                </div>
              </Card>
            </>
          ) : (
            /* Non-traded Motive */
            <Card>
              <label className="text-xs font-semibold block mb-3" style={{ color: T.mid }}>
                PROTOCOLO DE CANCELACIÓN COMPLETADO
              </label>
              <div className="grid grid-cols-1 gap-2 text-left">
                {[
                  "NY abrió sin expansión en 15-30 minutos",
                  "El S&P contradice al NASDAQ (SMT Divergence)",
                  "Fatiga, emoción elevada o noticias de alto impacto",
                  "No hubo escenario o faltaba alguna pieza del sistema",
                  "Otro motivo / Día libre"
                ].map(m => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setEditMotive(m)}
                    className="rounded-xl px-4 py-3 text-sm text-left cursor-pointer transition-all"
                    style={{
                      background: editMotive === m ? `${T.amber}22` : T.surface2,
                      border: `1px solid ${editMotive === m ? T.amber : T.border}`,
                      color: editMotive === m ? T.amber : T.hi,
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </Card>
          )}

          {/* Status Message */}
          <Card className="text-center">
            <span className="text-sm font-semibold" style={{ color: editTraded ? (editDisciplined ? T.green : T.red) : T.amber }}>
              {editTraded
                ? editDisciplined
                  ? "✓ Guardarás este día como DISCIPLINADO"
                  : "✗ Guardarás este día como FALLIDO (Tienes reglas incumplidas)"
                : "⚪ Guardarás este día como SIN OPERAR"}
            </span>
          </Card>

          <BigButton onClick={handleSaveEdit}>
            Confirmar y Guardar Cambios
          </BigButton>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: T.bg, color: T.hi }}>
      <div className="flex items-center justify-between px-4 pt-5 pb-3">
        <button
          onClick={step === "ask" ? onCancel : back}
          className="w-9 h-9 flex items-center justify-center rounded-full text-lg cursor-pointer"
          style={{ background: T.surface2 }}
        >
          {step === "ask" ? "✕" : "←"}
        </button>
        <div className="text-xs font-semibold" style={{ color: T.mid }}>
          Día {dayNumber}
        </div>
        <div className="w-9 h-9" />
      </div>

      {step === "q" && (
        <div className="px-5 pb-2">
          <div className="flex items-center justify-between text-xs mb-1.5" style={{ color: T.mid }}>
            <span>
              {qIndex + 1} / {totalQ}
            </span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: T.surface2 }}>
            <div
              className="h-full rounded-full"
              style={{
                width: `${((qIndex + 1) / totalQ) * 100}%`,
                background: T.accent,
                transition: "width .25s ease",
              }}
            />
          </div>
        </div>
      )}

      <div className="flex-1 flex flex-col items-center justify-center px-6">
        {step === "ask" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-8">¿Operaste hoy?</h2>
            <div className="space-y-3">
              <BigButton
                onClick={() => {
                  setStep("model-select");
                }}
              >
                Sí, operé
              </BigButton>
              <BigButton tone="ghost" onClick={() => {
                setStep("motive");
                setMotive("No hubo escenario o faltaba alguna pieza del sistema");
              }}>
                No operé
              </BigButton>
            </div>
          </div>
        )}

        {step === "model-select" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-2">Selecciona tu modelo</h2>
            <p className="text-sm mb-6" style={{ color: T.mid }}>
              Se filtrarán las reglas correspondientes a este escenario.
            </p>
            <div className="grid grid-cols-1 gap-3 mb-8 text-left">
              {[
                { id: "Modelo 1: Reversal", name: "Modelo 1: Reversal", desc: "Sweep limpio 15M + MSS en 5M/1M + displacement" },
                { id: "Modelo 2: Continuación", name: "Modelo 2: Continuación", desc: "No rango + retroceso profundo 50%-79%" },
                { id: "Trade Fuera de Sistema / Indisciplina", name: "Trade Fuera de Sistema / Indisciplina", desc: "Operación por FOMO, revancha, sin setup o indisciplinada" },
              ].map(m => (
                <button
                  key={m.id}
                  onClick={() => {
                    setSelectedModel(m.id);
                    if (m.id === "Trade Fuera de Sistema / Indisciplina") {
                      setSelectedIndiscipline([]);
                      setStep("indiscipline-select");
                    } else {
                      setAnswers([]);
                      setQIndex(0);
                      setStep("q");
                    }
                  }}
                  className="rounded-xl px-4 py-3.5 text-left cursor-pointer border transition-all"
                  style={{
                    background: selectedModel === m.id ? `${T.accent}15` : T.surface2,
                    borderColor: selectedModel === m.id ? T.accent : T.border,
                  }}
                >
                  <div className="font-bold text-sm" style={{ color: selectedModel === m.id ? T.accent : T.hi }}>{m.name}</div>
                  <div className="text-xs mt-0.5" style={{ color: T.mid }}>{m.desc}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {step === "indiscipline-select" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-2" style={{ color: T.red }}>Desencadenantes de Indisciplina</h2>
            <p className="text-sm mb-6" style={{ color: T.mid }}>
              Selecciona uno o varios motivos por los que tomaste este trade fuera de tu sistema de reglas.
            </p>
            <div className="grid grid-cols-1 gap-2 mb-6 text-left max-h-[45vh] overflow-y-auto pr-1">
              {[
                "FOMO (Fear of Missing Out)",
                "Revenge Trading (Revancha)",
                "Overtrading (Sobreoperar)",
                "Sobre-lotaje / Riesgo Excesivo",
                "Operar sin Setup (Gambling / Corazonada)",
                "Operar fuera de horario"
              ].map(reason => {
                const active = selectedIndiscipline.includes(reason);
                return (
                  <button
                    key={reason}
                    onClick={() => {
                      if (active) {
                        setSelectedIndiscipline(selectedIndiscipline.filter(r => r !== reason));
                      } else {
                        setSelectedIndiscipline([...selectedIndiscipline, reason]);
                      }
                    }}
                    className="rounded-xl px-4 py-3 text-sm text-left cursor-pointer transition-all border"
                    style={{
                      background: active ? `${T.red}15` : T.surface2,
                      borderColor: active ? T.red : T.border,
                      color: active ? T.red : T.hi,
                    }}
                  >
                    {reason}
                  </button>
                );
              })}
            </div>
            <BigButton
              disabled={selectedIndiscipline.length === 0}
              onClick={() => setStep("result")}
            >
              Continuar
            </BigButton>
          </div>
        )}

        {step === "motive" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-2">Protocolo de Cancelación</h2>
            <p className="text-sm mb-6" style={{ color: T.mid }}>
              Selecciona cuál protocolo de cancelación completaste.
            </p>
            <div className="grid grid-cols-1 gap-2 mb-8 text-left">
              {[
                "NY abrió sin expansión en 15-30 minutos",
                "El S&P contradice al NASDAQ (SMT Divergence)",
                "Fatiga, emoción elevada o noticias de alto impacto",
                "No hubo escenario o faltaba alguna pieza del sistema",
                "Otro motivo / Día libre"
              ].map(m => (
                <button
                  key={m}
                  onClick={() => setMotive(m)}
                  className="rounded-xl px-4 py-3 text-sm text-left cursor-pointer transition-all"
                  style={{
                    background: motive === m ? `${T.amber}22` : T.surface2,
                    border: `1px solid ${motive === m ? T.amber : T.border}`,
                    color: motive === m ? T.amber : T.hi,
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
            <BigButton onClick={finalizeNoTrade}>Guardar día</BigButton>
          </div>
        )}

        {step === "q" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-10 leading-snug">{currentRules[qIndex]?.text}</h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => answerCurrent(true)}
                className="rounded-2xl py-6 font-semibold text-lg active:scale-[0.97] transition-transform cursor-pointer"
                style={{ background: `${T.green}1F`, border: `1px solid ${T.green}`, color: T.green }}
              >
                Sí
              </button>
              <button
                onClick={() => answerCurrent(false)}
                className="rounded-2xl py-6 font-semibold text-lg active:scale-[0.97] transition-transform cursor-pointer"
                style={{ background: `${T.red}1F`, border: `1px solid ${T.red}`, color: T.red }}
              >
                No
              </button>
            </div>
          </div>
        )}

        {step === "result" && (
          <div className="w-full max-w-sm text-center">
            <h2 className="text-xl font-bold mb-6">Resultado del día</h2>
            <div className="grid grid-cols-3 gap-2 mb-6">
              {[
                { k: "gain", l: "Ganancia", c: T.green },
                { k: "be", l: "Break Even", c: T.blue },
                { k: "loss", l: "Pérdida", c: T.red },
              ].map(o => (
                <button
                  key={o.k}
                  onClick={() => setResultType(o.k)}
                  className="rounded-xl py-3 text-xs font-semibold cursor-pointer"
                  style={{
                    background: resultType === o.k ? `${o.c}22` : T.surface2,
                    border: `1px solid ${resultType === o.k ? o.c : T.border}`,
                    color: resultType === o.k ? o.c : T.mid,
                  }}
                >
                  {o.l}
                </button>
              ))}
            </div>
            {resultType && resultType !== "be" && (
              <div className="space-y-3 mb-6 text-left">
                {resultUnit !== "pct" && (
                  <div>
                    <label className="text-xs" style={{ color: T.mid }}>
                      Monto (USD)
                    </label>
                    <input
                      value={usd}
                      onChange={e => handleUsdChange(e.target.value)}
                      inputMode="decimal"
                      placeholder="70"
                      className="w-full rounded-xl px-3 py-3 text-sm outline-none mt-1"
                      style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
                    />
                  </div>
                )}
                {resultUnit !== "usd" && (
                  <div>
                    <label className="text-xs" style={{ color: T.mid }}>
                      Porcentaje (%)
                    </label>
                    <input
                      value={pct}
                      onChange={e => handlePctChange(e.target.value)}
                      inputMode="decimal"
                      placeholder="1.4"
                      className="w-full rounded-xl px-3 py-3 text-sm outline-none mt-1"
                      style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
                    />
                  </div>
                )}
              </div>
            )}

            <BigButton disabled={!resultType} onClick={() => setStep("summary")}>
              Continuar
            </BigButton>
          </div>
        )}

        {step === "summary" &&
          (() => {
            const isIndiscipline = selectedModel === "Trade Fuera de Sistema / Indisciplina";
            const rulesOk = isIndiscipline ? 0 : answers.filter(Boolean).length;
            const disciplined = isIndiscipline ? false : (totalQ === 0 || rulesOk === totalQ);
            const firstFailIdx = answers.findIndex(a => !a);
            return (
              <div className="w-full max-w-sm text-center">
                <div className="text-5xl mb-4">{isIndiscipline ? "🚨" : (disciplined ? "🟢" : "🔴")}</div>
                <div className="text-sm font-semibold mb-1" style={{ color: T.mid }}>
                  {isIndiscipline ? "Operación Indisciplinada" : `${rulesOk} / ${totalQ} reglas cumplidas`}
                </div>
                <h2 className="text-xl font-bold mb-4" style={{ color: disciplined ? T.green : T.red }}>
                  {isIndiscipline ? "Fuera de Sistema" : (disciplined ? "Día disciplinado" : "Día fallido")}
                </h2>
                {isIndiscipline ? (
                  <Card className="mb-4 text-left">
                    <div className="text-xs font-semibold mb-1.5" style={{ color: T.red }}>
                      Desencadenantes de Indisciplina
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {selectedIndiscipline.map(reason => (
                        <span key={reason} className="text-xs px-2.5 py-1 rounded-full font-semibold" style={{ background: `${T.red}15`, color: T.red, border: `1px solid ${T.red}30` }}>
                          {reason}
                        </span>
                      ))}
                    </div>
                  </Card>
                ) : (
                  !disciplined && firstFailIdx > -1 && (
                    <Card className="mb-4 text-left">
                      <div className="text-xs font-semibold mb-1" style={{ color: T.mid }}>
                        Regla incumplida
                      </div>
                      <div className="text-sm">{currentRules[firstFailIdx]?.text}</div>
                      <div className="text-xs mt-1" style={{ color: T.red }}>
                        ✗ No
                      </div>
                    </Card>
                  )
                )}
                <p className="text-sm mb-6 leading-relaxed" style={{ color: T.mid }}>
                  {isIndiscipline
                    ? "Tomar trades fuera del sistema daña tu psicología a largo plazo. Registra y aprende."
                    : disciplined
                    ? resultType === "loss"
                      ? "Perder respetando tu plan sigue siendo un día exitoso."
                      : "Cumpliste tu proceso. Eso es lo que cuenta."
                    : "El resultado financiero no cambia el cumplimiento de tu proceso."}
                </p>
                <BigButton onClick={finalizeTraded}>Guardar día</BigButton>
              </div>
            );
          })()}
      </div>
    </div>
  );
}

/* ================= HOME ================= */
function HomeScreen({ state, stats, onRegister, onOpenFunded, onSelectDay, onOpenAccountManager }) {
  const { config } = state;
  const day = Math.min(config.currentDay, config.duration);
  const pct = Math.round(((day - 1) / config.duration) * 100);
  const isComplete = config.currentDay > config.duration;
  const today = state.days[config.currentDay];

  return (
    <div className="px-5 pt-6 pb-4">
      {/* Account Switcher Header */}
      <div className="flex items-center justify-between mb-4 pb-4 border-b" style={{ borderColor: T.border }}>
        <div className="flex items-center gap-2 cursor-pointer" onClick={onOpenAccountManager}>
          <span className="text-xl">💼</span>
          <div>
            <div className="text-[10px] font-bold tracking-wider" style={{ color: T.low }}>CUENTA ACTIVA</div>
            <div className="text-sm font-bold flex items-center gap-1 hover:underline" style={{ color: T.hi }}>
              {config.accountName || config.company || "Cuenta Principal"} <span className="text-[9px]" style={{ color: T.accent }}>▼</span>
            </div>
          </div>
        </div>
        <button
          onClick={onOpenAccountManager}
          className="text-xs px-3 py-1.5 rounded-lg font-semibold cursor-pointer border hover:bg-opacity-80 transition-colors"
          style={{ background: T.surface2, borderColor: T.border, color: T.mid }}
        >
          Cuentas
        </button>
      </div>

      <div className="flex items-center justify-between mb-1">
        <div>
          <h1 className="text-sm font-bold tracking-wide" style={{ color: T.mid }}>
            {config.appName?.toUpperCase()}
          </h1>
          <div className="text-2xl font-bold tabular-nums mt-0.5">
            Día {Math.min(config.currentDay, config.duration)} / {config.duration}
          </div>
        </div>
        {config.phase === "fondeada" ? (
          <Badge color={T.green}>🟢 FONDEADA</Badge>
        ) : (
          <Badge color={T.blue}>🔵 EVALUACIÓN</Badge>
        )}
      </div>
      {config.fundedSinceDay && (
        <p className="text-xs mb-4" style={{ color: T.low }}>
          Fondeada desde el Día {config.fundedSinceDay}
        </p>
      )}

      <div className="flex flex-col items-center my-6">
        <div className="relative flex items-center justify-center">
          <CircleProgress pct={pct} />
          <div className="absolute flex flex-col items-center">
            <span className="text-3xl font-bold tabular-nums">{pct}%</span>
            <span className="text-xs" style={{ color: T.low }}>
              {day - (isComplete ? 0 : 1)} de {config.duration} días
            </span>
          </div>
        </div>
        <div className="w-full max-w-xs mt-5">
          <div className="h-2 rounded-full overflow-hidden" style={{ background: T.surface2 }}>
            <div className="h-full rounded-full" style={{ width: `${pct}%`, background: T.accent }} />
          </div>
          <p className="text-center text-xs mt-1.5" style={{ color: T.low }}>
            {pct}% completado
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 mb-4">
        <Card>
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: T.mid }}>
            🔥 Racha actual
          </div>
          <div className="text-xl font-bold mt-1">{stats.curStreak} días</div>
        </Card>
        <Card>
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: T.mid }}>
            🧠 Disciplina
          </div>
          <div className="text-xl font-bold mt-1">{stats.disciplinePct}%</div>
        </Card>
        <Card>
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: T.mid }}>
            📈 Resultado
          </div>
          <div className="text-xl font-bold mt-1 tabular-nums">
            {stats.pnlUsd !== 0
              ? `${stats.pnlUsd >= 0 ? "+" : ""}$${stats.pnlUsd.toFixed(0)}`
              : `${stats.pnlPct >= 0 ? "+" : ""}${stats.pnlPct.toFixed(1)}%`}
          </div>
        </Card>
        <Card>
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: T.mid }}>
            ✅ Días cumplidos
          </div>
          <div className="text-xl font-bold mt-1">
            {stats.disciplined} / {stats.registeredDays}
          </div>
        </Card>
      </div>

      <Card className="mb-4">
        <div className="text-xs font-semibold mb-3" style={{ color: T.mid }}>
          HOY
        </div>
        {isComplete ? (
          <div className="flex items-center gap-2">
            <span className="text-xl">🏆</span>
            <span className="font-semibold">Reto completado — ve tu resumen</span>
          </div>
        ) : today ? (
          (() => {
            const m = statusMeta(today.status);
            return (
              <div className="flex items-center gap-2">
                <span className="text-xl">{m.emoji}</span>
                <span className="font-semibold" style={{ color: m.color }}>
                  DÍA {m.label.toUpperCase()}
                </span>
              </div>
            );
          })()
        ) : (
          <>
            <p className="text-sm mb-4" style={{ color: T.mid }}>
              Día {config.currentDay} pendiente
            </p>
            <BigButton onClick={onRegister}>Registrar día</BigButton>
          </>
        )}
      </Card>

      {config.phase === "evaluacion" && !isComplete && (
        <button
          onClick={onOpenFunded}
          className="w-full text-center text-xs font-medium py-2 mb-2 cursor-pointer"
          style={{ color: T.mid }}
        >
          ¿Pasaste a fondeada?
        </button>
      )}

      <div className="text-xs font-semibold mb-2 mt-2" style={{ color: T.mid }}>
        ÚLTIMOS DÍAS (Pulsa para ver o editar)
      </div>
      <div className="space-y-2">
        {Object.values(state.days)
          .sort((a, b) => b.day - a.day)
          .slice(0, 4)
          .map(rec => {
            const m = statusMeta(rec.status);
            const v = rec.result ? (rec.result.usd ?? rec.result.pct ?? 0) : 0;
            return (
              <Card key={rec.day} className="!py-3">
                <button
                  type="button"
                  onClick={() => onSelectDay && onSelectDay(rec.day)}
                  className="w-full flex items-center justify-between text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="text-lg">{m.emoji}</span>
                    <div>
                      <div className="text-sm font-semibold">Día {rec.day} · {m.label}</div>
                      <div className="text-xs" style={{ color: T.low }}>
                        {rec.phase === "fondeada" ? "Fondeada" : "Evaluación"}
                        {rec.model ? ` · ${rec.model.split(":")[1]?.trim() || rec.model}` : ""}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    {rec.result ? (
                      <div
                        className="text-sm font-semibold tabular-nums"
                        style={{ color: v >= 0 ? T.green : T.red }}
                      >
                        {rec.result.usd != null
                          ? `${rec.result.usd >= 0 ? "+" : ""}$${rec.result.usd}`
                          : rec.result.pct != null
                          ? `${rec.result.pct >= 0 ? "+" : ""}${rec.result.pct}%`
                          : "—"}
                      </div>
                    ) : (
                      <div className="text-xs" style={{ color: T.low }}>
                        —
                      </div>
                    )}
                    {rec.rulesTotal > 0 && (
                      <div className="text-xs" style={{ color: T.low }}>
                        {rec.rulesOk}/{rec.rulesTotal} reglas
                      </div>
                    )}
                  </div>
                </button>
              </Card>
            );
          })}
        {Object.keys(state.days).length === 0 && (
          <p className="text-sm text-center py-6" style={{ color: T.low }}>
            Todavía no hay días registrados.
          </p>
        )}
      </div>
    </div>
  );
}

/* ================= CALENDAR ================= */
function CalendarScreen({ state, onSelectDay }) {
  const { config, days } = state;
  const cells = [];
  for (let d = 1; d <= config.duration; d++) cells.push(d);

  return (
    <div className="px-5 pt-6 pb-4">
      <h1 className="text-lg font-bold mb-4">Calendario</h1>
      <Card className="mb-5">
        <div className="grid grid-cols-6 gap-2">
          {cells.map(d => {
            const rec = days[d];
            const m = rec ? statusMeta(rec.status) : { color: T.gray };
            const isPending = d === config.currentDay && !rec;
            return (
              <button
                key={d}
                onClick={() => rec && onSelectDay(d)}
                className="aspect-square rounded-xl flex flex-col items-center justify-center text-xs font-semibold cursor-pointer transition-all"
                style={{
                  background: rec ? `${m.color}1F` : T.surface2,
                  border: `1px solid ${rec ? m.color : isPending ? T.accent : T.border}`,
                  color: rec ? m.color : isPending ? T.accent : T.low,
                }}
              >
                {String(d).padStart(2, "0")}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-3 mt-4 text-xs" style={{ color: T.low }}>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: T.green }} /> Disciplinado
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: T.red }} /> Fallido
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: T.amber }} /> Sin operar
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: T.gray }} /> Pendiente
          </span>
        </div>
      </Card>

      <div className="text-xs font-semibold mb-2" style={{ color: T.mid }}>
        HISTORIAL
      </div>
      <div className="space-y-2">
        {Object.values(days)
          .sort((a, b) => b.day - a.day)
          .map(rec => {
            const m = statusMeta(rec.status);
            const v = rec.result ? (rec.result.usd ?? rec.result.pct ?? 0) : 0;
            return (
              <Card key={rec.day} className="!py-3">
                <button
                  onClick={() => onSelectDay(rec.day)}
                  className="w-full flex items-center justify-between text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="text-lg">{m.emoji}</span>
                    <div>
                      <div className="text-sm font-semibold">
                        Día {rec.day} · {m.label}
                      </div>
                      <div className="text-xs" style={{ color: T.low }}>
                        {rec.phase === "fondeada" ? "Fondeada" : "Evaluación"}
                        {rec.model ? ` · ${rec.model.split(":")[1]?.trim() || rec.model}` : ""}
                        {rec.rulesTotal > 0 ? ` · ${rec.rulesOk}/${rec.rulesTotal} reglas` : ""}
                      </div>
                    </div>
                  </div>
                  {rec.result && (
                    <div
                      className="text-sm font-semibold tabular-nums"
                      style={{ color: v >= 0 ? T.green : T.red }}
                    >
                      {rec.result.usd != null
                        ? `${rec.result.usd >= 0 ? "+" : ""}$${rec.result.usd}`
                        : rec.result.pct != null
                        ? `${rec.result.pct >= 0 ? "+" : ""}${rec.result.pct}%`
                        : ""}
                    </div>
                  )}
                </button>
              </Card>
            );
          })}
        {Object.keys(days).length === 0 && (
          <p className="text-sm text-center py-6" style={{ color: T.low }}>
            Sin registros todavía.
          </p>
        )}
      </div>
    </div>
  );
}

function DayDetailModal({ rec, onClose, onEdit }) {
  if (!rec) return null;
  const m = statusMeta(rec.status);
  const v = rec.result ? (rec.result.usd ?? rec.result.pct ?? 0) : 0;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
      style={{ background: "#00000090" }}
    >
      <div
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl p-5 max-h-[85vh] overflow-y-auto"
        style={{ background: T.surface, border: `1px solid ${T.border}`, color: T.hi }}
      >
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-lg font-bold">Día {rec.day}</h2>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
            style={{ background: T.surface2 }}
          >
            ✕
          </button>
        </div>
        
        <div className="text-xs mb-4" style={{ color: T.low }}>
          Registrado el: {rec.registeredAt || "—"}
        </div>

        <div className="flex items-center gap-2 mb-4">
          <span className="text-lg">{m.emoji}</span>
          <span className="font-semibold" style={{ color: m.color }}>
            {m.label}
          </span>
          <Badge>{rec.phase === "fondeada" ? "Fondeada" : "Evaluación"}</Badge>
        </div>
        
        {rec.status === "no-trade" && rec.motive && (
          <p className="text-sm mb-4" style={{ color: T.mid }}>
            Motivo: {rec.motive}
          </p>
        )}
        
        {rec.result && (
          <p className="text-sm mb-2">
            Resultado:{" "}
            <span className="font-semibold" style={{ color: v >= 0 ? T.green : T.red }}>
              {rec.result.usd != null ? `${rec.result.usd >= 0 ? "+" : ""}$${rec.result.usd}` : ""}
              {rec.result.pct != null ? ` ${rec.result.pct >= 0 ? "+" : ""}${rec.result.pct}%` : ""}
            </span>
          </p>
        )}
        
        {rec.traded && rec.model && (
          <p className="text-sm mb-2">
            Modelo: <span className="font-semibold" style={{ color: T.accent }}>{rec.model}</span>
          </p>
        )}

        {rec.indisciplineReasons && rec.indisciplineReasons.length > 0 && (
          <div className="mb-4">
            <p className="text-sm font-semibold mb-1.5" style={{ color: T.red }}>Desencadenantes de Indisciplina:</p>
            <div className="flex flex-wrap gap-1.5">
              {rec.indisciplineReasons.map(reason => (
                <span key={reason} className="text-xs px-2.5 py-1 rounded-full font-semibold" style={{ background: `${T.red}15`, color: T.red, border: `1px solid ${T.red}30` }}>
                  {reason}
                </span>
              ))}
            </div>
          </div>
        )}
        
        {rec.rulesTotal > 0 && (
          <>
            <p className="text-sm mb-3">
              Reglas:{" "}
              <span className="font-semibold">
                {rec.rulesOk}/{rec.rulesTotal}
              </span>
            </p>
            <div className="space-y-2 mb-4">
              {rec.answers.map((a, i) => (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <span style={{ color: a.ok ? T.green : T.red }}>{a.ok ? "✓" : "✕"}</span>
                  <span style={{ color: a.ok ? T.hi : T.red }}>{a.text}</span>
                </div>
              ))}
            </div>
          </>
        )}
        <BigButton tone="ghost" onClick={() => onEdit(rec.day)}>
          Editar registro
        </BigButton>
      </div>
    </div>
  );
}

/* ================= RULES ================= */
function RulesScreen({ state, setState, onGoFunded, onResetChallenge, onOpenAccountManager }) {
  const activeAccount = state.accounts?.find(a => a.id === state.currentAccountId) || state.accounts?.[0];
  const { config, rules } = activeAccount;
  const [tab, setTab] = useState(config.phase === "fondeada" ? "fondeada" : "evaluacion");

  const CATEGORIES = [
    { id: "pre", label: "Comunes (Antes del trade)", desc: "Se validan siempre, antes de entrar al mercado." },
    { id: "reversal", label: "Modelo 1: Reversal", desc: "Reglas específicas aplicadas solo en operaciones de Reversal." },
    { id: "continuation", label: "Modelo 2: Continuación", desc: "Reglas específicas aplicadas solo en operaciones de Continuación." },
    { id: "post", label: "Comunes (Gestión y Cierre)", desc: "Reglas de control de riesgo y salida obligatoria." },
  ];

  function updateRule(phase, id, patch) {
    setState(s => {
      const nextAccounts = s.accounts.map(acc => {
        if (acc.id === s.currentAccountId) {
          return {
            ...acc,
            rules: {
              ...acc.rules,
              [phase]: acc.rules[phase].map(r => (r.id === id ? { ...r, ...patch } : r)),
            },
          };
        }
        return acc;
      });
      return { ...s, accounts: nextAccounts };
    });
  }

  function addRule(phase, category) {
    const id = `${phase}-${Date.now()}`;
    setState(s => {
      const nextAccounts = s.accounts.map(acc => {
        if (acc.id === s.currentAccountId) {
          return {
            ...acc,
            rules: {
              ...acc.rules,
              [phase]: [
                ...acc.rules[phase],
                { id, text: "Nueva regla personalizada...", active: true, category },
              ],
            },
          };
        }
        return acc;
      });
      return { ...s, accounts: nextAccounts };
    });
  }

  function removeRule(phase, id) {
    setState(s => {
      const nextAccounts = s.accounts.map(acc => {
        if (acc.id === s.currentAccountId) {
          return {
            ...acc,
            rules: {
              ...acc.rules,
              [phase]: acc.rules[phase].filter(r => r.id !== id),
            },
          };
        }
        return acc;
      });
      return { ...s, accounts: nextAccounts };
    });
  }

  const list = rules[tab] || [];

  return (
    <div className="px-5 pt-6 pb-20">
      {/* Account Switcher Header */}
      <div className="flex items-center justify-between mb-4 pb-4 border-b" style={{ borderColor: T.border }}>
        <div className="flex items-center gap-2 cursor-pointer" onClick={onOpenAccountManager}>
          <span className="text-xl">💼</span>
          <div>
            <div className="text-[10px] font-bold tracking-wider" style={{ color: T.low }}>CUENTA ACTIVA</div>
            <div className="text-sm font-bold flex items-center gap-1 hover:underline" style={{ color: T.hi }}>
              {config.accountName || config.company || "Cuenta Principal"} <span className="text-[9px]" style={{ color: T.accent }}>▼</span>
            </div>
          </div>
        </div>
        <button
          onClick={onOpenAccountManager}
          className="text-xs px-3 py-1.5 rounded-lg font-semibold cursor-pointer border hover:bg-opacity-80 transition-colors"
          style={{ background: T.surface2, borderColor: T.border, color: T.mid }}
        >
          Cuentas
        </button>
      </div>

      <h1 className="text-xl font-bold mb-1">Reglas del Sistema</h1>
      <p className="text-xs mb-4" style={{ color: T.mid }}>
        Personaliza las reglas por modelo. Se filtrarán automáticamente en tu registro diario.
      </p>

      <div className="flex rounded-xl overflow-hidden mb-5" style={{ border: `1px solid ${T.border}` }}>
        {["evaluacion", "fondeada"].map(p => (
          <button
            key={p}
            onClick={() => setTab(p)}
            className="flex-1 py-2.5 text-sm font-semibold cursor-pointer transition-colors"
            style={{
              background: tab === p ? T.surface2 : "transparent",
              color: tab === p ? T.hi : T.low,
            }}
          >
            {p === "evaluacion" ? "Fase: Evaluación" : "Fase: Fondeada"}
          </button>
        ))}
      </div>

      {tab === "evaluacion" && config.phase === "evaluacion" && (
        <Card className="mb-6">
          <p className="text-xs mb-3" style={{ color: T.mid }}>
            ¿Superaste las metas de evaluación? Pasa a la fase de fondeada para seguir tu reto.
          </p>
          <BigButton onClick={onGoFunded}>Pasé a fondeada</BigButton>
        </Card>
      )}

      <div className="space-y-6 mb-8">
        {CATEGORIES.map(cat => {
          const rulesInCat = list.filter(r => r.category === cat.id || (!r.category && cat.id === "pre"));
          return (
            <div key={cat.id} className="space-y-2">
              <div className="pt-2">
                <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: T.accent }}>
                  {cat.label}
                </h3>
                <p className="text-[11px] mb-2" style={{ color: T.low }}>
                  {cat.desc}
                </p>
              </div>

              {rulesInCat.length === 0 ? (
                <div className="py-3 px-4 rounded-xl text-center text-xs border border-dashed" style={{ borderColor: T.border, color: T.low }}>
                  No hay reglas en esta categoría.
                </div>
              ) : (
                rulesInCat.map(r => (
                  <Card key={r.id} className="!py-3 !px-3">
                    <div className="flex items-start justify-between gap-3">
                      <textarea
                        value={r.text}
                        onChange={e => updateRule(tab, r.id, { text: e.target.value })}
                        className="flex-1 bg-transparent text-sm outline-none resize-none"
                        style={{ color: T.hi }}
                        rows={2}
                      />
                      <div className="flex flex-col items-end gap-2 shrink-0">
                        <button
                          onClick={() => updateRule(tab, r.id, { active: !r.active })}
                          className="w-11 h-6 rounded-full relative transition-colors cursor-pointer"
                          style={{ background: r.active ? T.green : T.surface2 }}
                        >
                          <span
                            className="absolute top-0.5 w-5 h-5 rounded-full bg-white transition-all"
                            style={{ left: r.active ? 22 : 2 }}
                          />
                        </button>
                        <button
                          onClick={() => removeRule(tab, r.id)}
                          className="text-[10px] cursor-pointer hover:underline"
                          style={{ color: T.red }}
                        >
                          Eliminar
                        </button>
                      </div>
                    </div>
                  </Card>
                ))
              )}

              <button
                type="button"
                onClick={() => addRule(tab, cat.id)}
                className="w-full py-2.5 rounded-xl text-xs font-semibold border border-dashed transition-colors hover:bg-opacity-10 cursor-pointer"
                style={{
                  color: T.mid,
                  borderColor: T.border,
                  background: `${T.surface2}40`
                }}
              >
                + Añadir regla a este grupo
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-8 pt-6" style={{ borderTop: `1px solid ${T.border}` }}>
        <div className="text-xs font-semibold mb-2" style={{ color: T.low }}>
          ZONA DE RIESGO
        </div>
        <BigButton tone="danger" onClick={onResetChallenge}>
          <span className="flex items-center justify-center gap-2">↺ Reiniciar reto</span>
        </BigButton>
      </div>
    </div>
  );
}

/* ================= CONFIRM / CELEBRATION ================= */
function ConfirmModal({
  title,
  body,
  confirmLabel,
  cancelLabel = "Cancelar",
  tone = "accent",
  onConfirm,
  onCancel,
  step2,
}) {
  const [confirmed1, setConfirmed1] = useState(false);
  const needsTwo = !!step2;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-5"
      style={{ background: "#00000090" }}
    >
      <div
        className="w-full max-w-sm rounded-2xl p-5"
        style={{ background: T.surface, border: `1px solid ${T.border}`, color: T.hi }}
      >
        <h3 className="text-base font-bold mb-2">{needsTwo && confirmed1 ? step2.title : title}</h3>
        <p className="text-sm mb-5" style={{ color: T.mid }}>
          {needsTwo && confirmed1 ? step2.body : body}
        </p>
        <div className="flex gap-2">
          <BigButton tone="ghost" onClick={onCancel} className="!py-3">
            {cancelLabel}
          </BigButton>
          <BigButton
            tone={tone}
            className="!py-3"
            onClick={() => {
              if (needsTwo && !confirmed1) setConfirmed1(true);
              else onConfirm();
            }}
          >
            {needsTwo && confirmed1 ? step2.confirmLabel : confirmLabel}
          </BigButton>
        </div>
      </div>
    </div>
  );
}

function CelebrationOverlay({ day, onClose }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-6"
      style={{ background: "#000000B0" }}
    >
      <div className="text-center max-w-xs">
        <div className="text-5xl mb-4">🎉</div>
        <h2 className="text-xl font-bold mb-2">¡Evaluación superada!</h2>
        <p className="text-sm mb-1" style={{ color: T.mid }}>
          Ahora comienza una nueva etapa. Tu reto continúa.
        </p>
        <p className="text-lg font-bold mt-4 tabular-nums">Día {day}</p>
        <Badge color={T.green}>FASE: FONDEADA</Badge>
        <div className="mt-8">
          <BigButton onClick={onClose}>Continuar</BigButton>
        </div>
      </div>
    </div>
  );
}

/* ================= COMPLETION ================= */
function CompletionScreen({ state, stats, onNewChallenge }) {
  const { config } = state;
  return (
    <div className="px-5 pt-8 pb-8 text-center">
      <div className="text-5xl mb-3">🏆</div>
      <h1 className="text-2xl font-bold mb-1">Reto completado</h1>
      <p className="text-sm mb-6 tabular-nums" style={{ color: T.mid }}>
        {config.duration} / {config.duration} días
      </p>
      <div className="grid grid-cols-2 gap-3 text-left mb-4">
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Disciplina
          </div>
          <div className="text-xl font-bold mt-1">{stats.disciplinePct}%</div>
        </Card>
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Mejor racha
          </div>
          <div className="text-xl font-bold mt-1">{stats.bestStreak} días</div>
        </Card>
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Días disciplinados
          </div>
          <div className="text-xl font-bold mt-1" style={{ color: T.green }}>
            {stats.disciplined}
          </div>
        </Card>
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Días fallidos
          </div>
          <div className="text-xl font-bold mt-1" style={{ color: T.red }}>
            {stats.failed}
          </div>
        </Card>
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Sin operar
          </div>
          <div className="text-xl font-bold mt-1" style={{ color: T.amber }}>
            {stats.noTrade}
          </div>
        </Card>
        <Card>
          <div className="text-xs" style={{ color: T.mid }}>
            Resultado
          </div>
          <div className="text-xl font-bold mt-1 tabular-nums">
            {stats.pnlUsd !== 0
              ? `${stats.pnlUsd >= 0 ? "+" : ""}$${stats.pnlUsd.toFixed(0)}`
              : `${stats.pnlPct >= 0 ? "+" : ""}${stats.pnlPct.toFixed(1)}%`}
          </div>
        </Card>
      </div>
      <Card className="mb-4 text-left">
        <div className="text-xs font-semibold mb-2" style={{ color: T.mid }}>
          EVALUACIÓN / FONDEADA
        </div>
        <p className="text-sm">
          Evaluación: <span className="font-semibold">Superada</span>
        </p>
        <p className="text-sm">
          Fondeada: <span className="font-semibold">{config.fundedSinceDay ? "Sí" : "No"}</span>
        </p>
      </Card>

      <Card className="mb-4 text-left">
        <div className="text-xs font-semibold mb-2" style={{ color: T.mid }}>
          MODELOS OPERADOS
        </div>
        <p className="text-sm">
          Modelo 1 (Reversal): <span className="font-semibold">{stats.models?.["Modelo 1: Reversal"] || 0} veces</span>
        </p>
        <p className="text-sm">
          Modelo 2 (Continuación): <span className="font-semibold">{stats.models?.["Modelo 2: Continuación"] || 0} veces</span>
        </p>
        {stats.models?.["Trade Fuera de Sistema / Indisciplina"] > 0 && (
          <p className="text-sm">
            Fuera de Sistema / Indisciplina: <span className="font-semibold" style={{ color: T.red }}>{stats.models["Trade Fuera de Sistema / Indisciplina"]} veces</span>
          </p>
        )}
      </Card>
      {stats.topRuleFails.length > 0 && (
        <Card className="mb-6 text-left">
          <div className="text-xs font-semibold mb-2" style={{ color: T.mid }}>
            REGLAS MÁS INCUMPLIDAS
          </div>
          {stats.topRuleFails.map(([text, count], i) => (
            <p key={text} className="text-sm mb-1">
              {i + 1}. {text} — {count} {count === 1 ? "vez" : "veces"}
            </p>
          ))}
        </Card>
      )}
      <BigButton onClick={onNewChallenge}>🔥 Iniciar nuevo reto</BigButton>
    </div>
  );
}

/* ================= BOTTOM NAV ================= */
function BottomNav({ tab, setTab }) {
  const items = [
    { id: "home", label: "Reto", emoji: "🎯" },
    { id: "calendar", label: "Calendario", emoji: "📅" },
    { id: "rules", label: "Reglas", emoji: "📋" },
  ];
  return (
    <div
      className="fixed bottom-0 left-0 right-0 flex justify-around items-center pt-2"
      style={{
        background: T.surface,
        borderTop: `1px solid ${T.border}`,
        paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 8px)",
      }}
    >
      {items.map(it => {
        const active = tab === it.id;
        return (
          <button
            key={it.id}
            onClick={() => setTab(it.id)}
            className="flex flex-col items-center gap-1 px-6 py-1 cursor-pointer"
          >
            <span className="text-lg" style={{ opacity: active ? 1 : 0.55 }}>
              {it.emoji}
            </span>
            <span className="text-[11px] font-medium" style={{ color: active ? T.accent : T.low }}>
              {it.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ================= ROOT APP ================= */
export default function App() {
  const [state, setState] = useAppState();
  const [tab, setTab] = useState("home");
  const [showRegister, setShowRegister] = useState(false);
  const [editingDay, setEditingDay] = useState(null);
  const [selectedDay, setSelectedDay] = useState(null);
  const [showFundedConfirm, setShowFundedConfirm] = useState(false);
  const [showCelebration, setShowCelebration] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [showAccountManager, setShowAccountManager] = useState(false);

  if (state === null) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: T.bg, color: T.mid }}
      >
        <p className="text-sm">Cargando…</p>
      </div>
    );
  }

  if (!state.onboarded) {
    return (
      <Onboarding
        onFinish={({ duration, accountName, company, accountSize, marketType }) => {
          const firstAcc = {
            id: "account-1",
            name: accountName || company || "Cuenta Principal",
            config: {
              ...defaultConfig(),
              duration,
              accountName,
              company,
              accountSize,
              marketType,
              phase: "evaluacion",
              currentDay: 1,
            },
            rules: { evaluacion: defaultRules("ev"), fondeada: defaultRules("fd") },
            days: {},
            bestStreak: 0,
          };
          setState(s => ({
            ...s,
            onboarded: true,
            currentAccountId: "account-1",
            accounts: [firstAcc],
          }));
        }}
      />
    );
  }

  const currentAccount = state.accounts?.find(a => a.id === state.currentAccountId) || state.accounts?.[0];
  if (!currentAccount) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: T.bg, color: T.mid }}
      >
        <p className="text-sm">No hay cuentas configuradas.</p>
      </div>
    );
  }

  const { config, rules, days } = currentAccount;
  const stats = computeStats(currentAccount);
  const isComplete = config.currentDay > config.duration;
  const activeRulesFor = phase => rules[phase].filter(r => r.active);

  const updateActiveAccount = (updater) => {
    setState(s => {
      const nextAccounts = s.accounts.map(acc => {
        if (acc.id === s.currentAccountId) {
          return updater(acc);
        }
        return acc;
      });
      return { ...s, accounts: nextAccounts };
    });
  };

  function handleSaveDay(rec) {
    updateActiveAccount(acc => {
      const existing = acc.days[rec.day];
      const nowString = new Date().toLocaleString("es-ES", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const stampedRec = {
        ...rec,
        registeredAt: existing?.registeredAt || nowString,
        updatedAt: nowString,
      };
      const nextDays = { ...acc.days, [stampedRec.day]: stampedRec };
      let nextConfig = acc.config;
      if (stampedRec.day === acc.config.currentDay) {
        nextConfig = { ...acc.config, currentDay: acc.config.currentDay + 1 };
      }
      return { ...acc, days: nextDays, config: nextConfig };
    });
    setShowRegister(false);
    setEditingDay(null);
  }

  function confirmFunded() {
    updateActiveAccount(acc => ({
      ...acc,
      config: { ...acc.config, phase: "fondeada", fundedSinceDay: acc.config.currentDay },
    }));
    setShowFundedConfirm(false);
    setShowCelebration(true);
  }

  function doResetChallenge() {
    updateActiveAccount(acc => ({
      ...acc,
      days: {},
      bestStreak: 0,
      config: {
        ...acc.config,
        currentDay: 1,
        fundedSinceDay: null,
        phase: "evaluacion",
      },
    }));
    setShowResetConfirm(false);
    setTab("home");
  }

  function startNewChallengeAfterCompletion() {
    updateActiveAccount(acc => ({
      ...acc,
      days: {},
      bestStreak: 0,
      config: {
        ...acc.config,
        currentDay: 1,
        fundedSinceDay: null,
        phase: "evaluacion",
      },
    }));
    setTab("home");
  }

  const dayForWizard = editingDay || config.currentDay;
  const phaseForWizard = days[dayForWizard]?.phase || config.phase;

  return (
    <div
      className="min-h-screen pb-24"
      style={{
        background: T.bg,
        color: T.hi,
        fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
      }}
    >
      <div className="max-w-md mx-auto">
        {isComplete && tab === "home" ? (
          <CompletionScreen
            state={currentAccount}
            stats={stats}
            onNewChallenge={startNewChallengeAfterCompletion}
          />
        ) : tab === "home" ? (
          <HomeScreen
            state={currentAccount}
            stats={stats}
            onRegister={() => {
              setEditingDay(null);
              setShowRegister(true);
            }}
            onOpenFunded={() => setShowFundedConfirm(true)}
            onSelectDay={d => setSelectedDay(d)}
            onOpenAccountManager={() => setShowAccountManager(true)}
          />
        ) : tab === "calendar" ? (
          <CalendarScreen state={currentAccount} onSelectDay={d => setSelectedDay(d)} />
        ) : (
          <RulesScreen
            state={state}
            setState={setState}
            onGoFunded={() => setShowFundedConfirm(true)}
            onResetChallenge={() => setShowResetConfirm(true)}
            onOpenAccountManager={() => setShowAccountManager(true)}
          />
        )}
      </div>

      <BottomNav tab={tab} setTab={setTab} />

      {showRegister && (
        <RegisterWizard
          dayNumber={dayForWizard}
          phase={phaseForWizard}
          activeRules={activeRulesFor(phaseForWizard)}
          resultUnit={config.resultUnit}
          accountSize={config.accountSize}
          existing={editingDay ? days[editingDay] : null}
          onCancel={() => {
            setShowRegister(false);
            setEditingDay(null);
          }}
          onSave={handleSaveDay}
        />
      )}

      {selectedDay && days[selectedDay] && (
        <DayDetailModal
          rec={days[selectedDay]}
          onClose={() => setSelectedDay(null)}
          onEdit={d => {
            setSelectedDay(null);
            setEditingDay(d);
            setShowRegister(true);
          }}
        />
      )}

      {showFundedConfirm && (
        <ConfirmModal
          title="¿La cuenta pasó a Fondeada?"
          body="Al confirmar, las reglas de gestión y riesgo del reto podrán cambiar a las reglas correspondientes a la fase fondeada. El progreso de los 30 días continuará sin reiniciarse."
          confirmLabel="Sí, pasé a fondeada"
          onConfirm={confirmFunded}
          onCancel={() => setShowFundedConfirm(false)}
        />
      )}

      {showCelebration && (
        <CelebrationOverlay
          day={config.currentDay}
          onClose={() => setShowCelebration(false)}
        />
      )}

      {showAccountManager && (
        <AccountManagerModal
          state={state}
          setState={setState}
          onClose={() => setShowAccountManager(false)}
        />
      )}

      {showResetConfirm && (
        <ConfirmModal
          title="Reiniciar reto"
          body="Esta acción eliminará el progreso actual del reto."
          confirmLabel="Continuar"
          onConfirm={doResetChallenge}
          onCancel={() => setShowResetConfirm(false)}
          step2={{
            title: "¿Seguro que quieres reiniciar?",
            body: "Se borrarán todos los días registrados, la racha y la fase actual. Esta acción no se puede deshacer.",
            confirmLabel: "Sí, reiniciar",
          }}
          tone="danger"
        />
      )}
    </div>
  );
}

/* ================= ACCOUNT FORM ================= */
function AccountForm({ initial, onSave, onCancel }) {
  const [name, setName] = useState(initial?.name || "");
  const [company, setCompany] = useState(initial?.config?.company || "");
  const [size, setSize] = useState(initial?.config?.accountSize || "");
  const [duration, setDuration] = useState(initial?.config?.duration || 30);
  const [marketType, setMarketType] = useState(initial?.config?.marketType || "CFD");
  const [phase, setPhase] = useState(initial?.config?.phase || "evaluacion");

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-bold" style={{ color: T.accent }}>
        {initial ? "Editar Cuenta" : "Nueva Cuenta"}
      </h3>
      <div className="space-y-3">
        <div>
          <label className="text-[11px] font-semibold block" style={{ color: T.mid }}>NOMBRE DE LA CUENTA</label>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="ej. Apex 50k"
            className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mt-1"
            style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[11px] font-semibold block" style={{ color: T.mid }}>EMPRESA</label>
            <input
              value={company}
              onChange={e => setCompany(e.target.value)}
              placeholder="ej. Apex"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mt-1"
              style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
            />
          </div>
          <div>
            <label className="text-[11px] font-semibold block" style={{ color: T.mid }}>CAPITAL (USD)</label>
            <input
              value={size}
              onChange={e => setSize(e.target.value)}
              placeholder="ej. 50000"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mt-1"
              style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[11px] font-semibold block" style={{ color: T.mid }}>DURACIÓN (DÍAS)</label>
            <input
              type="number"
              value={duration}
              onChange={e => setDuration(Number(e.target.value))}
              placeholder="30"
              className="w-full rounded-xl px-3 py-2.5 text-sm outline-none mt-1"
              style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
            />
          </div>
          <div>
            <label className="text-[11px] font-semibold block" style={{ color: T.mid }}>MERCADO</label>
            <select
              value={marketType}
              onChange={e => setMarketType(e.target.value)}
              className="w-full rounded-xl px-3 py-2.5 text-sm mt-1 outline-none cursor-pointer"
              style={{ background: T.surface2, color: T.hi, border: `1px solid ${T.border}` }}
            >
              <option value="CFD">CFD</option>
              <option value="Futuros">Futuros</option>
              <option value="Otro">Otro</option>
            </select>
          </div>
        </div>
        <div>
          <label className="text-[11px] font-semibold block mb-1" style={{ color: T.mid }}>FASE INICIAL</label>
          <div className="flex gap-2">
            {["evaluacion", "fondeada"].map(p => (
              <button
                key={p}
                type="button"
                onClick={() => setPhase(p)}
                className="flex-1 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
                style={{
                  background: phase === p ? `${T.accent}22` : T.surface2,
                  borderColor: phase === p ? T.accent : T.border,
                  color: phase === p ? T.accent : T.mid,
                }}
              >
                {p === "evaluacion" ? "Evaluación" : "Fondeada"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{ borderColor: T.border, color: T.mid }}
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => onSave({ name, company, size, duration, marketType, phase })}
          className="flex-1 py-2.5 rounded-xl text-xs font-semibold cursor-pointer text-black font-bold"
          style={{ background: T.accent }}
        >
          Guardar
        </button>
      </div>
    </div>
  );
}

/* ================= ACCOUNT MANAGER MODAL ================= */
function AccountManagerModal({ state, setState, onClose }) {
  const [editingAccount, setEditingAccount] = useState(null);
  const [creating, setCreating] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const accounts = state.accounts || [];

  function handleSwitchAccount(accId) {
    setState(s => ({
      ...s,
      currentAccountId: accId,
    }));
    onClose();
  }

  function handleCreateAccount(form) {
    const id = `account-${Date.now()}`;
    const newAcc = {
      id,
      name: form.name || form.company || "Nueva Cuenta",
      config: {
        duration: form.duration || 30,
        accountName: form.name,
        company: form.company,
        accountSize: form.size,
        marketType: form.marketType,
        phase: form.phase,
        currentDay: 1,
        fundedSinceDay: null,
        resultUnit: "both",
        appName: "30 Days of Discipline",
      },
      rules: { evaluacion: defaultRules("ev"), fondeada: defaultRules("fd") },
      days: {},
      bestStreak: 0,
    };
    setState(s => ({
      ...s,
      currentAccountId: id,
      accounts: [...s.accounts, newAcc],
    }));
    setCreating(false);
  }

  function handleSaveEditAccount(form) {
    setState(s => {
      const nextAccounts = s.accounts.map(acc => {
        if (acc.id === editingAccount.id) {
          return {
            ...acc,
            name: form.name || form.company || acc.name,
            config: {
              ...acc.config,
              duration: form.duration || acc.config.duration,
              accountName: form.name,
              company: form.company,
              accountSize: form.size,
              marketType: form.marketType,
              phase: form.phase,
            },
          };
        }
        return acc;
      });
      return { ...s, accounts: nextAccounts };
    });
    setEditingAccount(null);
  }

  function handleDeleteAccount(accId) {
    setState(s => {
      const nextAccounts = s.accounts.filter(a => a.id !== accId);
      let nextActiveId = s.currentAccountId;
      if (nextActiveId === accId) {
        nextActiveId = nextAccounts[0]?.id || null;
      }
      return {
        ...s,
        currentAccountId: nextActiveId,
        accounts: nextAccounts,
      };
    });
    setConfirmDeleteId(null);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center px-4"
      style={{ background: "#00000090" }}
    >
      <div
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl p-5 max-h-[85vh] overflow-y-auto"
        style={{ background: T.surface, border: `1px solid ${T.border}`, color: T.hi }}
      >
        <div className="flex items-center justify-between mb-4 pb-2 border-b" style={{ borderColor: T.border }}>
          <h2 className="text-sm font-bold">Gestión de Cuentas</h2>
          <button onClick={onClose} className="text-xl leading-none cursor-pointer" style={{ color: T.low }}>✕</button>
        </div>

        {creating ? (
          <AccountForm onSave={handleCreateAccount} onCancel={() => setCreating(false)} />
        ) : editingAccount ? (
          <AccountForm initial={editingAccount} onSave={handleSaveEditAccount} onCancel={() => setEditingAccount(null)} />
        ) : confirmDeleteId ? (
          <div className="text-center py-4">
            <span className="text-3xl">⚠️</span>
            <h3 className="font-bold mt-2 text-sm" style={{ color: T.red }}>¿Eliminar esta cuenta?</h3>
            <p className="text-xs mt-1 mb-5 leading-relaxed" style={{ color: T.mid }}>
              Se perderán todos los días registrados y estadísticas asociadas de forma irreversible.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setConfirmDeleteId(null)}
                className="flex-1 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
                style={{ borderColor: T.border, color: T.mid }}
              >
                Cancelar
              </button>
              <button
                onClick={() => handleDeleteAccount(confirmDeleteId)}
                className="flex-1 py-2 rounded-xl text-xs font-semibold cursor-pointer text-white font-bold"
                style={{ background: T.red }}
              >
                Sí, eliminar
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-1">
              {accounts.map(acc => {
                const isActive = acc.id === state.currentAccountId;
                const stats = computeStats({ config: acc.config, days: acc.days });
                return (
                  <div
                    key={acc.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl border transition-all"
                    style={{
                      background: isActive ? `${T.accent}08` : T.surface2,
                      borderColor: isActive ? T.accent : T.border,
                    }}
                  >
                    <div
                      className="flex-1 text-left cursor-pointer"
                      onClick={() => handleSwitchAccount(acc.id)}
                    >
                      <div className="font-semibold text-sm flex items-center gap-2">
                        {acc.name}
                        {isActive && <span className="text-[10px] px-2 py-0.5 rounded-full font-bold" style={{ background: `${T.accent}20`, color: T.accent }}>ACTIVA</span>}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: T.low }}>
                        {acc.config.company || "Sin empresa"} · {acc.config.phase === "fondeada" ? "Fondeada" : "Evaluación"}
                      </div>
                      <div className="text-[11px] font-semibold mt-1" style={{ color: T.mid }}>
                        Progreso: Día {acc.config.currentDay - 1}/{acc.config.duration} · Disc: {stats.disciplinePct}%
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setEditingAccount(acc)}
                        className="p-1.5 hover:bg-opacity-15 rounded-lg text-xs font-medium cursor-pointer"
                        style={{ color: T.accent }}
                        title="Editar"
                      >
                        ✏️
                      </button>
                      {accounts.length > 1 && (
                        <button
                          onClick={() => setConfirmDeleteId(acc.id)}
                          className="p-1.5 hover:bg-opacity-15 rounded-lg text-xs font-medium cursor-pointer"
                          style={{ color: T.red }}
                          title="Eliminar"
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              onClick={() => setCreating(true)}
              className="w-full py-3 rounded-xl text-xs font-bold border border-dashed transition-all hover:bg-opacity-10 cursor-pointer"
              style={{
                color: T.accent,
                borderColor: T.accent,
                background: `${T.accent}05`,
              }}
            >
              + Agregar Nueva Cuenta
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
