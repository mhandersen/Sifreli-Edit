import type { AppSettings } from "./types";

export interface ThemePalette {
  bg: string;
  surface: string;
  surface_alt: string;
  border: string;
  text: string;
  text_muted: string;
  accent: string;
  accent_hover: string;
  accent_text: string;
  editor_bg: string;
  editor_fg: string;
  gutter_bg: string;
  gutter_fg: string;
  ruler_bg: string;
  ruler_fg: string;
  cursor_indicator_fg: string;
  marker_fg: string;
  marker_bg: string;
  multi_caret_fg: string;
  toolbar_icon_1: string;
  toolbar_icon_2: string;
  toolbar_icon_3: string;
  current_line: string;
  selection_bg: string;
  selection_fg: string;
  toast_info_bg: string;
  toast_info_fg: string;
  toast_info_border: string;
  toast_warn_bg: string;
  toast_warn_fg: string;
  toast_warn_border: string;
  toast_ok_bg: string;
  toast_ok_fg: string;
  toast_ok_border: string;
}

export const THEME_LABELS: Record<string, string> = {
  dark: "Dark",
  medium: "Medium",
  bright: "Bright",
  soft_bright: "Soft Bright",
  midnight: "Midnight",
  sepia: "Sepia",
  nord: "Nord",
  forest: "Forest",
  deep_teal: "Deep Teal",
  warm_plum: "Warm Plum",
  high_contrast_dark: "Dark High Contrast",
  high_contrast_light: "Light High Contrast",
};

export const THEME_DESCRIPTIONS: Record<string, string> = {
  dark: "Deep charcoal-black editor canvas with crisp light text and subtle dark chrome for high-focus night editing.",
  medium:
    "Balanced slate-grey editor surface with muted yellow/gold toolbar accents, giving a softer low-glare look than pure dark mode.",
  bright:
    "Clean white paper-like workspace with subtle cool-grey gutters and light borders for daytime clarity.",
  soft_bright:
    "A slightly dimmed, cool-grey light theme that softens the glare of Bright while keeping crisp dark text and clean accents.",
  midnight:
    "Deep navy/OLED-style dark theme with cool blue-tinted highlights and low-brightness chrome.",
  sepia:
    "Warm parchment and cream tones designed to reduce eye strain during long reading and writing sessions.",
  nord: "Calm, muted arctic blue-grey palette with frost-toned accents and low-fatigue contrast.",
  forest:
    "A calm, mid-dark mossy green theme with soft sage accents and warm amber highlights.",
  deep_teal:
    "A calm, focused blue-green theme with deep ocean surfaces and soft seafoam highlights.",
  warm_plum:
    "A deep, cozy plum-charcoal theme with muted rose-tinted highlights and warm gold accents.",
  high_contrast_dark:
    "Maximum-legibility accessibility theme with stark foreground/background separation and unambiguous active states.",
  high_contrast_light:
    "A crisp pure-white and jet-black theme with bold borders and bright yellow active-line highlights for maximum daytime readability.",
};

export const THEMES: Record<string, ThemePalette> = {
  bright: {
    bg: "#F5F6F8",
    surface: "#FFFFFF",
    surface_alt: "#EBEEF3",
    border: "#D4D9E2",
    text: "#1E2430",
    text_muted: "#5E6778",
    accent: "#2563EB",
    accent_hover: "#1D4ED8",
    accent_text: "#FFFFFF",
    editor_bg: "#FFFFFF",
    editor_fg: "#1E2430",
    gutter_bg: "#F1F3F7",
    gutter_fg: "#8A94A6",
    ruler_bg: "#F1F3F7",
    ruler_fg: "#8A94A6",
    cursor_indicator_fg: "#1E2430",
    marker_fg: "#22C55E",
    marker_bg: "#0F172A",
    multi_caret_fg: "#2563EB",
    toolbar_icon_1: "#2563EB",
    toolbar_icon_2: "#0F766E",
    toolbar_icon_3: "#B45309",
    current_line: "#F0F5FF",
    selection_bg: "#BFDBFE",
    selection_fg: "#1E2430",
    toast_info_bg: "#1E293B",
    toast_info_fg: "#F8FAFC",
    toast_info_border: "#334155",
    toast_warn_bg: "#EFF6FF",
    toast_warn_fg: "#1E3A5F",
    toast_warn_border: "#3B82F6",
    toast_ok_bg: "#ECFDF5",
    toast_ok_fg: "#065F46",
    toast_ok_border: "#10B981",
  },
  soft_bright: {
    bg: "#D7DEE8",
    surface: "#E2E7F0",
    surface_alt: "#CDD6E3",
    border: "#BCC6D6",
    text: "#1B2432",
    text_muted: "#526075",
    accent: "#2563EB",
    accent_hover: "#1D4ED8",
    accent_text: "#FFFFFF",
    editor_bg: "#E5EAF1",
    editor_fg: "#1A2230",
    gutter_bg: "#D8DFE9",
    gutter_fg: "#64748B",
    ruler_bg: "#D4DCE7",
    ruler_fg: "#59687D",
    cursor_indicator_fg: "#1E293B",
    marker_fg: "#16A34A",
    marker_bg: "#0F172A",
    multi_caret_fg: "#2563EB",
    toolbar_icon_1: "#2563EB",
    toolbar_icon_2: "#0F766E",
    toolbar_icon_3: "#B45309",
    current_line: "#CED7E6",
    selection_bg: "#B4CCF0",
    selection_fg: "#111827",
    toast_info_bg: "#1E293B",
    toast_info_fg: "#F8FAFC",
    toast_info_border: "#334155",
    toast_warn_bg: "#DBEAFE",
    toast_warn_fg: "#1E3A5F",
    toast_warn_border: "#3B82F6",
    toast_ok_bg: "#DCFCE7",
    toast_ok_fg: "#14532D",
    toast_ok_border: "#16A34A",
  },
  medium: {
    bg: "#363D49",
    surface: "#404856",
    surface_alt: "#4B5464",
    border: "#5A6578",
    text: "#F1F4F9",
    text_muted: "#BCC5D4",
    accent: "#4C8DF6",
    accent_hover: "#6BA3FA",
    accent_text: "#FFFFFF",
    editor_bg: "#444D5C",
    editor_fg: "#F3F6FA",
    gutter_bg: "#3B4350",
    gutter_fg: "#A2AEBF",
    ruler_bg: "#3B4350",
    ruler_fg: "#A2AEBF",
    cursor_indicator_fg: "#F3F6FA",
    marker_fg: "#22C55E",
    marker_bg: "#1E293B",
    multi_caret_fg: "#60A5FA",
    toolbar_icon_1: "#7DD3FC",
    toolbar_icon_2: "#5EEAD4",
    toolbar_icon_3: "#FCD34D",
    current_line: "#4E5869",
    selection_bg: "#2F5E9E",
    selection_fg: "#FFFFFF",
    toast_info_bg: "#363F4D",
    toast_info_fg: "#F8FAFC",
    toast_info_border: "#64748B",
    toast_warn_bg: "#334155",
    toast_warn_fg: "#E0F2FE",
    toast_warn_border: "#60A5FA",
    toast_ok_bg: "#194738",
    toast_ok_fg: "#A7F3D0",
    toast_ok_border: "#10B981",
  },
  dark: {
    bg: "#181A1F",
    surface: "#21252B",
    surface_alt: "#282C34",
    border: "#333842",
    text: "#E6EAF0",
    text_muted: "#9AA3B2",
    accent: "#3B82F6",
    accent_hover: "#60A5FA",
    accent_text: "#FFFFFF",
    editor_bg: "#1E2228",
    editor_fg: "#E6EAF0",
    gutter_bg: "#1A1D23",
    gutter_fg: "#636D83",
    ruler_bg: "#1A1D23",
    ruler_fg: "#636D83",
    cursor_indicator_fg: "#E6EAF0",
    marker_fg: "#22C55E",
    marker_bg: "#0F172A",
    multi_caret_fg: "#3B82F6",
    toolbar_icon_1: "#60A5FA",
    toolbar_icon_2: "#34D399",
    toolbar_icon_3: "#FBBF24",
    current_line: "#262B34",
    selection_bg: "#2B4C7E",
    selection_fg: "#FFFFFF",
    toast_info_bg: "#2B313C",
    toast_info_fg: "#F1F5F9",
    toast_info_border: "#475569",
    toast_warn_bg: "#1E293B",
    toast_warn_fg: "#BAE6FD",
    toast_warn_border: "#38BDF8",
    toast_ok_bg: "#113328",
    toast_ok_fg: "#A7F3D0",
    toast_ok_border: "#10B981",
  },
  midnight: {
    bg: "#09111E",
    surface: "#0F1A2E",
    surface_alt: "#15233C",
    border: "#1F3252",
    text: "#E6EEF8",
    text_muted: "#8BA3C7",
    accent: "#2563EB",
    accent_hover: "#3B82F6",
    accent_text: "#FFFFFF",
    editor_bg: "#0D1829",
    editor_fg: "#E2ECF7",
    gutter_bg: "#0A1322",
    gutter_fg: "#6B82A8",
    ruler_bg: "#0A1322",
    ruler_fg: "#6B82A8",
    cursor_indicator_fg: "#93C5FD",
    marker_fg: "#38BDF8",
    marker_bg: "#082F49",
    multi_caret_fg: "#60A5FA",
    toolbar_icon_1: "#60A5FA",
    toolbar_icon_2: "#2DD4BF",
    toolbar_icon_3: "#FBBF24",
    current_line: "#162A4A",
    selection_bg: "#1D4ED8",
    selection_fg: "#FFFFFF",
    toast_info_bg: "#122138",
    toast_info_fg: "#E6EEF8",
    toast_info_border: "#253D66",
    toast_warn_bg: "#162844",
    toast_warn_fg: "#BAE6FD",
    toast_warn_border: "#38BDF8",
    toast_ok_bg: "#0E2E2B",
    toast_ok_fg: "#99F6E4",
    toast_ok_border: "#14B8A6",
  },
  sepia: {
    bg: "#E9E1CF",
    surface: "#F2EBDC",
    surface_alt: "#E3DAC6",
    border: "#D2C6AE",
    text: "#332A20",
    text_muted: "#7A6B56",
    accent: "#A65E2E",
    accent_hover: "#8E4D22",
    accent_text: "#FFFDF8",
    editor_bg: "#F8F3E6",
    editor_fg: "#2E261E",
    gutter_bg: "#EFE8D8",
    gutter_fg: "#8B7C66",
    ruler_bg: "#ECE4D2",
    ruler_fg: "#7F705B",
    cursor_indicator_fg: "#8B4F2B",
    marker_fg: "#5A8A4A",
    marker_bg: "#2E261E",
    multi_caret_fg: "#A65E2E",
    toolbar_icon_1: "#8B4D2B",
    toolbar_icon_2: "#5B6E47",
    toolbar_icon_3: "#B06A27",
    current_line: "#EFE7D4",
    selection_bg: "#DFC9A4",
    selection_fg: "#2B2118",
    toast_info_bg: "#3A3127",
    toast_info_fg: "#FAF5EA",
    toast_info_border: "#5C4F3E",
    toast_warn_bg: "#E9EEF4",
    toast_warn_fg: "#1E3A5F",
    toast_warn_border: "#4A7AB5",
    toast_ok_bg: "#EBF3E8",
    toast_ok_fg: "#2D5229",
    toast_ok_border: "#6E9F62",
  },
  nord: {
    bg: "#242933",
    surface: "#2E3440",
    surface_alt: "#3B4252",
    border: "#434C5E",
    text: "#ECEFF4",
    text_muted: "#9AA5B8",
    accent: "#5E81AC",
    accent_hover: "#81A1C1",
    accent_text: "#ECEFF4",
    editor_bg: "#2E3440",
    editor_fg: "#E5E9F0",
    gutter_bg: "#282E39",
    gutter_fg: "#6C7A96",
    ruler_bg: "#282E39",
    ruler_fg: "#7B88A1",
    cursor_indicator_fg: "#88C0D0",
    marker_fg: "#A3BE8C",
    marker_bg: "#242933",
    multi_caret_fg: "#88C0D0",
    toolbar_icon_1: "#81A1C1",
    toolbar_icon_2: "#88C0D0",
    toolbar_icon_3: "#EBCB8B",
    current_line: "#3B4252",
    selection_bg: "#4C566A",
    selection_fg: "#ECEFF4",
    toast_info_bg: "#2E3440",
    toast_info_fg: "#ECEFF4",
    toast_info_border: "#4C566A",
    toast_warn_bg: "#313D4F",
    toast_warn_fg: "#D8DEE9",
    toast_warn_border: "#81A1C1",
    toast_ok_bg: "#2B3B36",
    toast_ok_fg: "#D8E8CD",
    toast_ok_border: "#A3BE8C",
  },
  forest: {
    bg: "#1E2B24",
    surface: "#25352C",
    surface_alt: "#2E4136",
    border: "#3C5446",
    text: "#E8F0EA",
    text_muted: "#9BB3A4",
    accent: "#4E8F6B",
    accent_hover: "#61A881",
    accent_text: "#F5FBF7",
    editor_bg: "#27392E",
    editor_fg: "#E6EFE8",
    gutter_bg: "#213128",
    gutter_fg: "#7B9886",
    ruler_bg: "#213128",
    ruler_fg: "#83A18E",
    cursor_indicator_fg: "#A7D7B8",
    marker_fg: "#E6B85C",
    marker_bg: "#1E2B24",
    multi_caret_fg: "#86EFAC",
    toolbar_icon_1: "#8BC4A1",
    toolbar_icon_2: "#6ED3B3",
    toolbar_icon_3: "#E5B85C",
    current_line: "#344B3D",
    selection_bg: "#3F624E",
    selection_fg: "#F4FAF6",
    toast_info_bg: "#23342B",
    toast_info_fg: "#E8F0EA",
    toast_info_border: "#456151",
    toast_warn_bg: "#243542",
    toast_warn_fg: "#D8ECF8",
    toast_warn_border: "#60A5FA",
    toast_ok_bg: "#1F3B2E",
    toast_ok_fg: "#BBF7D0",
    toast_ok_border: "#4ADE80",
  },
  deep_teal: {
    bg: "#0C1E26",
    surface: "#102630",
    surface_alt: "#16323F",
    border: "#214656",
    text: "#E4F1F5",
    text_muted: "#8EB2C0",
    accent: "#0D8A8F",
    accent_hover: "#14A5AA",
    accent_text: "#FFFFFF",
    editor_bg: "#122832",
    editor_fg: "#E2F0F4",
    gutter_bg: "#0E222B",
    gutter_fg: "#6A93A3",
    ruler_bg: "#0E222B",
    ruler_fg: "#729CAC",
    cursor_indicator_fg: "#5EEAD4",
    marker_fg: "#2DD4BF",
    marker_bg: "#08242C",
    multi_caret_fg: "#5EEAD4",
    toolbar_icon_1: "#67C6E3",
    toolbar_icon_2: "#5EEAD4",
    toolbar_icon_3: "#F0C66B",
    current_line: "#1B3B48",
    selection_bg: "#225263",
    selection_fg: "#F2FBFE",
    toast_info_bg: "#132D38",
    toast_info_fg: "#E4F1F5",
    toast_info_border: "#275163",
    toast_warn_bg: "#153042",
    toast_warn_fg: "#BAE6FD",
    toast_warn_border: "#38BDF8",
    toast_ok_bg: "#0E332F",
    toast_ok_fg: "#99F6E4",
    toast_ok_border: "#14B8A6",
  },
  warm_plum: {
    bg: "#191119",
    surface: "#211722",
    surface_alt: "#2B1E2D",
    border: "#402E42",
    text: "#F2E9F2",
    text_muted: "#AE96B0",
    accent: "#A85582",
    accent_hover: "#C06A98",
    accent_text: "#FFF7FB",
    editor_bg: "#201520",
    editor_fg: "#EFE6EE",
    gutter_bg: "#1B121C",
    gutter_fg: "#8D748F",
    ruler_bg: "#1B121C",
    ruler_fg: "#957C97",
    cursor_indicator_fg: "#E295B8",
    marker_fg: "#E6B85C",
    marker_bg: "#191119",
    multi_caret_fg: "#F0ABFC",
    toolbar_icon_1: "#D99AB8",
    toolbar_icon_2: "#C4A2D8",
    toolbar_icon_3: "#E8BA61",
    current_line: "#342033",
    selection_bg: "#522E4B",
    selection_fg: "#FFF5FA",
    toast_info_bg: "#271A29",
    toast_info_fg: "#F2E9F2",
    toast_info_border: "#4C354F",
    toast_warn_bg: "#22293A",
    toast_warn_fg: "#D8E8FC",
    toast_warn_border: "#60A5FA",
    toast_ok_bg: "#1E332B",
    toast_ok_fg: "#BBF7D0",
    toast_ok_border: "#4ADE80",
  },
  high_contrast_dark: {
    bg: "#000000",
    surface: "#000000",
    surface_alt: "#0D0D0D",
    border: "#8A8A8A",
    text: "#FFFFFF",
    text_muted: "#D4D4D4",
    accent: "#FFE600",
    accent_hover: "#FFF066",
    accent_text: "#000000",
    editor_bg: "#000000",
    editor_fg: "#FFFFFF",
    gutter_bg: "#000000",
    gutter_fg: "#D4D4D4",
    ruler_bg: "#000000",
    ruler_fg: "#FFFFFF",
    cursor_indicator_fg: "#FFE600",
    marker_fg: "#00FF66",
    marker_bg: "#000000",
    multi_caret_fg: "#00FFFF",
    toolbar_icon_1: "#FFFFFF",
    toolbar_icon_2: "#7FFFD4",
    toolbar_icon_3: "#FFE600",
    current_line: "#141400",
    selection_bg: "#FFFFFF",
    selection_fg: "#000000",
    toast_info_bg: "#000000",
    toast_info_fg: "#FFFFFF",
    toast_info_border: "#FFFFFF",
    toast_warn_bg: "#000000",
    toast_warn_fg: "#FFE600",
    toast_warn_border: "#FFE600",
    toast_ok_bg: "#000000",
    toast_ok_fg: "#00FF66",
    toast_ok_border: "#00FF66",
  },
  high_contrast_light: {
    bg: "#FFFFFF",
    surface: "#FFFFFF",
    surface_alt: "#F4F4F4",
    border: "#000000",
    text: "#000000",
    text_muted: "#262626",
    accent: "#000000",
    accent_hover: "#262626",
    accent_text: "#FFFFFF",
    editor_bg: "#FFFFFF",
    editor_fg: "#000000",
    gutter_bg: "#FFFFFF",
    gutter_fg: "#000000",
    ruler_bg: "#FFFFFF",
    ruler_fg: "#000000",
    cursor_indicator_fg: "#000000",
    marker_fg: "#008000",
    marker_bg: "#FFFFFF",
    multi_caret_fg: "#0000CC",
    toolbar_icon_1: "#000000",
    toolbar_icon_2: "#000000",
    toolbar_icon_3: "#000000",
    current_line: "#FFF000",
    selection_bg: "#000000",
    selection_fg: "#FFFFFF",
    toast_info_bg: "#FFFFFF",
    toast_info_fg: "#000000",
    toast_info_border: "#000000",
    toast_warn_bg: "#FFF000",
    toast_warn_fg: "#000000",
    toast_warn_border: "#000000",
    toast_ok_bg: "#FFFFFF",
    toast_ok_fg: "#005A00",
    toast_ok_border: "#005A00",
  },
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeHexColor(
  val: string | undefined | null,
  fallback: string
): string {
  const trimmed = (val ?? "").trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

export function resolveTheme(
  themeId: string,
  overrides?: Record<string, string>
): ThemePalette {
  const base = THEMES[themeId] ?? THEMES.dark;
  const merged = { ...base };
  if (overrides) {
    for (const [key, val] of Object.entries(overrides)) {
      if (key in merged && typeof val === "string" && HEX_COLOR_RE.test(val.trim())) {
        (merged as Record<string, string>)[key] = val.trim();
      }
    }
  }
  return merged;
}

export function normalizeThemeId(themeId?: string): string {
  return themeId && themeId in THEMES ? themeId : "dark";
}

export function applyThemeToDocument(settings: AppSettings): ThemePalette {
  const themeId = normalizeThemeId(settings.theme);
  const overrides = settings.color_overrides?.[themeId];
  const palette = resolveTheme(themeId, overrides);
  const root = document.documentElement;
  root.setAttribute("data-theme", themeId);

  for (const [k, v] of Object.entries(palette)) {
    root.style.setProperty(`--${k.replace(/_/g, "-")}`, v);
  }
  const sbW = Math.max(6, Math.min(32, Number(settings.scrollbar_width) || 11));
  root.style.setProperty("--scrollbar-w", `${sbW}px`);

  // Marker dot color & toolbar icon colors (3 per skin, or single user override)
  root.style.setProperty("--marker-color", palette.marker_fg);
  const rawTbOverride = (settings.toolbar_icon_color || "").trim();
  const tbOverride = HEX_COLOR_RE.test(rawTbOverride) ? rawTbOverride : "";
  root.style.setProperty("--toolbar-icon-color", tbOverride || palette.text);
  root.style.setProperty(
    "--toolbar-icon-color-1",
    tbOverride || palette.toolbar_icon_1
  );
  root.style.setProperty(
    "--toolbar-icon-color-2",
    tbOverride || palette.toolbar_icon_2
  );
  root.style.setProperty(
    "--toolbar-icon-color-3",
    tbOverride || palette.toolbar_icon_3
  );

  // Block cursor color & transparency (1 = 0% transparent -> alpha 1.0, 5 = 50% -> alpha 0.5)
  const step = Math.max(1, Math.min(5, Number(settings.block_cursor_transparency) || 1));
  const alpha = 1 - (step - 1) * 0.125;
  const hex = (settings.block_cursor_color || "#14B8A6").replace("#", "");
  let bcBg = `rgba(20, 184, 166, ${alpha})`;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    bcBg = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }
  root.style.setProperty("--block-cursor-bg", bcBg);
  return palette;
}
