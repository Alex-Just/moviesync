const SITE_META = {
  movielens: { label: "MovieLens", short: "ML", dot: "dot-ml" },
  criticker: { label: "Criticker", short: "CR", dot: "dot-cr" },
  kinopoisk: { label: "Kinopoisk", short: "KP", dot: "dot-kp" },
  imdb: { label: "IMDb", short: "IMDb", dot: "dot-imdb" },
  myshows: { label: "MyShows", short: "MS", dot: "dot-ms" },
  letterboxd: { label: "Letterboxd", short: "LB", dot: "dot-lb" },
};

const SORTS = [
  "score",
  "year_desc",
  "year_asc",
  "title",
  "community",
  "sources",
];
const SORT_LABELS = {
  score: "best match",
  year_desc: "newest first",
  year_asc: "oldest first",
  title: "title A–Z",
  community: "community rating",
  sources: "most sources",
};

const VOTES_SOURCES = ["any", "imdb", "movielens", "myshows"];

const RANGE_FILTERS = [
  {
    key: "ImdbRating",
    label: "IMDb rating",
    minId: "filter-imdb-min",
    maxId: "filter-imdb-max",
    min: 0,
    max: 10,
  },
  {
    key: "KpRating",
    label: "Kinopoisk rating",
    minId: "filter-kp-min",
    maxId: "filter-kp-max",
    min: 0,
    max: 10,
  },
  {
    key: "CritickerPsi",
    label: "Criticker PSI",
    minId: "filter-psi-min",
    maxId: "filter-psi-max",
    min: 0,
    max: 100,
  },
  {
    key: "MlAvg",
    label: "MovieLens avg",
    minId: "filter-ml-min",
    maxId: "filter-ml-max",
    min: 0,
    max: 5,
  },
  {
    key: "MsPercent",
    label: "MyShows match %",
    minId: "filter-ms-min",
    maxId: "filter-ms-max",
    min: 0,
    max: 100,
  },
  {
    key: "Quality",
    label: "Community score",
    minId: "filter-quality-min",
    maxId: "filter-quality-max",
    min: 0,
    max: 10,
  },
];

const MULTI_SELECT_CONFIGS = [
  { id: "filter-genres", stateKey: "genres", placeholder: "Any genre" },
  {
    id: "filter-exclude-genres",
    stateKey: "excludeGenres",
    placeholder: "Exclude none",
  },
  { id: "filter-countries", stateKey: "countries", placeholder: "Any country" },
  {
    id: "filter-exclude-countries",
    stateKey: "excludeCountries",
    placeholder: "Exclude none",
  },
];

function buildDefaultState() {
  const base = {
    view: "picks",
    q: "",
    type: "",
    year: "",
    yearFrom: "",
    yearTo: "",
    decade: "",
    genres: [],
    genreMode: "any",
    excludeGenres: [],
    countries: [],
    excludeCountries: [],
    sources: [],
    sourceMode: "any",
    minSources: "",
    minScore: "",
    maxScore: "",
    minVotes: "",
    votesSource: "any",
    sort: "score",
    page: 1,
    limit: 24,
  };
  for (const range of RANGE_FILTERS) {
    base[`min${range.key}`] = "";
    base[`max${range.key}`] = "";
  }
  return base;
}

const DEFAULT_STATE = buildDefaultState();

const reduceMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)",
).matches;

const els = {
  tabs: Array.from(document.querySelectorAll(".tab")),
  picksView: document.getElementById("view-picks"),
  skippedView: document.getElementById("view-skipped"),
  profileView: document.getElementById("view-profile"),
  tabSkippedCount: document.getElementById("tab-skipped-count"),
  refreshStamp: document.getElementById("refresh-stamp"),
  reloadButton: document.getElementById("reload-button"),
  shell: document.querySelector(".app-shell"),
  accountBar: document.getElementById("account-bar"),
  accountName: document.getElementById("account-name"),
  accountLink: document.getElementById("account-link"),
  signOutButton: document.getElementById("sign-out-button"),
  signedOutView: document.getElementById("signed-out-view"),
  signedOutMessage: document.getElementById("signed-out-message"),
  signInLink: document.getElementById("sign-in-link"),
  signUpLink: document.getElementById("sign-up-link"),
  hostedOnboarding: document.getElementById("hosted-onboarding"),
  onboardingProfileButton: document.getElementById("onboarding-profile-button"),
  skippedEyebrow: document.getElementById("skipped-eyebrow"),
  skippedHeroCopy: document.getElementById("skipped-hero-copy"),
  skippedEmptyCopy: document.getElementById("skipped-empty-copy"),
  footerScope: document.getElementById("footer-scope"),
  footerNote: document.getElementById("footer-note"),
  statPicks: document.getElementById("stat-picks"),
  statRated: document.getElementById("stat-rated"),
  statRefreshed: document.getElementById("stat-refreshed"),
  filtersForm: document.getElementById("filters"),
  qInput: document.getElementById("filter-q"),
  typeButtons: Array.from(document.querySelectorAll("[data-type]")),
  sortSelect: document.getElementById("filter-sort"),
  yearInput: document.getElementById("filter-year"),
  yearFromInput: document.getElementById("filter-year-from"),
  yearToInput: document.getElementById("filter-year-to"),
  decadeSelect: document.getElementById("filter-decade"),
  genreModeButtons: Array.from(document.querySelectorAll("[data-genre-mode]")),
  minSourcesSelect: document.getElementById("filter-min-sources"),
  minScoreInput: document.getElementById("filter-min-score"),
  maxScoreInput: document.getElementById("filter-max-score"),
  votesSourceSelect: document.getElementById("filter-votes-source"),
  minVotesInput: document.getElementById("filter-min-votes"),
  advancedFilters: document.getElementById("advanced-filters"),
  advancedCount: document.getElementById("advanced-count"),
  sourceChips: Array.from(document.querySelectorAll(".source-chip")),
  sourceModeButtons: Array.from(
    document.querySelectorAll("[data-source-mode]"),
  ),
  resetButton: document.getElementById("reset-filters"),
  presetSelect: document.getElementById("preset-select"),
  presetDirty: document.getElementById("preset-dirty"),
  presetResetButton: document.getElementById("preset-reset-button"),
  presetSaveButton: document.getElementById("preset-save-button"),
  presetManageButton: document.getElementById("preset-manage-button"),
  presetDialog: document.getElementById("preset-dialog"),
  presetDialogClose: document.getElementById("preset-dialog-close"),
  presetForm: document.getElementById("preset-form"),
  presetName: document.getElementById("preset-name"),
  presetNameLabel: document.getElementById("preset-name-label"),
  presetFormError: document.getElementById("preset-form-error"),
  presetSaveSubmit: document.getElementById("preset-save-submit"),
  presetEditCancel: document.getElementById("preset-edit-cancel"),
  presetList: document.getElementById("preset-list"),
  presetEmpty: document.getElementById("preset-empty"),
  presetCount: document.getElementById("preset-count"),
  limitSelect: document.getElementById("filter-limit"),
  resultSummary: document.getElementById("result-summary"),
  errorBanner: document.getElementById("error-banner"),
  errorText: document.getElementById("error-text"),
  retryButton: document.getElementById("retry-button"),
  cards: document.getElementById("cards"),
  emptyState: document.getElementById("empty-state"),
  emptyTitle: document.getElementById("empty-title"),
  emptyText: document.getElementById("empty-text"),
  emptyActions: document.getElementById("empty-actions"),
  pagination: document.getElementById("pagination"),
  skippedSummary: document.getElementById("skipped-summary"),
  skippedError: document.getElementById("skipped-error"),
  skippedErrorText: document.getElementById("skipped-error-text"),
  skippedRetryButton: document.getElementById("skipped-retry-button"),
  skippedCards: document.getElementById("skipped-cards"),
  skippedEmpty: document.getElementById("skipped-empty"),
  skippedBackButton: document.getElementById("skipped-back-button"),
  profileError: document.getElementById("profile-error"),
  profileErrorText: document.getElementById("profile-error-text"),
  profileRetryButton: document.getElementById("profile-retry-button"),
  profileContent: document.getElementById("profile-content"),
  profileStats: document.getElementById("profile-stats"),
  profileSites: document.getElementById("profile-sites"),
  profileKinds: document.getElementById("profile-kinds"),
  profileDistribution: document.getElementById("profile-distribution"),
  profileDecades: document.getElementById("profile-decades"),
  profileStatuses: document.getElementById("profile-statuses"),
  profileRefreshNote: document.getElementById("profile-refresh-note"),
  syncSection: document.getElementById("hosted-sync-section"),
  syncStatus: document.getElementById("sync-status"),
  tokenForm: document.getElementById("token-form"),
  tokenLabel: document.getElementById("token-label"),
  syncConsentRow: document.getElementById("sync-consent-row"),
  syncConsent: document.getElementById("sync-consent"),
  createTokenButton: document.getElementById("create-token-button"),
  syncTokenError: document.getElementById("sync-token-error"),
  tokenReveal: document.getElementById("token-reveal"),
  tokenRevealValue: document.getElementById("token-reveal-value"),
  tokenCommand: document.getElementById("token-command"),
  copyTokenCommand: document.getElementById("copy-token-command"),
  dismissTokenReveal: document.getElementById("dismiss-token-reveal"),
  tokenList: document.getElementById("token-list"),
  deleteDataButton: document.getElementById("delete-data-button"),
  deleteDataDialog: document.getElementById("delete-data-dialog"),
  cancelDeleteDataButton: document.getElementById("cancel-delete-data-button"),
  confirmDeleteDataButton: document.getElementById(
    "confirm-delete-data-button",
  ),
  detailDialog: document.getElementById("detail-dialog"),
  detailBody: document.getElementById("detail-body"),
  detailClose: document.getElementById("detail-close"),
  toast: document.getElementById("toast"),
  toastText: document.getElementById("toast-text"),
  toastAction: document.getElementById("toast-action"),
};

const multiSelects = MULTI_SELECT_CONFIGS.map((config) => {
  const root = document.getElementById(config.id);
  return {
    ...config,
    root,
    trigger: root.querySelector(".multi-trigger"),
    panel: root.querySelector(".multi-panel"),
  };
});
const rangeInputs = RANGE_FILTERS.map((range) => ({
  ...range,
  minEl: document.getElementById(range.minId),
  maxEl: document.getElementById(range.maxId),
}));

let state = buildDefaultState();
let meta = null;
let currentPage = null;
let currentSkipped = null;
let activeRequest = 0;
let searchTimer = 0;
let lastTrigger = null;

const CLERK_JS_MAJOR = "6";
let hostedMode = false;
let hostedConfig = null;
let clerk = null;
let currentUser = null;
let currentAccount = null;
let hostedAuthGeneration = 0;
let requiredConsentVersion = 1;
let presets = [];
let activePresetId = null;
let editingPresetId = null;
let confirmDeletePresetId = null;
let presetSaving = false;
let eventsBound = false;
let suppressCriteriaSave = false;
let criteriaDirty = false;
let criteriaSaveTimer = 0;
let pendingCriteria = null;
let criteriaSaveFailed = false;
let criteriaSaveInFlight = null;
const skippedRecordCache = new Map();
const pendingSkipDesired = new Map();
const skipRequestChains = new Map();

/* ---------- DOM helpers ---------- */

function appendChildren(node, children) {
  if (children === undefined || children === null || children === false) return;
  if (Array.isArray(children)) {
    for (const child of children) appendChildren(node, child);
    return;
  }
  if (children instanceof Node) {
    node.appendChild(children);
    return;
  }
  node.appendChild(document.createTextNode(String(children)));
}

function h(tag, props, children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = String(value);
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "events") {
        for (const [eventName, handler] of Object.entries(value)) {
          node.addEventListener(eventName, handler);
        }
      } else if (key === "attrs") {
        for (const [attr, attrValue] of Object.entries(value)) {
          if (
            attrValue === undefined ||
            attrValue === null ||
            attrValue === false
          )
            continue;
          node.setAttribute(attr, String(attrValue));
        }
      } else if (key === "style") {
        for (const [prop, propValue] of Object.entries(value)) {
          node.style.setProperty(prop, propValue);
        }
      } else if (key in node) {
        node[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function setChildren(node, ...children) {
  node.replaceChildren();
  appendChildren(node, children);
}

/* ---------- Formatting ---------- */

function fmtScore(value, digits = 1) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

function fmtCompact(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function fmtNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat().format(value);
}

function toDate(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtDate(iso) {
  const date = toDate(iso);
  if (!date) return "Never";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function fmtDateTime(iso) {
  const date = toDate(iso);
  if (!date) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function fmtFullDateTime(iso) {
  const date = toDate(iso);
  if (!date) return "Never";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function kindLabel(kind) {
  return kind === "tv" ? "TV series" : "Film";
}

function runtimeText(minutes) {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0)
    return "";
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours === 0) return `${mins}m`;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

function initialOf(title) {
  const trimmed = (title ?? "").trim();
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : "?";
}

function posterTone(title) {
  const text = title ?? "";
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return hash % 6;
}

function safeImageUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function safeLinkUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function errorMessage(error) {
  return error instanceof Error && error.message
    ? error.message
    : String(error);
}

/* ---------- URL state ---------- */

function validYear(raw) {
  if (raw === null || raw === undefined) return undefined;
  const text = String(raw).trim();
  if (!/^\d{4}$/.test(text)) return undefined;
  const year = Number(text);
  return year >= 1800 && year <= 2200 ? year : undefined;
}

function validScore(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "")
    return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 10
    ? value
    : undefined;
}

function validNumberInRange(raw, min, max) {
  if (raw === null || raw === undefined || String(raw).trim() === "")
    return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max
    ? value
    : undefined;
}

function validDecade(raw) {
  if (raw === null || raw === undefined || !/^\d{4}$/.test(String(raw).trim()))
    return undefined;
  const value = Number(raw);
  return value >= 1800 && value <= 2190 && value % 10 === 0 ? value : undefined;
}

function validVotes(raw) {
  if (raw === null || raw === undefined || !/^\d+$/.test(String(raw).trim()))
    return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
    ? value
    : undefined;
}

function trimNumber(raw) {
  return String(Number(raw));
}

function readListParam(params, keys, maxLength = 80) {
  const values = [];
  for (const key of keys) {
    for (const raw of params.getAll(key)) {
      for (const part of raw.split(",")) {
        const value = part.trim().slice(0, maxLength);
        if (value === "") continue;
        if (!values.some((item) => item.toLowerCase() === value.toLowerCase()))
          values.push(value);
      }
    }
  }
  return values.slice(0, 40);
}

function readStateFromParams(params) {
  const next = buildDefaultState();
  const view = params.get("view");
  next.view = view === "profile" || view === "skipped" ? view : "picks";
  next.q = (params.get("q") ?? "").trim().slice(0, 200);
  const type = params.get("type");
  if (type === "film" || type === "tv") next.type = type;

  const year = validYear(params.get("year"));
  if (year !== undefined) next.year = String(year);
  // Migrate legacy exclusive after/before links to inclusive yearFrom/yearTo.
  let yearFrom = validYear(params.get("yearFrom"));
  const legacyAfter = validYear(params.get("after"));
  if (yearFrom === undefined && legacyAfter !== undefined && legacyAfter < 2200)
    yearFrom = legacyAfter + 1;
  if (yearFrom !== undefined) next.yearFrom = String(yearFrom);
  let yearTo = validYear(params.get("yearTo"));
  const legacyBefore = validYear(params.get("before"));
  if (yearTo === undefined && legacyBefore !== undefined && legacyBefore > 1800)
    yearTo = legacyBefore - 1;
  if (yearTo !== undefined) next.yearTo = String(yearTo);
  const decade = validDecade(params.get("decade"));
  if (decade !== undefined) next.decade = String(decade);

  next.genres = readListParam(params, ["genres", "genre"], 60);
  next.genreMode = params.get("genreMode") === "all" ? "all" : "any";
  next.excludeGenres = readListParam(
    params,
    ["excludeGenres", "excludeGenre"],
    60,
  );
  next.countries = readListParam(params, ["countries", "country"], 80);
  next.excludeCountries = readListParam(
    params,
    ["excludeCountries", "excludeCountry"],
    80,
  );

  for (const range of RANGE_FILTERS) {
    const minValue = validNumberInRange(
      params.get(`min${range.key}`),
      range.min,
      range.max,
    );
    let maxValue = validNumberInRange(
      params.get(`max${range.key}`),
      range.min,
      range.max,
    );
    if (minValue !== undefined && maxValue !== undefined && minValue > maxValue)
      maxValue = undefined;
    if (minValue !== undefined) next[`min${range.key}`] = trimNumber(minValue);
    if (maxValue !== undefined) next[`max${range.key}`] = trimNumber(maxValue);
  }
  const minVotes = validVotes(params.get("minVotes"));
  if (minVotes !== undefined) next.minVotes = String(minVotes);
  const votesSource = params.get("votesSource");
  if (votesSource && VOTES_SOURCES.includes(votesSource))
    next.votesSource = votesSource;

  const sources = readListParam(params, ["source", "sources"], 20).map((site) =>
    site.toLowerCase(),
  );
  next.sources = sources.filter((site) => SITE_META[site]);
  next.sourceMode = params.get("sourceMode") === "all" ? "all" : "any";
  const minSources = params.get("minSources");
  if (minSources !== null && /^[0-6]$/.test(minSources.trim()))
    next.minSources = minSources.trim();
  const minScore = validScore(params.get("minScore"));
  if (minScore !== undefined) next.minScore = trimNumber(minScore);
  const maxScore = validScore(params.get("maxScore"));
  if (maxScore !== undefined) next.maxScore = trimNumber(maxScore);
  const sort = params.get("sort");
  if (sort && SORTS.includes(sort)) next.sort = sort;
  const limit = Number(params.get("limit"));
  if ([24, 48, 96].includes(limit)) next.limit = limit;
  const page = Number(params.get("page"));
  if (Number.isInteger(page) && page >= 1 && page <= 100000) next.page = page;
  return next;
}

function readStateFromUrl() {
  return readStateFromParams(new URLSearchParams(window.location.search));
}

const CRITERIA_STORAGE_KEY = "moviesync.recs.criteria.v1";
const PRESETS_STORAGE_KEY = "moviesync.recs.presets.v1";
const MAX_PRESETS = 30;
const MAX_PRESET_NAME = 60;
const CRITERIA_KEYS = [
  "q",
  "type",
  "sort",
  "limit",
  "year",
  "yearFrom",
  "yearTo",
  "after",
  "before",
  "decade",
  "genres",
  "genre",
  "genreMode",
  "excludeGenres",
  "excludeGenre",
  "countries",
  "country",
  "excludeCountries",
  "excludeCountry",
  "source",
  "sources",
  "sourceMode",
  "minSources",
  "minScore",
  "maxScore",
  "minVotes",
  "votesSource",
  ...RANGE_FILTERS.flatMap((range) => [`min${range.key}`, `max${range.key}`]),
];

function urlHasExplicitCriteria(params) {
  return CRITERIA_KEYS.some((key) => params.has(key));
}

function criteriaParamsFromState() {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.type) params.set("type", state.type);
  if (state.year) params.set("year", state.year);
  if (state.yearFrom) params.set("yearFrom", state.yearFrom);
  if (state.yearTo) params.set("yearTo", state.yearTo);
  if (state.decade) params.set("decade", state.decade);
  for (const genre of state.genres) params.append("genres", genre);
  if (state.genres.length > 0 && state.genreMode === "all")
    params.set("genreMode", "all");
  for (const genre of state.excludeGenres)
    params.append("excludeGenres", genre);
  for (const country of state.countries) params.append("countries", country);
  for (const country of state.excludeCountries)
    params.append("excludeCountries", country);
  for (const site of state.sources) params.append("source", site);
  if (state.sourceMode === "all") params.set("sourceMode", "all");
  if (state.minSources) params.set("minSources", state.minSources);
  if (state.minScore) params.set("minScore", state.minScore);
  if (state.maxScore) params.set("maxScore", state.maxScore);
  for (const range of RANGE_FILTERS) {
    if (state[`min${range.key}`])
      params.set(`min${range.key}`, state[`min${range.key}`]);
    if (state[`max${range.key}`])
      params.set(`max${range.key}`, state[`max${range.key}`]);
  }
  if (state.minVotes) params.set("minVotes", state.minVotes);
  if (state.votesSource !== "any") params.set("votesSource", state.votesSource);
  if (state.sort !== "score") params.set("sort", state.sort);
  if (state.limit !== DEFAULT_STATE.limit)
    params.set("limit", String(state.limit));
  return params;
}

function stateToSearchParams() {
  const params = new URLSearchParams();
  if (state.view === "profile" || state.view === "skipped")
    params.set("view", state.view);
  for (const [key, value] of criteriaParamsFromState()) {
    params.append(key, value);
  }
  if (state.page > 1) params.set("page", String(state.page));
  return params;
}

function storedCriteriaState(raw, view) {
  const stored = readStateFromParams(new URLSearchParams(raw));
  stored.view = view;
  stored.page = 1;
  return stored;
}

function saveSearchCriteria() {
  const raw = criteriaParamsFromState().toString();
  if (hostedMode) {
    if (!criteriaDirty || suppressCriteriaSave) return;
    queueCriteriaSave(raw);
    return;
  }
  try {
    window.localStorage.setItem(CRITERIA_STORAGE_KEY, raw);
  } catch {
    // Storage can be unavailable (private mode, disabled cookies); ignore.
  }
}

function markCriteriaDirty() {
  criteriaDirty = true;
}

function queueCriteriaSave(raw) {
  pendingCriteria = raw;
  window.clearTimeout(criteriaSaveTimer);
  criteriaSaveTimer = window.setTimeout(() => {
    void flushCriteriaSave(false);
  }, 250);
}

async function flushCriteriaSave(keepalive) {
  if (!hostedMode || pendingCriteria === null) return;
  const value = pendingCriteria;
  pendingCriteria = null;
  window.clearTimeout(criteriaSaveTimer);
  const previous = criteriaSaveInFlight;
  const task = (async () => {
    if (previous) await previous;
    try {
      const response = await fetch("/api/me/criteria", {
        method: "PUT",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(await hostedAuthHeaders()),
        },
        body: JSON.stringify({ criteria: value }),
        cache: "no-store",
        keepalive: Boolean(keepalive),
      });
      if (response.status === 401) {
        showSignedOutView();
        return;
      }
      if (!response.ok) throw new Error("criteria save failed");
      criteriaSaveFailed = false;
      if (pendingCriteria === null) criteriaDirty = false;
    } catch {
      if (!criteriaSaveFailed) {
        criteriaSaveFailed = true;
        showToast("Could not save filter preferences.");
      }
    }
  })();
  criteriaSaveInFlight = task;
  try {
    await task;
  } finally {
    if (criteriaSaveInFlight === task) criteriaSaveInFlight = null;
  }
}

async function pauseCriteriaSync() {
  const paused = { pending: pendingCriteria, dirty: criteriaDirty };
  pendingCriteria = null;
  window.clearTimeout(criteriaSaveTimer);
  if (criteriaSaveInFlight) await criteriaSaveInFlight;
  return paused;
}

function resumeCriteriaSync(paused) {
  if (!hostedMode) return;
  if (paused.pending !== null) {
    criteriaDirty = true;
    queueCriteriaSave(paused.pending);
    return;
  }
  if (paused.dirty) {
    criteriaDirty = true;
    queueCriteriaSave(criteriaParamsFromState().toString());
  }
}

function loadStoredCriteriaState(view) {
  let raw;
  try {
    raw = window.localStorage.getItem(CRITERIA_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  return storedCriteriaState(raw, view);
}

/* ---------- Filter presets ---------- */

function sanitizePreset(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : null;
  const name =
    typeof raw.name === "string"
      ? raw.name.trim().slice(0, MAX_PRESET_NAME)
      : "";
  const criteria = typeof raw.criteria === "string" ? raw.criteria : null;
  if (!id || name === "" || criteria === null) return null;
  const preset = { id, name, criteria };
  if (typeof raw.createdAt === "string") preset.createdAt = raw.createdAt;
  if (typeof raw.updatedAt === "string") preset.updatedAt = raw.updatedAt;
  return preset;
}

function presetById(id) {
  return presets.find((preset) => preset.id === id) ?? null;
}

function activePreset() {
  return activePresetId ? presetById(activePresetId) : null;
}

function currentCriteriaString() {
  return criteriaParamsFromState().toString();
}

function isActivePresetDirty() {
  const preset = activePreset();
  return Boolean(preset) && currentCriteriaString() !== preset.criteria;
}

function loadLocalPresetState() {
  try {
    const raw = window.localStorage.getItem(PRESETS_STORAGE_KEY);
    if (raw === null) {
      presets = [];
      activePresetId = null;
      return;
    }
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.presets) ? parsed.presets : [];
    presets = list.map(sanitizePreset).filter(Boolean).slice(0, MAX_PRESETS);
    const savedActive =
      typeof parsed?.activePresetId === "string" ? parsed.activePresetId : null;
    activePresetId = presets.some((preset) => preset.id === savedActive)
      ? savedActive
      : null;
  } catch {
    presets = [];
    activePresetId = null;
  }
}

function saveLocalPresetState() {
  try {
    window.localStorage.setItem(
      PRESETS_STORAGE_KEY,
      JSON.stringify({ presets, activePresetId }),
    );
  } catch {
    // Storage can be unavailable (private mode, disabled cookies); ignore.
  }
}

function applyAccountPresets(account) {
  const list = Array.isArray(account?.presets) ? account.presets : [];
  presets = list.map(sanitizePreset).filter(Boolean).slice(0, MAX_PRESETS);
  const savedActive =
    typeof account?.activePresetId === "string" ? account.activePresetId : null;
  activePresetId = presets.some((preset) => preset.id === savedActive)
    ? savedActive
    : null;
  renderPresetOptions();
}

function localPresetId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
    return crypto.randomUUID();
  return `preset-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function ensureUniquePresetName(name, exceptId = null) {
  const wanted = name.trim().toLowerCase();
  return !presets.some(
    (preset) => preset.id !== exceptId && preset.name.toLowerCase() === wanted,
  );
}

function describePresetCriteria(raw) {
  const params = new URLSearchParams(raw);
  let count = 0;
  for (const key of new Set(params.keys())) count += params.getAll(key).length;
  if (count === 0) return "Default filters";
  return `${count} filter${count === 1 ? "" : "s"}`;
}

function updatePresetIndicators() {
  if (!els.presetSelect) return;
  const preset = activePreset();
  const selectedId = preset ? preset.id : "";
  if (els.presetSelect.value !== selectedId) {
    els.presetSelect.value = selectedId;
  }
  const dirty = isActivePresetDirty();
  if (els.presetDirty) els.presetDirty.hidden = !dirty;
  if (els.presetResetButton) els.presetResetButton.hidden = !dirty;
}

function renderPresetOptions() {
  if (!els.presetSelect) return;
  if (activePresetId !== null && !presetById(activePresetId)) {
    activePresetId = null;
  }
  const options = [
    h("option", { attrs: { value: "" }, text: "Custom filters" }),
  ];
  for (const preset of presets) {
    options.push(
      h("option", { attrs: { value: preset.id }, text: preset.name }),
    );
  }
  els.presetSelect.replaceChildren(...options);
  els.presetSelect.value = activePreset()?.id ?? "";
  updatePresetIndicators();
}

function clearPresetFormError() {
  if (!els.presetFormError) return;
  els.presetFormError.textContent = "";
  els.presetFormError.hidden = true;
}

function showPresetFormError(message) {
  if (!els.presetFormError) return;
  els.presetFormError.textContent = message;
  els.presetFormError.hidden = false;
}

function setPresetFormMode() {
  const editing = editingPresetId ? presetById(editingPresetId) : null;
  if (!els.presetNameLabel) return;
  if (editing) {
    els.presetNameLabel.textContent = "Rename preset";
    els.presetSaveSubmit.textContent = "Save name";
    els.presetEditCancel.hidden = false;
  } else {
    els.presetNameLabel.textContent = "Preset name";
    els.presetSaveSubmit.textContent = "Save preset";
    els.presetEditCancel.hidden = true;
  }
}

function setPresetDialogOpen(open) {
  if (!els.presetDialog) return;
  if (open) {
    if (!els.presetDialog.open) {
      if (typeof els.presetDialog.showModal === "function") {
        els.presetDialog.showModal();
      } else {
        els.presetDialog.setAttribute("open", "");
      }
    }
  } else if (els.presetDialog.open) {
    els.presetDialog.close();
  } else {
    els.presetDialog.removeAttribute("open");
  }
}

function openPresetDialog(focusName = false) {
  editingPresetId = null;
  confirmDeletePresetId = null;
  clearPresetFormError();
  els.presetName.value = "";
  setPresetFormMode();
  renderPresetDialogList();
  setPresetDialogOpen(true);
  if (focusName) els.presetName.focus();
}

function closePresetDialog() {
  setPresetDialogOpen(false);
}

function resetPresetEditState() {
  editingPresetId = null;
  confirmDeletePresetId = null;
  clearPresetFormError();
  if (els.presetName) els.presetName.value = "";
  setPresetFormMode();
}

function beginPresetRename(presetId) {
  const preset = presetById(presetId);
  if (!preset) return;
  editingPresetId = preset.id;
  confirmDeletePresetId = null;
  clearPresetFormError();
  els.presetName.value = preset.name;
  setPresetFormMode();
  renderPresetDialogList();
  els.presetName.focus();
  els.presetName.select();
}

function cancelPresetEdit() {
  resetPresetEditState();
  renderPresetDialogList();
}

function renderPresetDialogList() {
  if (!els.presetList) return;
  els.presetEmpty.hidden = presets.length > 0;
  els.presetList.hidden = presets.length === 0;
  if (els.presetCount) {
    els.presetCount.textContent = `${presets.length} / ${MAX_PRESETS}`;
  }
  if (presets.length === 0) {
    els.presetList.replaceChildren();
    return;
  }
  const rows = presets.map((preset) => {
    const isActive = preset.id === activePresetId;
    const dirty = isActive && isActivePresetDirty();
    const meta = h("div", { class: "preset-row-meta" }, [
      h("span", { class: "preset-row-name", text: preset.name }),
      isActive
        ? h("span", {
            class: "preset-badge",
            text: dirty ? "Active · edited" : "Active",
          })
        : null,
      h("span", {
        class: "preset-row-summary",
        text: describePresetCriteria(preset.criteria),
      }),
    ]);
    let actions;
    if (confirmDeletePresetId === preset.id) {
      actions = h("div", { class: "preset-row-actions" }, [
        h("span", { class: "preset-confirm-label", text: "Delete preset?" }),
        h("button", {
          class: "btn btn-danger",
          type: "button",
          text: "Delete",
          events: {
            click: () => {
              void confirmPresetDelete(preset.id);
            },
          },
        }),
        h("button", {
          class: "btn",
          type: "button",
          text: "Cancel",
          events: {
            click: () => {
              confirmDeletePresetId = null;
              renderPresetDialogList();
            },
          },
        }),
      ]);
    } else {
      actions = h("div", { class: "preset-row-actions" }, [
        h("button", {
          class: "btn",
          type: "button",
          text: "Use",
          attrs: { "aria-label": `Use preset ${preset.name}` },
          events: {
            click: () => {
              void (async () => {
                const ok = await selectPreset(preset.id);
                if (ok) closePresetDialog();
              })();
            },
          },
        }),
        h("button", {
          class: "btn",
          type: "button",
          text: "Update filters",
          attrs: { title: "Replace this preset with the current filters" },
          events: {
            click: () => {
              void updatePresetCriteriaFromCurrent(preset.id);
            },
          },
        }),
        h("button", {
          class: "btn",
          type: "button",
          text: "Rename",
          events: { click: () => beginPresetRename(preset.id) },
        }),
        h("button", {
          class: "btn",
          type: "button",
          text: "Delete",
          attrs: { "aria-label": `Delete preset ${preset.name}` },
          events: {
            click: () => {
              confirmDeletePresetId = preset.id;
              renderPresetDialogList();
            },
          },
        }),
      ]);
    }
    return h("div", { class: `preset-row${isActive ? " is-active" : ""}` }, [
      meta,
      actions,
    ]);
  });
  els.presetList.replaceChildren(...rows);
}

function applyCriteriaState(rawCriteria) {
  const previousView = state.view;
  state = storedCriteriaState(rawCriteria, previousView);
  state.page = 1;
  window.clearTimeout(searchTimer);
  closeAllMultiPanels();
  els.advancedFilters.open = advancedFilterCount() > 0;
  const previousSuppress = suppressCriteriaSave;
  suppressCriteriaSave = true;
  syncControls();
  syncUrl("replace");
  suppressCriteriaSave = previousSuppress;
  hideError();
  if (state.view === "profile") void loadProfile();
  else if (state.view === "skipped") void loadSkipped();
  else void loadRecommendations();
}

async function createPresetInStore(name, criteria) {
  const trimmed = name.trim();
  if (trimmed === "") throw new Error("Preset name is required.");
  if (trimmed.length > MAX_PRESET_NAME) {
    throw new Error(
      `Preset name must be at most ${MAX_PRESET_NAME} characters.`,
    );
  }
  if (!ensureUniquePresetName(trimmed)) {
    throw new Error("Preset name already exists.");
  }
  if (presets.length >= MAX_PRESETS) {
    throw new Error("Preset limit reached.");
  }
  if (hostedMode) {
    const generation = hostedAuthGeneration;
    const result = await apiSend("/api/me/presets", "POST", {
      name: trimmed,
      criteria,
    });
    if (generation !== hostedAuthGeneration) return null;
    const preset = sanitizePreset(result?.preset);
    if (!preset) throw new Error("Could not save preset.");
    presets = [...presets, preset];
    renderPresetOptions();
    if (els.presetDialog?.open) renderPresetDialogList();
    return preset;
  }
  const preset = { id: localPresetId(), name: trimmed, criteria };
  presets = [...presets, preset];
  saveLocalPresetState();
  renderPresetOptions();
  if (els.presetDialog?.open) renderPresetDialogList();
  return preset;
}

async function updatePresetInStore(presetId, patch) {
  const existing = presetById(presetId);
  if (!existing) throw new Error("Preset not found.");
  const nextPatch = { ...patch };
  if (nextPatch.name !== undefined) {
    const trimmed = nextPatch.name.trim();
    if (trimmed === "") throw new Error("Preset name is required.");
    if (trimmed.length > MAX_PRESET_NAME) {
      throw new Error(
        `Preset name must be at most ${MAX_PRESET_NAME} characters.`,
      );
    }
    if (!ensureUniquePresetName(trimmed, presetId)) {
      throw new Error("Preset name already exists.");
    }
    nextPatch.name = trimmed;
  }
  if (hostedMode) {
    const generation = hostedAuthGeneration;
    const result = await apiSend(
      `/api/me/presets/${encodeURIComponent(presetId)}`,
      "PUT",
      nextPatch,
    );
    if (generation !== hostedAuthGeneration) return null;
    const updated = sanitizePreset(result?.preset);
    if (!updated) throw new Error("Could not update preset.");
    presets = presets.map((preset) =>
      preset.id === presetId ? updated : preset,
    );
    renderPresetOptions();
    if (els.presetDialog?.open) renderPresetDialogList();
    return updated;
  }
  const updated = { ...existing, ...nextPatch };
  presets = presets.map((preset) =>
    preset.id === presetId ? updated : preset,
  );
  saveLocalPresetState();
  renderPresetOptions();
  if (els.presetDialog?.open) renderPresetDialogList();
  return updated;
}

async function deletePresetInStore(presetId) {
  const existing = presetById(presetId);
  if (!existing) return false;
  if (hostedMode) {
    const generation = hostedAuthGeneration;
    const result = await apiSend(
      `/api/me/presets/${encodeURIComponent(presetId)}`,
      "DELETE",
    );
    if (generation !== hostedAuthGeneration) return false;
    presets = presets.filter((preset) => preset.id !== presetId);
    const nextActive =
      typeof result?.activePresetId === "string"
        ? result.activePresetId
        : activePresetId === presetId
          ? null
          : activePresetId;
    activePresetId = presets.some((preset) => preset.id === nextActive)
      ? nextActive
      : null;
    renderPresetOptions();
    if (els.presetDialog?.open) renderPresetDialogList();
    return true;
  }
  presets = presets.filter((preset) => preset.id !== presetId);
  if (activePresetId === presetId) activePresetId = null;
  saveLocalPresetState();
  renderPresetOptions();
  if (els.presetDialog?.open) renderPresetDialogList();
  return true;
}

async function clearActivePresetInStore() {
  if (activePresetId === null) return;
  if (hostedMode) {
    const generation = hostedAuthGeneration;
    const result = await apiSend("/api/me/active-preset", "PUT", {
      presetId: null,
    });
    if (generation !== hostedAuthGeneration) return;
    activePresetId =
      typeof result?.activePresetId === "string" ? result.activePresetId : null;
  } else {
    activePresetId = null;
    saveLocalPresetState();
  }
  renderPresetOptions();
  if (els.presetDialog?.open) renderPresetDialogList();
}

async function activatePresetInStore(presetId) {
  const preset = presetById(presetId);
  if (!preset) throw new Error("Preset not found.");
  if (hostedMode) {
    const generation = hostedAuthGeneration;
    const paused = await pauseCriteriaSync();
    let result;
    try {
      result = await apiSend("/api/me/active-preset", "PUT", {
        presetId,
      });
    } catch (error) {
      if (generation === hostedAuthGeneration) resumeCriteriaSync(paused);
      throw error;
    }
    if (generation !== hostedAuthGeneration) return null;
    activePresetId =
      typeof result?.activePresetId === "string"
        ? result.activePresetId
        : presetId;
    criteriaDirty = false;
    pendingCriteria = null;
    window.clearTimeout(criteriaSaveTimer);
    return preset;
  }
  activePresetId = presetId;
  saveLocalPresetState();
  return preset;
}

async function selectPreset(presetId) {
  try {
    const preset = await activatePresetInStore(presetId);
    if (!preset) return false;
    applyCriteriaState(preset.criteria);
    return true;
  } catch (error) {
    renderPresetOptions();
    showToast(errorMessage(error));
    return false;
  }
}

async function resetPresetChanges() {
  const preset = activePreset();
  if (!preset) return;
  await selectPreset(preset.id);
}

async function updatePresetCriteriaFromCurrent(presetId) {
  clearPresetFormError();
  try {
    const updated = await updatePresetInStore(presetId, {
      criteria: currentCriteriaString(),
    });
    if (!updated) return;
    if (hostedMode && activePresetId === presetId) {
      const generation = hostedAuthGeneration;
      const paused = await pauseCriteriaSync();
      let result;
      try {
        result = await apiSend("/api/me/active-preset", "PUT", {
          presetId,
        });
      } catch (error) {
        if (generation === hostedAuthGeneration) resumeCriteriaSync(paused);
        throw error;
      }
      if (generation !== hostedAuthGeneration) return;
      activePresetId =
        typeof result?.activePresetId === "string"
          ? result.activePresetId
          : presetId;
      criteriaDirty = false;
      pendingCriteria = null;
      window.clearTimeout(criteriaSaveTimer);
    }
    updatePresetIndicators();
    renderPresetDialogList();
    showToast("Preset updated.");
  } catch (error) {
    showPresetFormError(errorMessage(error));
  }
}

async function confirmPresetDelete(presetId) {
  clearPresetFormError();
  try {
    const deleted = await deletePresetInStore(presetId);
    if (!deleted) return;
    confirmDeletePresetId = null;
    if (editingPresetId === presetId) resetPresetEditState();
    renderPresetDialogList();
    showToast("Preset deleted.");
  } catch (error) {
    showPresetFormError(errorMessage(error));
  }
}

async function handlePresetFormSubmit(event) {
  event.preventDefault();
  if (presetSaving) return;
  clearPresetFormError();
  const name = els.presetName.value.trim();
  presetSaving = true;
  els.presetSaveSubmit.disabled = true;
  try {
    if (editingPresetId) {
      const updated = await updatePresetInStore(editingPresetId, { name });
      if (!updated) return;
      resetPresetEditState();
      renderPresetDialogList();
      renderPresetOptions();
      showToast("Preset renamed.");
      return;
    }
    const created = await createPresetInStore(name, currentCriteriaString());
    if (!created) return;
    const ok = await selectPreset(created.id);
    if (ok) {
      resetPresetEditState();
      closePresetDialog();
      showToast("Preset saved.");
    }
  } catch (error) {
    showPresetFormError(errorMessage(error));
  } finally {
    presetSaving = false;
    els.presetSaveSubmit.disabled = false;
  }
}

function syncUrl(mode = "push") {
  const query = stateToSearchParams().toString();
  const url = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  if (mode === "replace") window.history.replaceState({}, "", url);
  else window.history.pushState({}, "", url);
  saveSearchCriteria();
  updatePresetIndicators();
}

function apiParamsFromState() {
  const params = criteriaParamsFromState();
  params.set("limit", String(state.limit));
  params.set("offset", String((state.page - 1) * state.limit));
  return params;
}

function hasActiveFilters() {
  return Boolean(
    state.q ||
      state.type ||
      state.year ||
      state.yearFrom ||
      state.yearTo ||
      state.decade ||
      state.genres.length > 0 ||
      state.excludeGenres.length > 0 ||
      state.countries.length > 0 ||
      state.excludeCountries.length > 0 ||
      state.sources.length > 0 ||
      state.minSources ||
      state.minScore ||
      state.maxScore ||
      state.minVotes ||
      state.votesSource !== "any" ||
      RANGE_FILTERS.some(
        (range) => state[`min${range.key}`] || state[`max${range.key}`],
      ) ||
      state.sort !== "score",
  );
}

function advancedFilterCount() {
  let count = 0;
  if (state.year) count += 1;
  if (state.excludeGenres.length > 0) count += 1;
  if (state.countries.length > 0) count += 1;
  if (state.excludeCountries.length > 0) count += 1;
  for (const range of RANGE_FILTERS) {
    if (state[`min${range.key}`] || state[`max${range.key}`]) count += 1;
  }
  if (state.minVotes || state.votesSource !== "any") count += 1;
  return count;
}

function clientValidationError() {
  if (
    state.yearFrom &&
    state.yearTo &&
    Number(state.yearFrom) > Number(state.yearTo)
  ) {
    return "Year from can't be later than Year to.";
  }
  if (
    state.minScore &&
    state.maxScore &&
    Number(state.minScore) > Number(state.maxScore)
  ) {
    return "Min score can't be higher than Max score.";
  }
  for (const range of RANGE_FILTERS) {
    const minValue = state[`min${range.key}`];
    const maxValue = state[`max${range.key}`];
    if (minValue && maxValue && Number(minValue) > Number(maxValue)) {
      return `Minimum ${range.label} can't be higher than maximum.`;
    }
  }
  return null;
}

/* ---------- API ---------- */

async function hostedAuthHeaders() {
  if (!hostedMode || !clerk) return {};
  try {
    const token = await clerk.session?.getToken?.();
    return token ? { authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

function unreachableMessage() {
  return hostedMode
    ? "Could not reach Moviesync. Check your connection and try again."
    : "Could not reach the local Moviesync server. Is it still running?";
}

function handleApiUnauthorized() {
  if (hostedMode) showSignedOutView();
}

async function apiGet(path) {
  let response;
  try {
    response = await fetch(path, {
      headers: {
        accept: "application/json",
        ...(await hostedAuthHeaders()),
      },
      cache: "no-store",
    });
  } catch {
    throw new Error(unreachableMessage());
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (response.status === 401) handleApiUnauthorized();
    const message =
      payload && typeof payload.error === "string"
        ? payload.error
        : `Request failed with HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

async function apiSend(path, method, body, options = {}) {
  let response;
  try {
    const init = {
      method,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(await hostedAuthHeaders()),
      },
      cache: "no-store",
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (options.keepalive) init.keepalive = true;
    response = await fetch(path, init);
  } catch {
    throw new Error(unreachableMessage());
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    if (response.status === 401) handleApiUnauthorized();
    const message =
      payload && typeof payload.error === "string"
        ? payload.error
        : `Request failed with HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

/* ---------- Toast ---------- */

let toastTimer = 0;

function hideToast() {
  window.clearTimeout(toastTimer);
  els.toast.hidden = true;
}

function showToast(message, actionLabel, action) {
  window.clearTimeout(toastTimer);
  els.toastText.textContent = message;
  if (actionLabel && typeof action === "function") {
    els.toastAction.textContent = actionLabel;
    els.toastAction.hidden = false;
    els.toastAction.onclick = () => {
      hideToast();
      Promise.resolve()
        .then(action)
        .catch((error) => showToast(errorMessage(error)));
    };
  } else {
    els.toastAction.hidden = true;
    els.toastAction.onclick = null;
  }
  els.toast.hidden = false;
  toastTimer = window.setTimeout(hideToast, 6500);
}

/* ---------- Skip / unskip (optimistic) ---------- */

async function waitForSkipSaves() {
  if (skipRequestChains.size === 0) return;
  await Promise.all([...skipRequestChains.values()]);
}

function updateMetaAfterSkipDelta(skippedDelta) {
  const currentSkippedCount =
    meta && typeof meta.skippedCount === "number" ? meta.skippedCount : 0;
  const nextSkipped = Math.max(0, currentSkippedCount + skippedDelta);
  if (meta) {
    meta.skippedCount = nextSkipped;
    const currentTotal =
      typeof meta.totalRecommendations === "number"
        ? meta.totalRecommendations
        : 0;
    meta.totalRecommendations = Math.max(0, currentTotal - skippedDelta);
    els.statPicks.textContent = fmtNumber(meta.totalRecommendations);
  }
  setSkippedBadge(nextSkipped);
}

function renderSkipView() {
  if (state.view === "skipped" && currentSkipped) {
    renderSkipped(currentSkipped);
  } else if (state.view === "picks" && currentPage) {
    renderResults(currentPage);
  }
}

function applySkipOptimistic(titleId, rec) {
  let cachedPick = null;
  if (currentPage) {
    const index = currentPage.items.findIndex(
      (item) => item.title.id === titleId,
    );
    if (index !== -1) {
      const [removed] = currentPage.items.splice(index, 1);
      currentPage.total = Math.max(0, currentPage.total - 1);
      cachedPick = {
        rec: removed,
        index,
        criteria: currentCriteriaString(),
      };
    }
  }
  const existingCache = skippedRecordCache.get(titleId);
  const storedRec = cachedPick?.rec ?? rec ?? existingCache?.rec ?? null;
  if (storedRec) {
    skippedRecordCache.set(titleId, {
      rec: storedRec,
      index:
        cachedPick?.index ??
        existingCache?.index ??
        currentPage?.items.length ??
        0,
      criteria:
        cachedPick?.criteria ??
        existingCache?.criteria ??
        currentCriteriaString(),
    });
  }
  updateMetaAfterSkipDelta(1);
  renderSkipView();
  return { cachedPick, rec: storedRec };
}

function revertSkipOptimistic(titleId, previous) {
  const cachedPick = previous.cachedPick;
  if (
    cachedPick &&
    currentPage &&
    cachedPick.criteria === currentCriteriaString() &&
    !currentPage.items.some((item) => item.title.id === titleId)
  ) {
    const index = Math.min(cachedPick.index, currentPage.items.length);
    currentPage.items.splice(index, 0, cachedPick.rec);
    currentPage.total += 1;
  }
  updateMetaAfterSkipDelta(-1);
  skippedRecordCache.delete(titleId);
  renderSkipView();
}

function applyUnskipOptimistic(titleId, rec) {
  const cached = skippedRecordCache.get(titleId) ?? null;
  let recData = rec ?? cached?.rec ?? null;
  let removedSkipped = null;
  if (currentSkipped) {
    const index = currentSkipped.items.findIndex(
      (item) => item.title.id === titleId,
    );
    if (index !== -1) {
      const [removed] = currentSkipped.items.splice(index, 1);
      currentSkipped.total = Math.max(0, currentSkipped.total - 1);
      removedSkipped = { rec: removed, index };
      recData = recData ?? removed;
    }
  }
  let insertedPick = null;
  if (state.view === "picks" && currentPage && recData) {
    if (!currentPage.items.some((item) => item.title.id === titleId)) {
      const sameCriteria = cached?.criteria === currentCriteriaString();
      const index = sameCriteria
        ? Math.min(cached.index, currentPage.items.length)
        : currentPage.items.length;
      currentPage.items.splice(index, 0, recData);
      currentPage.total += 1;
      insertedPick = { criteria: currentCriteriaString() };
    }
  }
  updateMetaAfterSkipDelta(-1);
  renderSkipView();
  return { rec: recData, removedSkipped, insertedPick, cached };
}

function revertUnskipOptimistic(titleId, previous) {
  if (previous.insertedPick && currentPage) {
    const index = currentPage.items.findIndex(
      (item) => item.title.id === titleId,
    );
    if (index !== -1) {
      currentPage.items.splice(index, 1);
      currentPage.total = Math.max(0, currentPage.total - 1);
    }
  }
  if (previous.removedSkipped && currentSkipped) {
    if (!currentSkipped.items.some((item) => item.title.id === titleId)) {
      const index = Math.min(
        previous.removedSkipped.index,
        currentSkipped.items.length,
      );
      currentSkipped.items.splice(index, 0, previous.removedSkipped.rec);
      currentSkipped.total += 1;
    }
  }
  if (previous.cached) {
    skippedRecordCache.set(titleId, previous.cached);
  } else if (previous.rec) {
    skippedRecordCache.set(titleId, {
      rec: previous.rec,
      index: previous.removedSkipped?.index ?? 0,
      criteria: currentCriteriaString(),
    });
  }
  updateMetaAfterSkipDelta(1);
  renderSkipView();
}

function enqueueSkipSave(titleId, skipped) {
  const previous = skipRequestChains.get(titleId) ?? Promise.resolve();
  const attempt = () =>
    apiSend(
      `/api/titles/${encodeURIComponent(titleId)}/skip`,
      skipped ? "POST" : "DELETE",
      undefined,
      { keepalive: true },
    );
  const settled = previous.then(attempt, attempt).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, error }),
  );
  const chain = settled.then(() => undefined);
  skipRequestChains.set(titleId, chain);
  void chain.finally(() => {
    if (skipRequestChains.get(titleId) === chain) {
      skipRequestChains.delete(titleId);
    }
  });
  return settled;
}

function queueSkipChange(titleId, skipped, handlers) {
  pendingSkipDesired.set(titleId, skipped);
  const generation = hostedAuthGeneration;
  void (async () => {
    const result = await enqueueSkipSave(titleId, skipped);
    if (generation !== hostedAuthGeneration) return;
    if (pendingSkipDesired.get(titleId) !== skipped) return;
    pendingSkipDesired.delete(titleId);
    if (result.ok) {
      handlers.onSuccess?.();
      return;
    }
    handlers.revert();
    showToast(errorMessage(result.error));
  })();
}

function skipTitle(titleId, titleText, rec) {
  const previous = applySkipOptimistic(titleId, rec);
  if (els.detailDialog.open) els.detailDialog.close();
  const label = titleText ? `“${titleText}”` : "Title";
  const skippedMessage = hostedMode
    ? `${label} skipped — hidden from your picks`
    : `${label} skipped — hidden locally from picks`;
  showToast(skippedMessage, "Undo", () =>
    unskipTitle(titleId, titleText, previous.rec),
  );
  queueSkipChange(titleId, true, {
    revert: () => revertSkipOptimistic(titleId, previous),
  });
}

function unskipTitle(titleId, titleText, rec) {
  const previous = applyUnskipOptimistic(titleId, rec);
  if (els.detailDialog.open) els.detailDialog.close();
  const label = titleText ? `“${titleText}”` : "Title";
  showToast(`${label} restored to picks`);
  queueSkipChange(titleId, false, {
    revert: () => revertUnskipOptimistic(titleId, previous),
    onSuccess: () => skippedRecordCache.delete(titleId),
  });
}

/* ---------- Controls ---------- */

function readControls() {
  state.q = els.qInput.value.trim();
  const activeType = els.typeButtons.find((button) =>
    button.classList.contains("is-active"),
  );
  state.type = activeType ? activeType.dataset.type : "";
  state.sort = SORTS.includes(els.sortSelect.value)
    ? els.sortSelect.value
    : "score";

  const yearValue = (raw) => {
    const value = validYear(raw);
    return value !== undefined ? String(value) : "";
  };
  state.year = yearValue(els.yearInput.value);
  state.yearFrom = yearValue(els.yearFromInput.value);
  state.yearTo = yearValue(els.yearToInput.value);
  const decade = validDecade(els.decadeSelect.value);
  state.decade = decade !== undefined ? String(decade) : "";

  for (const cfg of multiSelects) {
    state[cfg.stateKey] = Array.from(
      cfg.root.querySelectorAll('.multi-panel input[type="checkbox"]:checked'),
    ).map((input) => input.value);
  }
  const activeGenreMode = els.genreModeButtons.find((button) =>
    button.classList.contains("is-active"),
  );
  state.genreMode =
    activeGenreMode && activeGenreMode.dataset.genreMode === "all"
      ? "all"
      : "any";

  const minScore = validScore(els.minScoreInput.value);
  state.minScore = minScore !== undefined ? trimNumber(minScore) : "";
  const maxScore = validScore(els.maxScoreInput.value);
  state.maxScore = maxScore !== undefined ? trimNumber(maxScore) : "";
  state.minSources = /^[0-6]$/.test(els.minSourcesSelect.value)
    ? els.minSourcesSelect.value
    : "";

  for (const range of rangeInputs) {
    const minValue = validNumberInRange(
      range.minEl.value,
      range.min,
      range.max,
    );
    range.minEl.dataset.invalid =
      range.minEl.value.trim() !== "" && minValue === undefined ? "true" : "";
    state[`min${range.key}`] =
      minValue !== undefined ? trimNumber(minValue) : "";
    const maxValue = validNumberInRange(
      range.maxEl.value,
      range.min,
      range.max,
    );
    range.maxEl.dataset.invalid =
      range.maxEl.value.trim() !== "" && maxValue === undefined ? "true" : "";
    state[`max${range.key}`] =
      maxValue !== undefined ? trimNumber(maxValue) : "";
  }
  const minVotes = validVotes(els.minVotesInput.value);
  state.minVotes = minVotes !== undefined ? String(minVotes) : "";
  state.votesSource = VOTES_SOURCES.includes(els.votesSourceSelect.value)
    ? els.votesSourceSelect.value
    : "any";

  state.sources = els.sourceChips
    .filter((button) => button.classList.contains("is-active"))
    .map((button) => button.dataset.source);
  const activeMode = els.sourceModeButtons.find((button) =>
    button.classList.contains("is-active"),
  );
  state.sourceMode = activeMode ? activeMode.dataset.sourceMode : "any";
}

function multiSummary(cfg, values) {
  if (values.length === 0) return cfg.placeholder;
  if (values.length === 1) return values[0];
  if (values.length === 2) return `${values[0]} +1`;
  return `${values.length} selected`;
}

function syncMultiSelect(cfg) {
  const values = state[cfg.stateKey] ?? [];
  const lower = new Set(values.map((value) => value.toLowerCase()));
  for (const box of cfg.root.querySelectorAll(
    '.multi-panel input[type="checkbox"]',
  )) {
    box.checked = lower.has(box.value.toLowerCase());
  }
  cfg.root.classList.toggle("has-value", values.length > 0);
  const textEl = cfg.trigger.querySelector(".multi-value");
  if (textEl) textEl.textContent = multiSummary(cfg, values);
  cfg.trigger.title = values.length > 0 ? values.join(", ") : cfg.placeholder;
}

function populateMultiSelect(cfg, options, emptyText) {
  const selected = state[cfg.stateKey] ?? [];
  const seen = new Set();
  const shown = [];
  for (const option of options) {
    if (!option || typeof option.name !== "string" || option.name.trim() === "")
      continue;
    const key = option.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    shown.push({
      name: option.name,
      count: typeof option.count === "number" ? option.count : null,
    });
  }
  for (const value of selected) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    shown.push({ name: value, count: null });
  }
  const fragment = document.createDocumentFragment();
  if (shown.length === 0) {
    fragment.appendChild(h("p", { class: "multi-empty", text: emptyText }));
  }
  for (const option of shown) {
    fragment.appendChild(
      h("label", { class: "multi-option" }, [
        h("input", { attrs: { type: "checkbox", value: option.name } }),
        h("span", { class: "multi-option-name", text: option.name }),
        h("span", {
          class: "multi-option-count",
          text: option.count === null ? "—" : fmtNumber(option.count),
        }),
      ]),
    );
  }
  if (cfg.root.dataset.note) {
    fragment.appendChild(
      h("p", { class: "multi-note", text: cfg.root.dataset.note }),
    );
  }
  cfg.panel.replaceChildren(fragment);
  cfg.trigger.disabled = shown.length === 0;
  syncMultiSelect(cfg);
}

function syncControls() {
  els.qInput.value = state.q;
  els.typeButtons.forEach((button) => {
    const active = button.dataset.type === state.type;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  els.sortSelect.value = state.sort;
  els.yearInput.value = state.year;
  els.yearFromInput.value = state.yearFrom;
  els.yearToInput.value = state.yearTo;
  if (
    state.decade &&
    !Array.from(els.decadeSelect.options).some(
      (option) => option.value === state.decade,
    )
  ) {
    els.decadeSelect.appendChild(
      h("option", {
        attrs: { value: state.decade },
        text: `${state.decade}s (0)`,
      }),
    );
  }
  els.decadeSelect.value = state.decade;
  els.genreModeButtons.forEach((button) => {
    const active = button.dataset.genreMode === state.genreMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  for (const cfg of multiSelects) syncMultiSelect(cfg);
  els.minSourcesSelect.value = state.minSources;
  els.minScoreInput.value = state.minScore;
  els.maxScoreInput.value = state.maxScore;
  for (const range of rangeInputs) {
    range.minEl.value = state[`min${range.key}`];
    range.maxEl.value = state[`max${range.key}`];
    range.minEl.dataset.invalid = "";
    range.maxEl.dataset.invalid = "";
  }
  els.minVotesInput.value = state.minVotes;
  els.votesSourceSelect.value = state.votesSource;
  els.sourceChips.forEach((button) => {
    const active = state.sources.includes(button.dataset.source);
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  els.sourceModeButtons.forEach((button) => {
    const active = button.dataset.sourceMode === state.sourceMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  els.limitSelect.value = String(state.limit);
  els.resetButton.hidden = !hasActiveFilters();
  const advancedCount = advancedFilterCount();
  els.advancedCount.hidden = advancedCount === 0;
  els.advancedCount.textContent = String(advancedCount);
  updatePresetIndicators();
}

function applyControls(mode = "push") {
  window.clearTimeout(searchTimer);
  readControls();
  commitStateChange(mode);
}

/** Apply a discrete state change already made in JS (without re-reading DOM). */
function commitStateChange(mode = "push") {
  window.clearTimeout(searchTimer);
  state.page = 1;
  markCriteriaDirty();
  syncControls();
  syncUrl(mode);
  hideError();
  loadRecommendations();
}

function resetFilters() {
  const previousView = state.view;
  const previousLimit = state.limit;
  const previousPresetId = activePresetId;
  state = buildDefaultState();
  state.view = previousView;
  state.limit = previousLimit;
  window.clearTimeout(searchTimer);
  closeAllMultiPanels();
  els.advancedFilters.open = false;
  markCriteriaDirty();
  syncControls();
  syncUrl("push");
  hideError();
  loadRecommendations();
  if (previousPresetId !== null) {
    void clearActivePresetInStore().catch((error) => {
      renderPresetOptions();
      showToast(errorMessage(error));
    });
  }
}

function goToPage(page) {
  if (!Number.isInteger(page) || page < 1) return;
  state.page = page;
  syncUrl("push");
  loadRecommendations();
  const bar = document.querySelector(".results-bar");
  if (bar) {
    bar.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start",
    });
  }
}

/* ---------- Meta / header ---------- */

async function loadMeta() {
  const generation = hostedAuthGeneration;
  await waitForSkipSaves();
  if (generation !== hostedAuthGeneration) return;
  const nextMeta = await apiGet("/api/meta");
  if (generation !== hostedAuthGeneration) return;
  meta = nextMeta;
  renderMeta();
}

function populateFilterOptions() {
  const genres = Array.isArray(meta?.genres) ? meta.genres : [];
  const countries = Array.isArray(meta?.countries) ? meta.countries : [];
  const decades = Array.isArray(meta?.decades) ? meta.decades : [];
  const byKey = new Map(multiSelects.map((cfg) => [cfg.stateKey, cfg]));
  populateMultiSelect(byKey.get("genres"), genres, "No genres available yet.");
  populateMultiSelect(
    byKey.get("excludeGenres"),
    genres,
    "No genres available yet.",
  );
  const emptyCountry =
    "No country data yet — run moviesync recs refresh to load Kinopoisk countries.";
  populateMultiSelect(byKey.get("countries"), countries, emptyCountry);
  populateMultiSelect(byKey.get("excludeCountries"), countries, emptyCountry);
  const currentDecade = state.decade;
  const options = [h("option", { attrs: { value: "" }, text: "Any decade" })];
  for (const entry of decades) {
    options.push(
      h("option", {
        attrs: { value: String(entry.decade) },
        text: `${entry.decade}s (${fmtNumber(entry.count)})`,
      }),
    );
  }
  if (
    currentDecade &&
    !decades.some((entry) => String(entry.decade) === currentDecade)
  ) {
    options.push(
      h("option", {
        attrs: { value: currentDecade },
        text: `${currentDecade}s (0)`,
      }),
    );
  }
  els.decadeSelect.replaceChildren(...options);
  els.decadeSelect.value = currentDecade;
  if (els.decadeSelect.value !== currentDecade) els.decadeSelect.value = "";
}

function renderMeta() {
  if (!meta) return;
  els.statPicks.textContent = fmtNumber(meta.totalRecommendations ?? 0);
  els.statRated.textContent = fmtNumber(meta.totalTitles ?? 0);
  els.statRefreshed.textContent = meta.lastRefreshAt
    ? fmtDate(meta.lastRefreshAt)
    : "Never";
  const failed = (meta.sourceStatuses ?? []).filter(
    (status) => !status.ok,
  ).length;
  if (meta.lastRefreshAt) {
    els.refreshStamp.textContent = `Updated ${fmtDateTime(meta.lastRefreshAt)}${failed > 0 ? ` · ${failed} issue${failed === 1 ? "" : "s"}` : ""}`;
    els.refreshStamp.title = `Last refresh: ${fmtFullDateTime(meta.lastRefreshAt)}`;
  } else {
    els.refreshStamp.textContent = "Not refreshed yet";
    els.refreshStamp.title =
      "Run moviesync recs refresh to build your recommendations";
  }
  els.refreshStamp.classList.toggle("has-failures", failed > 0);
  const skippedCount =
    typeof meta.skippedCount === "number" ? meta.skippedCount : 0;
  els.tabSkippedCount.textContent = fmtNumber(skippedCount);
  els.tabSkippedCount.hidden = skippedCount === 0;
  populateFilterOptions();
  syncControls();
}

/* ---------- Multi-select dropdowns ---------- */

function closeMultiPanel(cfg) {
  cfg.panel.hidden = true;
  cfg.trigger.setAttribute("aria-expanded", "false");
}

function closeAllMultiPanels(except) {
  for (const cfg of multiSelects) {
    if (cfg === except) continue;
    closeMultiPanel(cfg);
  }
}

function openMultiPanel(cfg) {
  if (cfg.trigger.disabled) return;
  closeAllMultiPanels(cfg);
  cfg.panel.hidden = false;
  cfg.trigger.setAttribute("aria-expanded", "true");
  cfg.panel.classList.remove("align-right");
  if (cfg.panel.getBoundingClientRect().right > window.innerWidth - 10) {
    cfg.panel.classList.add("align-right");
  }
  if (cfg.panel.getBoundingClientRect().left < 10) {
    cfg.panel.classList.remove("align-right");
  }
}

/* ---------- Recommendations ---------- */

function renderSkeletons(count = 12) {
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    fragment.appendChild(
      h("div", { class: "skeleton-card", attrs: { "aria-hidden": "true" } }, [
        h("div", { class: "skeleton skeleton-poster" }),
        h("div", { class: "skeleton-body" }, [
          h("div", { class: "skeleton skeleton-line w-70" }),
          h("div", { class: "skeleton skeleton-line w-45" }),
        ]),
      ]),
    );
  }
  els.cards.replaceChildren(fragment);
}

function signalEntries(rec) {
  const signals = rec.signals || {};
  const entries = [];
  if (signals.ml) {
    entries.push({
      key: "ml",
      text: `ML ${fmtScore(signals.ml.blend)}`,
      title: `MovieLens predicted match ${fmtScore(signals.ml.blend)} / 10`,
    });
  }
  if (signals.cr) {
    entries.push({
      key: "cr",
      text: `CR ${Math.round(signals.cr.psi)}`,
      title: `Criticker PSI ${signals.cr.psi} / 100`,
    });
  }
  if (signals.kp) {
    entries.push({
      key: "kp",
      text: `KP #${signals.kp.rank}`,
      title: `Kinopoisk recommendations #${signals.kp.rank}`,
    });
  }
  if (signals.imdb) {
    entries.push({
      key: "imdb",
      text: `IMDb #${signals.imdb.rank}`,
      title: `IMDb Top Picks #${signals.imdb.rank}`,
    });
  }
  if (signals.ms) {
    entries.push({
      key: "ms",
      text: `MS ${Math.round(signals.ms.percent)}%`,
      title: `MyShows match ${Math.round(signals.ms.percent)}%`,
    });
  }
  if (signals.lb) {
    const hits = Array.isArray(signals.lb.hits) ? signals.lb.hits.length : 0;
    entries.push({
      key: "lb",
      text: `LB ×${hits}`,
      title: `Letterboxd Similar Films score ${fmtScore(signals.lb.score, 2)} from ${hits} favorite${hits === 1 ? "" : "s"}`,
    });
  }
  return entries;
}

function posterNode(title, className) {
  const wrap = h("div", { class: className }, [
    h(
      "div",
      {
        class: `poster-fallback tone-${posterTone(title.title)}`,
        attrs: { "aria-hidden": "true" },
      },
      [
        h("span", { text: initialOf(title.title) }),
        h("small", {
          text: title.year ? String(title.year) : kindLabel(title.kind),
        }),
      ],
    ),
  ]);
  const imageUrl = safeImageUrl(title.posterUrl);
  if (imageUrl) {
    const img = h("img", {
      attrs: {
        src: imageUrl,
        alt: "",
        loading: "lazy",
        decoding: "async",
        referrerpolicy: "no-referrer",
      },
    });
    img.addEventListener("error", () => img.remove());
    wrap.appendChild(img);
  }
  return wrap;
}

function renderCard(rec, options = {}) {
  const title = rec.title;
  const skipped = options.skipped === true;
  const card = h(
    "article",
    {
      class: "card",
      attrs: {
        tabindex: "0",
        role: "button",
        "aria-label": `${title.title}${title.year ? ` (${title.year})` : ""} — match score ${fmtScore(rec.score)} out of 10. Open details.`,
      },
      events: {
        click: () => openDetail(title.id, card),
        keydown: (event) => {
          if (event.target !== card) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openDetail(title.id, card);
          }
        },
      },
    },
    [
      posterNode(title, "card-poster"),
      h("div", { class: "card-body" }, [
        h("h3", {
          class: "card-title",
          text: title.title,
          attrs: { title: title.title },
        }),
        h("p", {
          class: "card-meta",
          text: `${title.year ?? "Year n/a"} · ${kindLabel(title.kind)}`,
        }),
        (title.genres ?? []).length > 0
          ? h(
              "div",
              { class: "card-genres" },
              (title.genres ?? [])
                .slice(0, 2)
                .map((genre) =>
                  h("span", { class: "genre-chip", text: genre }),
                ),
            )
          : null,
        h("div", { class: "card-foot" }, [
          h(
            "div",
            { class: "card-sources" },
            signalEntries(rec).map((entry) =>
              h("span", {
                class: `sig-pill sig-${entry.key}`,
                text: entry.text,
                attrs: { title: entry.title },
              }),
            ),
          ),
          h("button", {
            class: `card-skip${skipped ? " is-restore" : ""}`,
            type: "button",
            text: skipped ? "Unskip" : "Skip",
            attrs: {
              title: skipped
                ? "Restore to Picks"
                : "Hide locally from Picks (your ratings stay untouched)",
              "aria-label": `${skipped ? "Unskip" : "Skip"} ${title.title} locally`,
            },
            events: {
              click: (event) => {
                event.stopPropagation();
                if (skipped) unskipTitle(title.id, title.title, rec);
                else skipTitle(title.id, title.title, rec);
              },
            },
          }),
        ]),
      ]),
    ],
  );
  const score = h(
    "span",
    { class: "score-badge", attrs: { title: "Match score out of 10" } },
    [fmtScore(rec.score), h("small", { text: "/10" })],
  );
  card.firstChild.appendChild(score);
  card.firstChild.appendChild(
    h("span", {
      class: "source-count",
      text: `${rec.sourceCount} ${rec.sourceCount === 1 ? "source" : "sources"}`,
    }),
  );
  return card;
}

function setSummary(data) {
  const start = data.total === 0 ? 0 : data.offset + 1;
  const end = data.offset + data.items.length;
  const summary =
    data.total === 0
      ? "No picks"
      : `Showing ${start}–${end} of ${data.total} ${data.total === 1 ? "pick" : "picks"}`;
  setChildren(
    els.resultSummary,
    summary,
    h("span", { class: "sep", text: "·" }),
    `sorted by ${SORT_LABELS[state.sort] ?? state.sort}`,
  );
}

function renderPagination(data) {
  const totalPages = Math.max(1, Math.ceil(data.total / data.limit));
  if (totalPages <= 1) {
    els.pagination.hidden = true;
    els.pagination.replaceChildren();
    return;
  }
  els.pagination.hidden = false;
  const current = Math.min(
    totalPages,
    Math.floor(data.offset / data.limit) + 1,
  );
  const pages = [];
  const add = (page) => {
    if (page >= 1 && page <= totalPages && !pages.includes(page))
      pages.push(page);
  };
  add(1);
  for (let page = current - 1; page <= current + 1; page += 1) add(page);
  add(totalPages);
  pages.sort((a, b) => a - b);
  const nodes = [
    h("button", {
      class: "page-btn",
      type: "button",
      disabled: current <= 1,
      text: "← Prev",
      attrs: { "aria-label": "Previous page" },
      events: { click: () => goToPage(current - 1) },
    }),
  ];
  let previous = 0;
  for (const page of pages) {
    if (page - previous > 1) {
      nodes.push(
        h("span", {
          class: "page-ellipsis",
          attrs: { "aria-hidden": "true" },
          text: "…",
        }),
      );
    }
    nodes.push(
      h("button", {
        class: `page-btn${page === current ? " is-active" : ""}`,
        type: "button",
        text: String(page),
        attrs: {
          "aria-label": `Page ${page}`,
          "aria-current": page === current ? "page" : undefined,
        },
        events: { click: () => goToPage(page) },
      }),
    );
    previous = page;
  }
  nodes.push(
    h("button", {
      class: "page-btn",
      type: "button",
      disabled: current >= totalPages,
      text: "Next →",
      attrs: { "aria-label": "Next page" },
      events: { click: () => goToPage(current + 1) },
    }),
  );
  els.pagination.replaceChildren(...nodes);
}

function renderEmptyState(filtered) {
  els.emptyState.hidden = false;
  if (filtered) {
    els.emptyTitle.textContent = "No picks match these filters";
    els.emptyText.textContent =
      "Try widening the year range or score range, clearing the search, or turning off a source filter.";
    const button = h("button", {
      class: "btn btn-primary",
      type: "button",
      text: "Reset filters",
      events: { click: resetFilters },
    });
    els.emptyActions.replaceChildren(button);
    return;
  }
  els.emptyTitle.textContent = meta?.lastRefreshAt
    ? "No unrated picks yet"
    : "No recommendations yet";
  els.emptyText.textContent =
    "Run moviesync recs refresh in a terminal to read your six sites and build the local recommendation pool. When it finishes, reload this page.";
  const guide = h("code", {
    class: "code-pill",
    text: "moviesync recs refresh",
  });
  const reload = h("button", {
    class: "btn btn-primary",
    type: "button",
    text: "Reload data",
    events: { click: () => reloadAll() },
  });
  els.emptyActions.replaceChildren(guide, reload);
}

function renderResults(data) {
  hideError();
  setSummary(data);
  els.cards.classList.remove("is-loading");
  els.cards.setAttribute("aria-busy", "false");
  if (data.items.length === 0) {
    els.cards.replaceChildren();
    els.pagination.hidden = true;
    els.pagination.replaceChildren();
    renderEmptyState(hasActiveFilters());
    return;
  }
  els.emptyState.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const rec of data.items) fragment.appendChild(renderCard(rec));
  els.cards.replaceChildren(fragment);
  renderPagination(data);
}

async function loadRecommendations() {
  if (state.view !== "picks") return;
  const requestId = ++activeRequest;
  els.errorBanner.hidden = true;
  const validationError = clientValidationError();
  if (validationError) {
    els.cards.classList.remove("is-loading");
    els.cards.setAttribute("aria-busy", "false");
    if (!currentPage) {
      els.cards.replaceChildren();
      els.emptyState.hidden = true;
      els.resultSummary.textContent = "No picks";
      els.pagination.hidden = true;
    }
    showError(validationError);
    return;
  }
  els.emptyState.hidden = true;
  els.cards.classList.add("is-loading");
  els.cards.setAttribute("aria-busy", "true");
  if (!currentPage) {
    els.resultSummary.textContent = "Loading recommendations…";
    els.pagination.hidden = true;
    renderSkeletons(12);
  }
  const generation = hostedAuthGeneration;
  try {
    await waitForSkipSaves();
    if (requestId !== activeRequest || generation !== hostedAuthGeneration) {
      return;
    }
    const data = await apiGet(
      `/api/recommendations?${apiParamsFromState().toString()}`,
    );
    if (requestId !== activeRequest || generation !== hostedAuthGeneration) {
      return;
    }
    if (data.items.length === 0 && data.total > 0 && state.page > 1) {
      state.page = Math.max(1, Math.ceil(data.total / data.limit));
      syncUrl("replace");
      await loadRecommendations();
      return;
    }
    currentPage = data;
    renderResults(data);
  } catch (error) {
    if (requestId !== activeRequest || generation !== hostedAuthGeneration) {
      return;
    }
    els.cards.classList.remove("is-loading");
    els.cards.setAttribute("aria-busy", "false");
    if (!currentPage) {
      els.cards.replaceChildren();
      els.resultSummary.textContent = "Could not load recommendations";
    }
    showError(errorMessage(error));
  }
}

function showError(message) {
  els.errorText.textContent = message;
  els.errorBanner.hidden = false;
}

function hideError() {
  els.errorBanner.hidden = true;
}

/* ---------- Detail dialog ---------- */

function meter(pct) {
  const fill = h("div", { class: "meter-fill" });
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  return h("div", { class: "meter" }, [fill]);
}

function signalCards(signals) {
  const out = [];
  const siteHead = (site) =>
    h("span", { class: "signal-site" }, [
      h("span", { class: `dot ${SITE_META[site].dot}` }),
      SITE_META[site].label,
    ]);

  if (signals.ml) {
    const ml = signals.ml;
    const notes = [
      `Predicted ${fmtScore(ml.prediction)}★, fallback ${fmtScore(ml.fallback)}★`,
    ];
    if (typeof ml.avg === "number") {
      notes.push(
        `community avg ${fmtScore(ml.avg, 2)}/5${ml.numRatings ? ` from ${fmtCompact(ml.numRatings)} ratings` : ""}`,
      );
    }
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("movielens"),
          h("span", {
            class: "signal-value",
            text: `${fmtScore(ml.blend)} / 10`,
          }),
        ]),
        meter(ml.blend * 10),
        h("p", { class: "signal-note", text: notes.join(" · ") }),
      ]),
    );
  }
  if (signals.cr) {
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("criticker"),
          h("span", { class: "signal-value", text: `PSI ${signals.cr.psi}` }),
        ]),
        meter(signals.cr.psi),
        h("p", {
          class: "signal-note",
          text: "Criticker's personal similarity index, out of 100 — how strongly your taste profile matches this title.",
        }),
      ]),
    );
  }
  if (signals.kp) {
    const kp = signals.kp;
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("kinopoisk"),
          h("span", { class: "signal-value", text: `Rank #${kp.rank}` }),
        ]),
        h("p", {
          class: "signal-note",
          text: `In your Kinopoisk recommendation list${typeof kp.rating === "number" ? ` · KP rating ${fmtScore(kp.rating)}` : ""}${Array.isArray(kp.countries) && kp.countries.length > 0 ? ` · ${kp.countries.join(", ")}` : ""}.`,
        }),
      ]),
    );
  }
  if (signals.imdb) {
    const imdb = signals.imdb;
    const notes = [`IMDb Top Picks #${imdb.rank}`];
    if (typeof imdb.rating === "number")
      notes.push(`IMDb ${fmtScore(imdb.rating)}/10`);
    if (imdb.votes) notes.push(`${fmtCompact(imdb.votes)} votes`);
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("imdb"),
          h("span", { class: "signal-value", text: `#${imdb.rank}` }),
        ]),
        h("p", { class: "signal-note", text: notes.join(" · ") }),
      ]),
    );
  }
  if (signals.ms) {
    const ms = signals.ms;
    const notes = [`MyShows match ${Math.round(ms.percent)}%`];
    if (typeof ms.rating === "number")
      notes.push(`show rating ${fmtScore(ms.rating, 2)}/5`);
    if (ms.voted) notes.push(`${fmtCompact(ms.voted)} votes`);
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("myshows"),
          h("span", {
            class: "signal-value",
            text: `${Math.round(ms.percent)}%`,
          }),
        ]),
        meter(ms.percent),
        h("p", { class: "signal-note", text: notes.join(" · ") }),
      ]),
    );
  }
  if (signals.lb) {
    const lb = signals.lb;
    const hits = Array.isArray(lb.hits) ? lb.hits : [];
    const bonus = 0.1 * Math.min(3, Math.max(0, lb.score));
    out.push(
      h("div", { class: "signal-card" }, [
        h("div", { class: "signal-head" }, [
          siteHead("letterboxd"),
          h("span", { class: "signal-value", text: `+${fmtScore(bonus, 2)}` }),
        ]),
        h("p", {
          class: "signal-note",
          text: `Similar Films score ${fmtScore(lb.score, 2)} from ${hits.length} of your favorite film${hits.length === 1 ? "" : "s"}.`,
        }),
        hits.length > 0
          ? h(
              "div",
              { class: "signal-hits" },
              hits.slice(0, 8).map((hit) =>
                h("span", {
                  class: "signal-hit",
                  text: `${hit.seed}${hit.rank ? ` #${hit.rank}` : ""}`,
                  attrs: {
                    title: `${hit.seed} (${hit.year ?? "?"}) — similar rank ${hit.rank}`,
                  },
                }),
              ),
            )
          : null,
      ]),
    );
  }
  return out;
}

function justwatchUrlFor(title) {
  if (typeof title.justwatchUrl === "string") return title.justwatchUrl;
  const query = `${title.title}${title.year ? ` (${title.year})` : ""}`;
  return `https://www.justwatch.com/us/search?q=${encodeURIComponent(query)}`;
}

function rutrackerUrlFor(title) {
  if (title.kind === "tv") return undefined;
  const name =
    (typeof title.title === "string" && title.title.trim()) ||
    (typeof title.originalTitle === "string" && title.originalTitle.trim()) ||
    "";
  if (name === "") return undefined;
  return `https://rutracker.org/forum/tracker.php?f=1457&nm=${encodeURIComponent(name)}`;
}

function critickerSearchUrlFor(title) {
  const rawTitles = [title.originalTitle, title.title]
    .filter((value) => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value !== "");
  if (rawTitles.length === 0) return undefined;
  let query = rawTitles[0];
  for (const raw of rawTitles) {
    const normalized = raw
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (/[a-z]/.test(normalized)) {
      query = raw;
      break;
    }
  }
  const type = title.kind === "tv" ? "tv" : "films";
  return `https://www.criticker.com/?type=${type}&search=${encodeURIComponent(query)}`;
}

function buildDetailLinks(title, signals) {
  const links = [];
  const seen = new Set();
  const add = (label, raw, watch = false) => {
    const href = safeLinkUrl(raw);
    if (!href || seen.has(href)) return;
    seen.add(href);
    links.push({ label, href, watch });
  };
  add("JustWatch", justwatchUrlFor(title), true);
  add("RuTracker", rutrackerUrlFor(title));
  const imdbId = title.imdbId || signals.imdb?.tt;
  if (imdbId) add("IMDb", `https://www.imdb.com/title/${imdbId}/`);
  if (signals.ml)
    add(
      "MovieLens",
      signals.ml.url ?? `https://movielens.org/movies/${signals.ml.movieId}`,
    );
  add("Criticker", signals.cr?.url ?? critickerSearchUrlFor(title));
  if (signals.kp) add("Kinopoisk", signals.kp.url);
  if (signals.ms) add("MyShows", signals.ms.url);
  if (signals.lb) add("Letterboxd", signals.lb.url);
  return links.map((link) =>
    h("a", {
      class: `detail-link${link.watch ? " detail-link-watch" : ""}`,
      attrs: { href: link.href, target: "_blank", rel: "noopener noreferrer" },
      text: `${link.label} ↗`,
    }),
  );
}

function renderDetail(detail) {
  const title = detail.title;
  const rec = detail.recommendation;
  const signals = rec?.signals ?? {};

  const poster = posterNode(title, "detail-poster");
  const original =
    title.originalTitle && title.originalTitle !== title.title
      ? h("p", { class: "detail-original", text: title.originalTitle })
      : null;

  const facts = [];
  if (title.year)
    facts.push(h("span", { class: "fact-chip", text: String(title.year) }));
  facts.push(h("span", { class: "fact-chip", text: kindLabel(title.kind) }));
  const runtime = runtimeText(title.runtime);
  if (runtime) facts.push(h("span", { class: "fact-chip", text: runtime }));
  const countries =
    Array.isArray(title.countries) && title.countries.length > 0
      ? title.countries
      : Array.isArray(signals.kp?.countries)
        ? signals.kp.countries
        : [];
  if (countries.length > 0) {
    facts.push(h("span", { class: "fact-chip", text: countries.join(", ") }));
  }
  if (title.imdbId)
    facts.push(h("span", { class: "fact-chip", text: title.imdbId }));

  const headChildren = [
    h("p", {
      class: "detail-eyebrow",
      text: `${kindLabel(title.kind)}${title.year ? ` · ${title.year}` : ""}`,
    }),
    h("h2", { class: "detail-title", id: "detail-title", text: title.title }),
    original,
    h("div", { class: "detail-facts" }, facts),
  ];
  if ((title.genres ?? []).length > 0) {
    headChildren.push(
      h(
        "div",
        { class: "detail-genres" },
        title.genres.map((genre) =>
          h("span", { class: "genre-chip", text: genre }),
        ),
      ),
    );
  }

  if (rec) {
    const lbBonus = signals.lb
      ? 0.1 * Math.min(3, Math.max(0, signals.lb.score))
      : 0;
    const consensus = Math.max(0, rec.rankScore - rec.baseScore - lbBonus);
    const chips = [
      h("span", {
        class: "breakdown-chip",
        text: `Base ${fmtScore(rec.baseScore, 2)}`,
      }),
    ];
    if (consensus > 0.004) {
      chips.push(
        h("span", {
          class: "breakdown-chip",
          text: `Consensus +${fmtScore(consensus, 2)}`,
        }),
      );
    }
    if (lbBonus > 0.004) {
      chips.push(
        h("span", {
          class: "breakdown-chip",
          text: `Letterboxd +${fmtScore(lbBonus, 2)}`,
        }),
      );
    }
    if (typeof rec.historyAffinity === "number") {
      chips.push(
        h("span", {
          class: "breakdown-chip",
          text: `History ${fmtScore(rec.historyAffinity)}`,
        }),
      );
    }
    if (typeof rec.quality === "number") {
      chips.push(
        h("span", {
          class: "breakdown-chip",
          text: `Community ${fmtScore(rec.quality)}`,
        }),
      );
    }
    headChildren.push(
      h("div", { class: "detail-score-row" }, [
        h("div", { class: "detail-score" }, [
          fmtScore(rec.score),
          h("small", { text: "/10" }),
        ]),
        h("div", { class: "detail-score-label" }, [
          "Likely match",
          h("span", {
            text: `${rec.sourceCount} source${rec.sourceCount === 1 ? "" : "s"} · ranked by your ratings`,
          }),
        ]),
        h("div", { class: "detail-breakdown" }, chips),
      ]),
    );
  }

  const linkNodes = buildDetailLinks(title, signals);
  if (rec) {
    const skipped = detail.skipped === true;
    linkNodes.push(
      h("button", {
        class: `detail-skip-btn${skipped ? " is-restore" : ""}`,
        type: "button",
        text: skipped ? "Unskip title" : "Skip title",
        attrs: {
          title: skipped
            ? "Restore this title to Picks"
            : "Hide this title locally from all Picks (your ratings stay untouched)",
        },
        events: {
          click: () => {
            if (skipped) unskipTitle(title.id, title.title, rec);
            else skipTitle(title.id, title.title, rec);
          },
        },
      }),
    );
  }
  if (linkNodes.length > 0) {
    headChildren.push(h("div", { class: "detail-links" }, linkNodes));
  }

  const sections = [];
  if (title.plot) {
    sections.push(
      h("section", { class: "detail-section" }, [
        h("h3", { text: "Synopsis" }),
        h("p", { class: "detail-plot", text: title.plot }),
      ]),
    );
  }
  const cards = signalCards(signals);
  if (cards.length > 0) {
    sections.push(
      h("section", { class: "detail-section" }, [
        h("h3", { text: "Why it's here" }),
        h("div", { class: "signal-grid" }, cards),
      ]),
    );
  }
  const ratings = Array.isArray(detail.ratings) ? detail.ratings : [];
  const ratingsContent =
    ratings.length > 0
      ? ratings.map((rating) => {
          const site = SITE_META[rating.site];
          return h("span", { class: "your-rating-pill" }, [
            site ? h("span", { class: `dot ${site.dot}` }) : null,
            `${site ? site.label : rating.site}: ${rating.normalized}/10`,
            h("small", { text: `raw ${rating.rawValue}` }),
          ]);
        })
      : [
          h("span", {
            text: "Not rated on any connected site — that's why it's a pick.",
          }),
        ];
  sections.push(
    h("section", { class: "detail-section" }, [
      h("h3", { text: "Your ratings" }),
      h("div", { class: "detail-ratings" }, ratingsContent),
    ]),
  );

  setChildren(
    els.detailBody,
    h("div", { class: "detail-hero" }, [
      poster,
      h("div", { class: "detail-head" }, headChildren),
    ]),
    sections,
  );
  els.detailBody.scrollTop = 0;
}

function isTransientDetailError(error) {
  if (!(error instanceof Error)) return false;
  return (
    error.message === "Internal server error" ||
    error.message === unreachableMessage() ||
    /^Request failed with HTTP 5\d\d$/.test(error.message)
  );
}

async function fetchTitleDetail(id) {
  const path = `/api/titles/${encodeURIComponent(id)}`;
  try {
    return await apiGet(path);
  } catch (error) {
    if (!isTransientDetailError(error)) throw error;
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    return apiGet(path);
  }
}

async function openDetail(id, trigger) {
  lastTrigger = trigger || document.activeElement;
  setChildren(
    els.detailBody,
    h("p", { class: "detail-plot", text: "Loading details…" }),
  );
  if (!els.detailDialog.open) {
    els.detailDialog.showModal();
    document.body.classList.add("modal-open");
  }
  try {
    const detail = await fetchTitleDetail(id);
    if (!els.detailDialog.open) return;
    renderDetail(detail);
  } catch (error) {
    if (!els.detailDialog.open) return;
    setChildren(
      els.detailBody,
      h("section", { class: "detail-section" }, [
        h("h2", {
          class: "detail-title",
          id: "detail-title",
          text: "Couldn't load details",
        }),
        h("p", { class: "detail-plot", text: errorMessage(error) }),
        h("div", { class: "detail-links" }, [
          h("button", {
            class: "detail-link",
            type: "button",
            text: "Retry",
            events: {
              click: () => {
                void openDetail(id, trigger);
              },
            },
          }),
        ]),
      ]),
    );
  }
}

/* ---------- Profile ---------- */

function statCard(label, value, note) {
  return h("div", { class: "stat-card" }, [
    h("div", { class: "stat-label", text: label }),
    h("div", { class: "stat-value", text: value }),
    note ? h("div", { class: "stat-note", text: note }) : null,
  ]);
}

function emptyNote(text) {
  return h("p", { class: "panel-note", text });
}

function renderProfileSites(siteCounts) {
  if (siteCounts.length === 0) return [emptyNote("No site ratings yet.")];
  const max = Math.max(...siteCounts.map((entry) => entry.count), 1);
  return [
    h(
      "div",
      { class: "stat-rows" },
      siteCounts.map((entry) => {
        const site = SITE_META[entry.site];
        const fill = h("div", {
          class: `bar-fill ${site ? `site-${entry.site}` : ""}`,
        });
        fill.style.width = `${(entry.count / max) * 100}%`;
        return h("div", { class: "bar-row" }, [
          h(
            "span",
            {
              class: "bar-label",
              attrs: { title: site ? site.label : entry.site },
            },
            [
              site ? h("span", { class: `dot ${site.dot}` }) : null,
              site ? site.label : entry.site,
            ],
          ),
          h("div", { class: "bar-track" }, [fill]),
          h("span", {
            class: "bar-value",
            text: `${fmtNumber(entry.count)} · avg ${typeof entry.average === "number" ? fmtScore(entry.average) : "—"}`,
          }),
        ]);
      }),
    ),
  ];
}

function renderProfileKinds(kindCounts) {
  const rows = [
    { key: "film", label: "Films", count: kindCounts.film ?? 0 },
    { key: "tv", label: "TV", count: kindCounts.tv ?? 0 },
  ];
  if ((kindCounts.unknown ?? 0) > 0) {
    rows.push({
      key: "unknown",
      label: "Unknown",
      count: kindCounts.unknown ?? 0,
    });
  }
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (total === 0) return [emptyNote("No rated titles yet.")];
  return [
    h(
      "div",
      { class: "kind-split" },
      rows.map((row) => {
        const pct = (row.count / total) * 100;
        const fill = h("div", {
          class: `kind-fill${row.key === "tv" || row.key === "unknown" ? " tv" : ""}`,
        });
        fill.style.width = `${pct}%`;
        return h("div", { class: "kind-row" }, [
          h("div", { class: "kind-head" }, [
            h("span", { class: "kind-name", text: row.label }),
            h("span", {
              class: "kind-count",
              text: `${fmtNumber(row.count)} · ${Math.round(pct)}%`,
            }),
          ]),
          h("div", { class: "kind-track" }, [fill]),
        ]);
      }),
    ),
  ];
}

function renderDistribution(distribution) {
  const entries =
    Array.isArray(distribution) && distribution.length > 0
      ? distribution
      : Array.from({ length: 10 }, (_, index) => ({
          score: index + 1,
          count: 0,
        }));
  const max = Math.max(...entries.map((entry) => entry.count), 1);
  return [
    h(
      "div",
      { class: "bar-chart" },
      entries.map((entry) => {
        const fill = h("div", { class: "vbar-fill" });
        fill.style.height = `${(entry.count / max) * 100}%`;
        return h(
          "div",
          {
            class: "vbar",
            attrs: {
              title: `${entry.count} title${entry.count === 1 ? "" : "s"} rated ${entry.score}/10`,
            },
          },
          [
            h("span", {
              class: "vbar-count",
              text: entry.count > 0 ? fmtNumber(entry.count) : "",
            }),
            h("div", { class: "vbar-track" }, [fill]),
            h("span", { class: "vbar-label", text: String(entry.score) }),
          ],
        );
      }),
    ),
  ];
}

function renderDecades(decades) {
  if (!Array.isArray(decades) || decades.length === 0) {
    return [emptyNote("No dated ratings yet.")];
  }
  return [
    h(
      "div",
      { class: "bar-chart bar-chart-decades" },
      decades.map((entry) => {
        const fill = h("div", { class: "vbar-fill avg" });
        fill.style.height = `${Math.max(0, Math.min(100, (entry.avg / 10) * 100))}%`;
        return h(
          "div",
          {
            class: "hbar-col",
            attrs: {
              title: `${entry.decade}s: ${entry.count} title${entry.count === 1 ? "" : "s"}, average ${fmtScore(entry.avg, 2)}/10`,
            },
          },
          [
            h("span", { class: "vbar-count", text: fmtScore(entry.avg) }),
            h("div", { class: "vbar-track" }, [fill]),
            h("span", { class: "vbar-label", text: `${entry.decade}s` }),
            h("span", {
              class: "vbar-sub",
              text: `${entry.count} title${entry.count === 1 ? "" : "s"}`,
            }),
          ],
        );
      }),
    ),
  ];
}

function statusLabel(task) {
  const [prefix, rest] = task.split(":");
  const site = SITE_META[rest];
  const name = site ? site.label : rest;
  if (prefix === "ratings") return `Ratings · ${name}`;
  if (prefix === "source") return `Feed · ${name}`;
  if (prefix === "lookup") return `Lookups · ${name}`;
  return task;
}

function statusCount(task, count) {
  const prefix = task.split(":")[0];
  if (prefix === "ratings")
    return `${fmtNumber(count)} rating${count === 1 ? "" : "s"}`;
  if (prefix === "source")
    return `${fmtNumber(count)} item${count === 1 ? "" : "s"}`;
  if (prefix === "lookup")
    return `${fmtNumber(count)} match${count === 1 ? "" : "es"}`;
  return fmtNumber(count);
}

function renderStatuses(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return [
      emptyNote(
        "No refresh has run yet. Run moviesync recs refresh in a terminal.",
      ),
    ];
  }
  const order = { ratings: 0, source: 1, lookup: 2 };
  const sorted = [...statuses].sort((a, b) => {
    const pa = order[a.task.split(":")[0]] ?? 9;
    const pb = order[b.task.split(":")[0]] ?? 9;
    return pa - pb || a.task.localeCompare(b.task);
  });
  return sorted.map((status) => {
    const timeText = status.lastSuccessAt
      ? `Last ok ${fmtDateTime(status.lastSuccessAt)}`
      : `Attempted ${fmtDateTime(status.lastAttemptAt)}`;
    return h(
      "div",
      {
        class: `status-row ${status.ok ? "is-ok" : "is-fail"}`,
        attrs: {
          title: `Last attempt: ${fmtFullDateTime(status.lastAttemptAt)}`,
        },
      },
      [
        h("span", { class: "status-dot", attrs: { "aria-hidden": "true" } }),
        h("span", { class: "status-name", text: statusLabel(status.task) }),
        h("span", {
          class: "status-detail",
          text: statusCount(status.task, status.itemCount),
        }),
        h("span", { class: "status-time", text: timeText }),
        !status.ok && status.error
          ? h("div", { class: "status-error", text: status.error })
          : null,
      ],
    );
  });
}

function renderProfile(profileData) {
  els.profileError.hidden = true;
  const sites = Array.isArray(profileData.siteCounts)
    ? profileData.siteCounts
    : [];
  const kinds = profileData.kindCounts ?? { film: 0, tv: 0, unknown: 0 };
  const totalTitles = profileData.totalTitles ?? 0;
  const totalRatings = profileData.totalRatings ?? 0;
  const connected = sites.filter((entry) => entry.count > 0).length;

  els.profileStats.replaceChildren(
    statCard(
      "Titles rated",
      fmtNumber(totalTitles),
      `${fmtNumber(totalRatings)} site rating${totalRatings === 1 ? "" : "s"} total`,
    ),
    statCard(
      "Average rating",
      typeof profileData.overallAverage === "number"
        ? fmtScore(profileData.overallAverage, 2)
        : "—",
      "Averaged per title across sites",
    ),
    statCard(
      "Films / TV",
      `${fmtNumber(kinds.film ?? 0)} / ${fmtNumber(kinds.tv ?? 0)}`,
      (kinds.unknown ?? 0) > 0
        ? `${kinds.unknown} unknown kind`
        : "Consolidated rated titles",
    ),
    statCard(
      "Sites with ratings",
      `${connected} / 6`,
      sites.length > 0
        ? "All six sites read during refresh"
        : "Run recs refresh to read",
    ),
  );

  els.profileSites.replaceChildren(...renderProfileSites(sites));
  els.profileKinds.replaceChildren(...renderProfileKinds(kinds));
  els.profileDistribution.replaceChildren(
    ...renderDistribution(profileData.ratingDistribution),
  );
  els.profileDecades.replaceChildren(...renderDecades(profileData.decades));

  const statuses = Array.isArray(meta?.sourceStatuses)
    ? meta.sourceStatuses
    : [];
  els.profileStatuses.replaceChildren(...renderStatuses(statuses));
  els.profileRefreshNote.textContent = meta?.lastRefreshAt
    ? `Last refresh ${fmtFullDateTime(meta.lastRefreshAt)} · ${fmtNumber(meta.totalRecommendations ?? 0)} picks from ${fmtNumber(meta.totalTitles ?? 0)} rated titles.`
    : "No refresh recorded yet. Run moviesync recs refresh to populate this page.";
}

function showProfileError(message) {
  els.profileErrorText.textContent = message;
  els.profileError.hidden = false;
}

async function loadProfile() {
  els.profileError.hidden = true;
  if (hostedMode) void loadHostedSyncPanel();
  const generation = hostedAuthGeneration;
  try {
    const [profileData, metadata] = await Promise.all([
      apiGet("/api/profile"),
      apiGet("/api/meta"),
    ]);
    if (generation !== hostedAuthGeneration) return;
    meta = metadata;
    renderMeta();
    renderProfile(profileData);
  } catch (error) {
    if (generation === hostedAuthGeneration) {
      showProfileError(errorMessage(error));
    }
  }
}

/* ---------- Skipped view ---------- */

function setSkippedBadge(count) {
  els.tabSkippedCount.textContent = fmtNumber(count);
  els.tabSkippedCount.hidden = count === 0;
  if (meta) meta.skippedCount = count;
}

function showSkippedError(message) {
  els.skippedErrorText.textContent = message;
  els.skippedError.hidden = false;
  els.skippedCards.hidden = true;
  els.skippedEmpty.hidden = true;
}

function renderSkipped(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  const total = typeof data.total === "number" ? data.total : items.length;
  setSkippedBadge(total);
  els.skippedError.hidden = true;
  const skipScope = hostedMode
    ? "hidden from every Picks view in your account"
    : "hidden from every Picks view on this device";
  els.skippedSummary.textContent =
    total === 0
      ? "No skipped titles"
      : `${fmtNumber(total)} skipped title${total === 1 ? "" : "s"} · ${skipScope}`;
  if (items.length === 0) {
    els.skippedCards.replaceChildren();
    els.skippedCards.hidden = true;
    els.skippedEmpty.hidden = false;
    return;
  }
  els.skippedEmpty.hidden = true;
  els.skippedCards.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const rec of items)
    fragment.appendChild(renderCard(rec, { skipped: true }));
  els.skippedCards.replaceChildren(fragment);
  els.skippedCards.setAttribute("aria-busy", "false");
}

async function loadSkipped() {
  if (state.view !== "skipped") return;
  const generation = hostedAuthGeneration;
  els.skippedError.hidden = true;
  els.skippedCards.setAttribute("aria-busy", "true");
  try {
    await waitForSkipSaves();
    if (state.view !== "skipped" || generation !== hostedAuthGeneration) {
      return;
    }
    const data = await apiGet("/api/skipped");
    if (state.view !== "skipped" || generation !== hostedAuthGeneration) {
      return;
    }
    const items = Array.isArray(data.items) ? data.items : [];
    const total = typeof data.total === "number" ? data.total : items.length;
    currentSkipped = { total, items };
    renderSkipped(currentSkipped);
  } catch (error) {
    if (state.view !== "skipped" || generation !== hostedAuthGeneration) {
      return;
    }
    showSkippedError(errorMessage(error));
  } finally {
    if (generation === hostedAuthGeneration) {
      els.skippedCards.setAttribute("aria-busy", "false");
    }
  }
}

/* ---------- Reload / view switching ---------- */

async function reloadAll() {
  els.reloadButton.classList.add("is-spinning");
  try {
    if (hostedMode) await refreshHostedAccount();
    await loadMeta();
    if (state.view === "profile") {
      await loadProfile();
    } else if (state.view === "skipped") {
      await loadSkipped();
    } else {
      currentPage = null;
      await loadRecommendations();
    }
  } catch (error) {
    if (state.view === "profile") showProfileError(errorMessage(error));
    else if (state.view === "skipped") showSkippedError(errorMessage(error));
    else showError(errorMessage(error));
  } finally {
    window.setTimeout(
      () => els.reloadButton.classList.remove("is-spinning"),
      450,
    );
  }
}

function renderView() {
  const isProfile = state.view === "profile";
  const isSkipped = state.view === "skipped";
  els.picksView.hidden = isProfile || isSkipped;
  els.skippedView.hidden = !isSkipped;
  els.profileView.hidden = !isProfile;
  els.tabs.forEach((tab) => {
    const active = tab.dataset.view === state.view;
    tab.classList.toggle("is-active", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  document.title = isProfile
    ? "Profile — Moviesync Recs"
    : isSkipped
      ? "Skipped — Moviesync Recs"
      : "Moviesync Recs";
  applyOnboardingState();
}

function setView(view) {
  if (view !== "picks" && view !== "profile" && view !== "skipped") return;
  if (state.view === view) return;
  window.clearTimeout(searchTimer);
  state.view = view;
  syncUrl("push");
  renderView();
  if (view === "profile") loadProfile();
  else if (view === "skipped") loadSkipped();
  else loadRecommendations();
}

/* ---------- Wiring ---------- */

function bindEvents() {
  els.tabs.forEach((tab) => {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  });
  els.reloadButton.addEventListener("click", () => reloadAll());
  els.signOutButton.addEventListener("click", () => {
    void signOutHosted();
  });
  els.onboardingProfileButton.addEventListener("click", () =>
    setView("profile"),
  );
  els.tokenForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void createHostedToken();
  });
  els.tokenList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-token-id]");
    if (!button) return;
    void revokeHostedToken(button.dataset.tokenId ?? "");
  });
  els.copyTokenCommand.addEventListener("click", () => {
    void copyTokenCommand();
  });
  els.dismissTokenReveal.addEventListener("click", () => {
    hideTokenReveal();
    els.tokenLabel?.focus();
  });
  els.deleteDataButton.addEventListener("click", () => openDeleteDataDialog());
  els.cancelDeleteDataButton.addEventListener("click", () => {
    if (els.deleteDataDialog.open) els.deleteDataDialog.close();
  });
  els.confirmDeleteDataButton.addEventListener("click", () => {
    void confirmDeleteHostedData();
  });
  els.deleteDataDialog.addEventListener("click", (event) => {
    if (event.target === els.deleteDataDialog) els.deleteDataDialog.close();
  });
  els.retryButton.addEventListener("click", () => reloadAll());
  els.profileRetryButton.addEventListener("click", () => loadProfile());
  els.skippedRetryButton.addEventListener("click", () => loadSkipped());
  els.skippedBackButton.addEventListener("click", () => setView("picks"));

  els.filtersForm.addEventListener("submit", (event) => {
    event.preventDefault();
    applyControls("push");
  });

  els.qInput.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.q = els.qInput.value.trim();
      state.page = 1;
      els.resetButton.hidden = !hasActiveFilters();
      markCriteriaDirty();
      syncUrl("replace");
      hideError();
      loadRecommendations();
    }, 260);
  });

  els.typeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      readControls();
      state.type = button.dataset.type;
      commitStateChange("push");
    });
  });

  for (const select of [
    els.sortSelect,
    els.minSourcesSelect,
    els.limitSelect,
  ]) {
    select.addEventListener("change", () => {
      readControls();
      if (select === els.limitSelect) {
        state.limit = [24, 48, 96].includes(Number(els.limitSelect.value))
          ? Number(els.limitSelect.value)
          : 24;
      }
      commitStateChange("push");
    });
  }

  els.yearInput.addEventListener("change", () => {
    readControls();
    if (state.year) {
      state.yearFrom = "";
      state.yearTo = "";
      state.decade = "";
    }
    commitStateChange("push");
  });
  for (const input of [els.yearFromInput, els.yearToInput]) {
    input.addEventListener("change", () => {
      readControls();
      if (state.yearFrom || state.yearTo) {
        state.year = "";
        state.decade = "";
      }
      commitStateChange("push");
    });
  }
  els.decadeSelect.addEventListener("change", () => {
    readControls();
    if (state.decade) {
      state.year = "";
      state.yearFrom = "";
      state.yearTo = "";
    }
    commitStateChange("push");
  });

  for (const input of [els.minScoreInput, els.maxScoreInput]) {
    input.addEventListener("change", () => {
      readControls();
      commitStateChange("push");
    });
  }

  for (const range of rangeInputs) {
    for (const input of [range.minEl, range.maxEl]) {
      input.addEventListener("change", () => {
        readControls();
        commitStateChange("push");
      });
    }
  }

  for (const input of [els.minVotesInput, els.votesSourceSelect]) {
    input.addEventListener("change", () => {
      readControls();
      commitStateChange("push");
    });
  }

  els.genreModeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      readControls();
      state.genreMode = button.dataset.genreMode === "all" ? "all" : "any";
      commitStateChange("push");
    });
  });

  for (const cfg of multiSelects) {
    cfg.trigger.addEventListener("click", () => {
      if (cfg.trigger.disabled) return;
      if (cfg.panel.hidden) openMultiPanel(cfg);
      else closeMultiPanel(cfg);
    });
    cfg.panel.addEventListener("change", (event) => {
      if (!(event.target instanceof HTMLInputElement)) return;
      readControls();
      commitStateChange("push");
    });
    cfg.root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !cfg.panel.hidden) {
        event.stopPropagation();
        closeMultiPanel(cfg);
        cfg.trigger.focus();
      } else if (
        event.key === "ArrowDown" &&
        event.target === cfg.trigger &&
        cfg.panel.hidden
      ) {
        event.preventDefault();
        openMultiPanel(cfg);
        const first = cfg.panel.querySelector(
          '.multi-panel input[type="checkbox"], input[type="checkbox"]',
        );
        if (first) first.focus();
      }
    });
  }
  document.addEventListener("click", (event) => {
    for (const cfg of multiSelects) {
      if (!cfg.panel.hidden && !cfg.root.contains(event.target)) {
        closeMultiPanel(cfg);
      }
    }
  });
  window.addEventListener("resize", () => closeAllMultiPanels());
  els.advancedFilters.addEventListener("toggle", () => {
    if (!els.advancedFilters.open) closeAllMultiPanels();
  });

  els.sourceChips.forEach((button) => {
    button.addEventListener("click", () => {
      readControls();
      const site = button.dataset.source;
      state.sources = state.sources.includes(site)
        ? state.sources.filter((entry) => entry !== site)
        : [...state.sources, site];
      commitStateChange("push");
    });
  });

  els.sourceModeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      readControls();
      state.sourceMode = button.dataset.sourceMode === "all" ? "all" : "any";
      commitStateChange("push");
    });
  });

  els.resetButton.addEventListener("click", resetFilters);

  els.presetSelect.addEventListener("change", () => {
    const presetId = els.presetSelect.value;
    if (presetId === "") {
      void clearActivePresetInStore().catch((error) => {
        renderPresetOptions();
        showToast(errorMessage(error));
      });
      return;
    }
    void selectPreset(presetId);
  });
  els.presetResetButton.addEventListener("click", () => {
    void resetPresetChanges();
  });
  els.presetSaveButton.addEventListener("click", () => openPresetDialog(true));
  els.presetManageButton.addEventListener("click", () =>
    openPresetDialog(false),
  );
  els.presetForm.addEventListener("submit", (event) => {
    void handlePresetFormSubmit(event);
  });
  els.presetEditCancel.addEventListener("click", () => cancelPresetEdit());
  els.presetDialogClose.addEventListener("click", () => closePresetDialog());
  els.presetDialog.addEventListener("click", (event) => {
    if (event.target === els.presetDialog) closePresetDialog();
  });
  els.presetDialog.addEventListener("close", () => {
    resetPresetEditState();
  });

  els.detailClose.addEventListener("click", () => els.detailDialog.close());
  els.detailDialog.addEventListener("click", (event) => {
    if (event.target === els.detailDialog) els.detailDialog.close();
  });
  els.detailDialog.addEventListener("close", () => {
    document.body.classList.remove("modal-open");
    if (lastTrigger && typeof lastTrigger.focus === "function")
      lastTrigger.focus();
  });

  window.addEventListener("popstate", () => {
    window.clearTimeout(searchTimer);
    closeAllMultiPanels();
    state = readStateFromUrl();
    els.advancedFilters.open = advancedFilterCount() > 0;
    syncControls();
    renderView();
    if (state.view === "profile") loadProfile();
    else if (state.view === "skipped") loadSkipped();
    else loadRecommendations();
  });
  window.addEventListener("pagehide", () => {
    if (hostedMode) void flushCriteriaSave(true);
  });
}

function bindEventsOnce() {
  if (eventsBound) return;
  eventsBound = true;
  bindEvents();
}

/* ---------- Hosted auth / boot ---------- */

function applyHostedCopy() {
  if (!hostedMode) return;
  if (els.skippedEyebrow)
    els.skippedEyebrow.textContent = "Hidden from your picks";
  if (els.skippedHeroCopy) {
    els.skippedHeroCopy.textContent =
      "Titles you skip are hidden from every Picks view in your account. Your ratings on the six sites are untouched — restore a title to bring it back.";
  }
  if (els.skippedEmptyCopy) {
    els.skippedEmptyCopy.textContent =
      "Use Skip on a card or in a title's detail dialog to hide it from every Picks view in your account. Your ratings stay untouched.";
  }
  if (els.footerScope)
    els.footerScope.textContent = "Hosted at movies.alexjust.xyz";
  if (els.footerNote) {
    els.footerNote.textContent =
      "Synced from your local Moviesync app, read-only";
  }
  if (els.syncSection) els.syncSection.hidden = false;
}

function applyOnboardingState() {
  const noSnapshot =
    hostedMode &&
    currentAccount !== null &&
    currentAccount.hasSnapshot === false;
  if (els.hostedOnboarding) {
    els.hostedOnboarding.hidden = !(noSnapshot && state.view === "picks");
  }
  if (els.picksView)
    els.picksView.classList.toggle("is-onboarding", noSnapshot);
}

async function loadHostedConfig() {
  try {
    const response = await fetch("/api/config", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return { hosted: false };
    const config = await response.json();
    return config && config.hosted === true ? config : { hosted: false };
  } catch {
    return { hosted: false };
  }
}

function loadScript(src, dataset) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.crossOrigin = "anonymous";
    Object.assign(script.dataset, dataset);
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => reject(new Error("Could not load sign-in service")),
      { once: true },
    );
    document.head.appendChild(script);
  });
}

async function loadClerk(config) {
  const base = String(config.clerkFrontendApi ?? "").replace(/\/$/, "");
  const key = String(config.clerkPublishableKey ?? "");
  if (!base || !key) throw new Error("Sign-in is not configured");
  await loadScript(
    `${base}/npm/@clerk/clerk-js@${CLERK_JS_MAJOR}/dist/clerk.browser.js`,
    { clerkPublishableKey: key },
  );
  const instance = window.Clerk;
  if (!instance || typeof instance.load !== "function") {
    throw new Error("Sign-in SDK unavailable");
  }
  await instance.load({ telemetry: false });
  return instance;
}

function updateAccountLinks() {
  if (!hostedConfig) return;
  const base = String(hostedConfig.accountsUrl ?? "").replace(/\/$/, "");
  const redirect = encodeURIComponent(window.location.href);
  if (els.signInLink) {
    els.signInLink.href = `${base}/sign-in?redirect_url=${redirect}`;
  }
  if (els.signUpLink) {
    els.signUpLink.href = `${base}/sign-up?redirect_url=${redirect}`;
  }
  if (els.accountLink) {
    els.accountLink.href = `${base}/user?redirect_url=${redirect}`;
  }
}

function showSignedOutView(message) {
  hostedAuthGeneration += 1;
  activeRequest += 1;
  if (els.shell) els.shell.classList.add("is-signed-out");
  if (els.signedOutView) els.signedOutView.hidden = false;
  if (els.accountBar) els.accountBar.hidden = true;
  if (els.hostedOnboarding) els.hostedOnboarding.hidden = true;
  if (els.picksView) els.picksView.classList.remove("is-onboarding");
  if (els.syncSection) els.syncSection.hidden = true;
  if (els.deleteDataDialog?.open) els.deleteDataDialog.close();
  if (els.detailDialog?.open) els.detailDialog.close();
  if (els.presetDialog?.open) els.presetDialog.close();
  if (els.detailBody) els.detailBody.replaceChildren();
  presets = [];
  activePresetId = null;
  resetPresetEditState();
  renderPresetOptions();
  if (els.signedOutMessage) {
    els.signedOutMessage.textContent =
      message ||
      "Your picks, saved filters, skips, and profile are tied to your account. Sign in or create an account to continue.";
  }
  updateAccountLinks();
  currentUser = null;
  currentAccount = null;
  currentPage = null;
  currentSkipped = null;
  meta = null;
  skippedRecordCache.clear();
  pendingSkipDesired.clear();
  criteriaDirty = false;
  pendingCriteria = null;
  window.clearTimeout(criteriaSaveTimer);
  hideTokenReveal();
  clearTokenError();
  if (els.tokenList) els.tokenList.replaceChildren();
  if (els.tokenLabel) els.tokenLabel.value = "";
  if (els.syncConsent) els.syncConsent.checked = false;
  if (els.syncStatus) els.syncStatus.textContent = "";
  if (els.profileRefreshNote) els.profileRefreshNote.textContent = "";
  for (const container of [
    els.profileStats,
    els.profileSites,
    els.profileKinds,
    els.profileDistribution,
    els.profileDecades,
    els.profileStatuses,
  ]) {
    container?.replaceChildren();
  }
  if (els.cards) els.cards.replaceChildren();
  if (els.skippedCards) els.skippedCards.replaceChildren();
  if (els.pagination) els.pagination.replaceChildren();
  setSkippedBadge(0);
}

function renderAccountBar() {
  if (!currentUser || !els.accountBar) return;
  const display = currentUser.email || currentUser.name || "Account";
  els.accountName.textContent = display;
  els.accountName.title =
    currentUser.name && currentUser.email ? currentUser.name : display;
  updateAccountLinks();
  els.accountBar.hidden = false;
}

function showSignedInShell() {
  if (els.shell) els.shell.classList.remove("is-signed-out");
  if (els.signedOutView) els.signedOutView.hidden = true;
  applyHostedCopy();
}

function trackConsentVersion(account) {
  if (
    account &&
    typeof account.requiredConsentVersion === "number" &&
    Number.isFinite(account.requiredConsentVersion)
  ) {
    requiredConsentVersion = account.requiredConsentVersion;
  }
}

async function refreshHostedAccount() {
  if (!hostedMode) return null;
  const generation = hostedAuthGeneration;
  try {
    const me = await apiGet("/api/me");
    if (
      generation !== hostedAuthGeneration ||
      els.shell?.classList.contains("is-signed-out")
    ) {
      return null;
    }
    currentAccount = me;
    trackConsentVersion(me);
    applyAccountPresets(me);
    if (me.user) currentUser = me.user;
    renderAccountBar();
    applyOnboardingState();
    return me;
  } catch {
    return null;
  }
}

function renderSyncStatus(account) {
  if (!els.syncStatus) return;
  els.syncStatus.textContent = account.lastSyncAt
    ? `Last synced ${fmtFullDateTime(account.lastSyncAt)}.`
    : "No snapshot synced yet.";
}

function renderConsentRow(account) {
  if (!els.syncConsentRow || !els.syncConsent) return;
  trackConsentVersion(account);
  const version =
    typeof account.requiredConsentVersion === "number"
      ? account.requiredConsentVersion
      : requiredConsentVersion;
  const needsConsent =
    !account.syncConsentAt || account.consentVersion !== version;
  els.syncConsentRow.hidden = !needsConsent;
  els.syncConsent.disabled = !needsConsent;
}

function renderTokens(tokens) {
  if (!els.tokenList) return;
  if (!Array.isArray(tokens) || tokens.length === 0) {
    els.tokenList.replaceChildren(
      h("p", { class: "token-empty", text: "No CLI tokens yet." }),
    );
    return;
  }
  const list = h("ul", { class: "token-items" });
  for (const token of tokens) {
    const prefix = String(token.prefix ?? "");
    const label = String(token.label ?? "CLI token");
    const created = fmtDateTime(token.createdAt);
    const used = token.lastUsedAt
      ? `Last used ${fmtDateTime(token.lastUsedAt)}`
      : "Never used";
    const revokeButton = h("button", {
      class: "btn token-revoke",
      attrs: {
        type: "button",
        "data-token-id": String(token.id ?? ""),
        "aria-label": `Revoke token ${label} (${prefix}…)`,
      },
      text: "Revoke",
    });
    list.appendChild(
      h("li", { class: "token-row" }, [
        h("div", { class: "token-meta" }, [
          h("span", { class: "token-prefix", text: `${prefix}…` }),
          h("span", { class: "token-label", text: label }),
          h("span", {
            class: "token-dates",
            text: `Created ${created} · ${used}`,
          }),
        ]),
        revokeButton,
      ]),
    );
  }
  els.tokenList.replaceChildren(list);
}

function clearTokenError() {
  if (!els.syncTokenError) return;
  els.syncTokenError.textContent = "";
  els.syncTokenError.hidden = true;
}

function showTokenError(message) {
  if (!els.syncTokenError) return;
  els.syncTokenError.textContent = message;
  els.syncTokenError.hidden = false;
}

function hideTokenReveal() {
  if (!els.tokenReveal) return;
  els.tokenReveal.hidden = true;
  if (els.tokenRevealValue) els.tokenRevealValue.textContent = "";
  if (els.tokenCommand) els.tokenCommand.textContent = "";
  if (els.copyTokenCommand) els.copyTokenCommand.textContent = "Copy command";
}

function showTokenReveal(token) {
  if (!els.tokenReveal || !els.tokenRevealValue || !els.tokenCommand) return;
  els.tokenRevealValue.textContent = token;
  els.tokenCommand.textContent = `MOVIESYNC_RECS_TOKEN=${token} moviesync recs push`;
  els.copyTokenCommand.textContent = "Copy command";
  els.tokenReveal.hidden = false;
}

async function loadHostedSyncPanel() {
  if (!hostedMode) return;
  const generation = hostedAuthGeneration;
  try {
    const me = await apiGet("/api/me");
    if (
      generation !== hostedAuthGeneration ||
      els.shell?.classList.contains("is-signed-out")
    ) {
      return;
    }
    currentAccount = me;
    trackConsentVersion(me);
    applyAccountPresets(me);
    if (me.user) currentUser = me.user;
    renderAccountBar();
    applyOnboardingState();
    renderSyncStatus(me);
    renderConsentRow(me);
    const tokensData = await apiGet("/api/me/tokens");
    if (
      generation !== hostedAuthGeneration ||
      els.shell?.classList.contains("is-signed-out")
    ) {
      return;
    }
    renderTokens(tokensData.tokens ?? []);
  } catch (error) {
    if (
      generation === hostedAuthGeneration &&
      !els.shell?.classList.contains("is-signed-out")
    ) {
      showToast(errorMessage(error));
    }
  }
}

async function createHostedToken() {
  if (!hostedMode || !els.tokenForm) return;
  const generation = hostedAuthGeneration;
  clearTokenError();
  const needsConsent = !els.syncConsentRow.hidden;
  if (needsConsent && !els.syncConsent.checked) {
    showTokenError("Please confirm the sync disclosure first.");
    els.syncConsent.focus();
    return;
  }
  const label = els.tokenLabel.value.trim();
  const body = {
    ...(label !== "" ? { label } : {}),
    ...(needsConsent
      ? { consent: true, consentVersion: requiredConsentVersion }
      : {}),
  };
  els.createTokenButton.disabled = true;
  try {
    const result = await apiSend("/api/me/tokens", "POST", body);
    if (generation !== hostedAuthGeneration) return;
    showTokenReveal(result.token);
    els.tokenLabel.value = "";
    await loadHostedSyncPanel();
  } catch (error) {
    if (
      generation === hostedAuthGeneration &&
      !els.shell?.classList.contains("is-signed-out")
    ) {
      showTokenError(errorMessage(error));
    }
  } finally {
    els.createTokenButton.disabled = false;
  }
}

async function revokeHostedToken(tokenId) {
  if (!hostedMode || !tokenId) return;
  const generation = hostedAuthGeneration;
  try {
    await apiSend(`/api/me/tokens/${encodeURIComponent(tokenId)}`, "DELETE");
    if (generation !== hostedAuthGeneration) return;
    await loadHostedSyncPanel();
    if (generation === hostedAuthGeneration) showToast("Token revoked.");
  } catch (error) {
    if (generation === hostedAuthGeneration) showToast(errorMessage(error));
  }
}

let copyResetTimer = 0;

function showCopiedFeedback() {
  if (!els.copyTokenCommand) return;
  els.copyTokenCommand.textContent = "Copied";
  window.clearTimeout(copyResetTimer);
  copyResetTimer = window.setTimeout(() => {
    if (els.copyTokenCommand) {
      els.copyTokenCommand.textContent = "Copy command";
    }
  }, 2000);
}

async function copyTokenCommand() {
  const command = els.tokenCommand?.textContent ?? "";
  if (command === "") return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(command);
      showCopiedFeedback();
      return;
    }
  } catch {
    // Fall through to selection-based copy.
  }
  try {
    const range = document.createRange();
    range.selectNodeContents(els.tokenCommand);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (document.execCommand?.("copy")) {
      showCopiedFeedback();
      return;
    }
  } catch {
    // Ignore and show manual-copy hint below.
  }
  showToast("Select the command and copy it manually.");
}

function openDeleteDataDialog() {
  if (!hostedMode || !els.deleteDataDialog) return;
  if (typeof els.deleteDataDialog.showModal === "function") {
    els.deleteDataDialog.showModal();
  } else if (
    window.confirm(
      "Delete all synced Moviesync data from this account? Your local database is untouched.",
    )
  ) {
    void confirmDeleteHostedData();
  }
}

async function confirmDeleteHostedData() {
  if (!hostedMode) return;
  els.confirmDeleteDataButton.disabled = true;
  try {
    await apiSend("/api/me/data", "DELETE");
    if (els.deleteDataDialog.open) els.deleteDataDialog.close();
    window.location.reload();
  } catch (error) {
    if (els.deleteDataDialog.open) els.deleteDataDialog.close();
    showToast(errorMessage(error));
  } finally {
    els.confirmDeleteDataButton.disabled = false;
  }
}

async function signOutHosted() {
  try {
    await clerk?.signOut?.();
  } catch {
    // Even if Clerk sign-out fails, show the signed-out view.
  }
  showSignedOutView();
}

async function initWithState(nextState, restored) {
  state = nextState;
  els.advancedFilters.open = advancedFilterCount() > 0;
  syncControls();
  renderView();
  if (restored) {
    const previousSuppress = suppressCriteriaSave;
    suppressCriteriaSave = hostedMode;
    syncUrl("replace");
    suppressCriteriaSave = previousSuppress;
  }
  try {
    await loadMeta();
  } catch (error) {
    if (state.view === "picks") showError(errorMessage(error));
    else if (state.view === "skipped") showSkippedError(errorMessage(error));
    else showProfileError(errorMessage(error));
  }
  if (state.view === "profile") await loadProfile();
  else if (state.view === "skipped") await loadSkipped();
  else await loadRecommendations();
}

async function initLocal() {
  const urlParams = new URLSearchParams(window.location.search);
  const urlState = readStateFromParams(urlParams);
  let restored = false;
  let next = urlState;
  if (!urlHasExplicitCriteria(urlParams)) {
    const storedState = loadStoredCriteriaState(urlState.view);
    if (storedState) {
      next = storedState;
      restored = true;
    }
  }
  loadLocalPresetState();
  bindEventsOnce();
  renderPresetOptions();
  await initWithState(next, restored);
}

async function bootHosted() {
  hostedMode = true;
  if (els.shell) els.shell.classList.add("is-hosted");
  try {
    clerk = await loadClerk(hostedConfig);
  } catch {
    showSignedOutView(
      "Sign-in is temporarily unavailable. Please reload the page.",
    );
    return;
  }
  if (!clerk.user) {
    showSignedOutView();
    return;
  }
  let me;
  try {
    me = await apiGet("/api/me");
  } catch {
    showSignedOutView();
    return;
  }
  currentAccount = me;
  trackConsentVersion(me);
  applyAccountPresets(me);
  currentUser = me.user || {
    id: clerk.user.id,
    email: clerk.user.primaryEmailAddress?.emailAddress ?? undefined,
    name: clerk.user.fullName ?? undefined,
  };
  showSignedInShell();
  renderAccountBar();
  bindEventsOnce();

  const urlParams = new URLSearchParams(window.location.search);
  const urlState = readStateFromParams(urlParams);
  let next = urlState;
  let restored = false;
  if (
    !urlHasExplicitCriteria(urlParams) &&
    typeof me.criteria === "string" &&
    me.criteria !== ""
  ) {
    next = storedCriteriaState(me.criteria, urlState.view);
    restored = true;
  }
  await initWithState(next, restored);
}

async function boot() {
  const config = await loadHostedConfig();
  if (!config.hosted) {
    hostedMode = false;
    await initLocal();
    return;
  }
  hostedConfig = config;
  await bootHosted();
}

void boot();
