import type { EditorState } from "@codemirror/state";

export interface MasterVerifier {
  kdf: string;
  salt: string;
  hash: string;
  iterations: number;
  lanes: number;
  memory_cost: number;
}

export interface AppSettings {
  language: string;
  default_author: string;
  theme:
    | "dark"
    | "medium"
    | "bright"
    | "soft_bright"
    | "midnight"
    | "sepia"
    | "nord"
    | "forest"
    | "deep_teal"
    | "warm_plum"
    | "high_contrast_dark"
    | "high_contrast_light"
    | string;
  color_overrides: Record<string, Record<string, string>>;
  show_toolbar: boolean;
  toolbar_icon_color: string;
  scrollbar_width: number;
  block_cursor: boolean;
  block_cursor_color: string;
  block_cursor_transparency: number;
  master_password_enabled: boolean;
  master_password_verifier: MasterVerifier | null;
  auto_encrypt_with_master: boolean;
  kdf_preset: "standard" | "high" | "paranoid" | string;
  auto_lock_minutes: number;
  lock_screen_matrix_rain: boolean;
  clear_clipboard_on_lock: boolean;
  lock_on_windows_lock: boolean;
  quick_password_length: number;
  enforce_encryption: boolean;
  working_folder: string;
  backup_on_save: boolean;
  backup_folder: string;
  backup_filename_suffix: string;
  archive_folder: string;
  archive_move_file: boolean;
  archive_confirm_move: boolean;
  reload_files_on_startup: boolean;
  last_open_files: string[];
  last_active_file: string | null;
  read_only_files: string[];
  pinned_files: string[];
  recent_files_limit: number;
  recent_files: string[];
  print_show_header: boolean;
  print_show_footer: boolean;
  print_hide_line_numbers: boolean;
  print_ignore_text_color: boolean;
  print_start_page: number;
  print_margin_left_cm: number;
  print_margin_right_cm: number;
  print_margin_top_cm: number;
  print_margin_bottom_cm: number;
  show_line_numbers: boolean;
  show_ruler: boolean;
  show_cursor_indicator: boolean;
  show_whitespace: boolean;
  tab_use_spaces: boolean;
  tab_spaces_count: number;
  editor_font_preset: number;
  editor_font_zoom: number;
  zoom_with_ctrl_wheel: boolean;
  individual_zoom_per_tab: boolean;
  window_width: number;
  window_height: number;
  [extra: string]: unknown;
}

export interface FileMetadata {
  author: string;
  description: string;
  tags: string[];
  word_wrap?: boolean;
  read_only?: boolean;
  archived?: boolean;
  archived_at?: number | null;
  original_path?: string | null;
}

export type ArchiveFileResponse =
  | { status: "archived"; archive_path: string; archived_at: number }
  | { status: "exists"; archive_path: string; existing_mtime: number };

export interface ArchivedFileEntry {
  path: string;
  file_name: string;
  author: string;
  archived_at: number;
  mtime: number;
  size: number;
  original_path: string | null;
  tags: string[];
  is_encrypted: boolean;
  locked: boolean;
}

export type UnarchiveFileResponse =
  | { status: "unarchived"; restored_path: string }
  | { status: "confirm_restore"; target_path: string }
  | { status: "exists"; target_path: string; existing_mtime: number }
  | { status: "need_password"; path: string; master_failed: boolean }
  | { status: "wrong_password"; path: string }
  | { status: "need_target_path"; path: string };

export function emptyFileMetadata(defaultAuthor = ""): FileMetadata {
  return { author: defaultAuthor.trim(), description: "", tags: [] };
}

export type TextEncoding =
  | "utf8"
  | "utf8-bom"
  | "utf16le"
  | "utf16be"
  | "windows-1252";

export interface FileStamp {
  mtime_secs: number;
  mtime_nanos: number;
  size: number;
}

export type OpenFileResponse =
  | {
      status: "ok";
      path: string;
      content: string;
      is_encrypted: boolean;
      used_master: boolean;
      mtime: number;
      mtime_nanos?: number;
      file_size?: number;
      disk_readonly?: boolean;
      metadata: FileMetadata;
      encoding?: TextEncoding;
    }
  | { status: "need_password"; path: string; master_failed: boolean }
  | { status: "wrong_password"; path: string }
  | { status: "corrupted"; path: string; message: string }
  | { status: "error"; path: string; message: string };

export interface SaveFileResponse {
  mtime: number;
  mtime_nanos?: number;
  file_size?: number;
  backup_error: string | null;
  encoding?: TextEncoding;
}

export interface TabDoc {
  id: string;
  untitledNumber: number;
  filePath: string | null;
  isEncrypted: boolean;
  usedMasterPassword?: boolean;
  isModified: boolean;
  editVersion?: number;
  mtime: number;
  mtimeNanos?: number;
  fileSize?: number;
  fontZoom: number;
  wordWrap: boolean;
  readOnly: boolean;
  pinned: boolean;
  lineEnding: "CRLF" | "LF";
  encoding?: TextEncoding;
  scrollTop?: number;
  scrollLeft?: number;
  metadata: FileMetadata;
  editorState: EditorState;
  customTitle?: string;
}

export const EDITOR_FONT_PRESETS: Array<[string, number]> = [
  ["Consolas", 11],
  ["Lucida Console", 11],
  ["Calibri", 9],
  ["Verdana", 8],
  ["Times New Roman", 11],
  ["Georgia", 9],
];

export const MONOSPACE_FONTS = new Set([
  "Consolas",
  "Lucida Console",
  "Courier New",
]);
