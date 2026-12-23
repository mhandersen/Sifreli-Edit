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
    toast_warn_bg: "#FFFBEB",
    toast_warn_fg: "#92400E",
    toast_warn_border: "#F59E0B",
    toast_ok_bg: "#ECFDF5",
    toast_ok_fg: "#065F46",
    toast_ok_border: "#10B981",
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
    toast_warn_bg: "#523B1B",
    toast_warn_fg: "#FEF08A",
    toast_warn_border: "#EAB308",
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
    toast_warn_bg: "#3B2A14",
    toast_warn_fg: "#FDE68A",
    toast_warn_border: "#D97706",
    toast_ok_bg: "#113328",
    toast_ok_fg: "#A7F3D0",
    toast_ok_border: "#10B981",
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
