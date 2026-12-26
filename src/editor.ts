import { invoke } from "@tauri-apps/api/core";
import {
  copyLineDown as cmCopyLineDown,
  defaultKeymap,
  deleteLine as cmDeleteLine,
  history,
  historyKeymap,
  moveLineDown as cmMoveLineDown,
  moveLineUp as cmMoveLineUp,
  redo as cmRedo,
  selectAll as cmSelectAll,
  undo as cmUndo,
} from "@codemirror/commands";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Facet,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightWhitespace,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";

export interface EditorCallbacks {
  onDocChanged: () => void;
  onCursorChanged: (line: number, col: number, chars: number) => void;
  onOverwriteChanged?: (overwrite: boolean) => void;
}

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  wrap: boolean;
  backward?: boolean;
}

export interface CharacterStats {
  isSelection: boolean;
  chars: number;
  utf8Bytes: number;
  words: number;
  lines: number;
}

export interface MarkerEntry {
  line: number;
  text: string;
}

// ---------------------------------------------------------------------------
// Markers (Bookmarked Lines) Extension
// ---------------------------------------------------------------------------

class MarkerDot extends GutterMarker {
  toDOM(): HTMLElement {
    const dot = document.createElement("span");
    dot.className = "cm-marker-dot";
    dot.title = "Marker (Ctrl+F2)";
    return dot;
  }
}

const markerDotInstance = new MarkerDot();

const toggleMarkerEffect = StateEffect.define<{ pos: number }>();
const clearMarkersEffect = StateEffect.define<void>();
const invertMarkersEffect = StateEffect.define<void>();

const markerField = StateField.define<RangeSet<GutterMarker>>({
  create() {
    return RangeSet.empty;
  },
  update(set, tr) {
    let next = set;
    if (tr.docChanged) {
      // Map existing markers and normalize to logical line starts
      const mapped = next.map(tr.changes);
      const lineStarts = new Set<number>();
      const iter = mapped.iter();
      while (iter.value) {
        const pos = Math.min(iter.from, tr.state.doc.length);
        lineStarts.add(tr.state.doc.lineAt(pos).from);
        iter.next();
      }
      const sorted = Array.from(lineStarts).sort((a, b) => a - b);
      const builder = new RangeSetBuilder<GutterMarker>();
      for (const from of sorted) {
        builder.add(from, from, markerDotInstance);
      }
      next = builder.finish();
    }

    for (const effect of tr.effects) {
      if (effect.is(clearMarkersEffect)) {
        next = RangeSet.empty;
      } else if (effect.is(toggleMarkerEffect)) {
        const lineFrom = tr.state.doc.lineAt(
          Math.min(effect.value.pos, tr.state.doc.length)
        ).from;
        let exists = false;
        next.between(lineFrom, lineFrom, () => {
          exists = true;
        });
        if (exists) {
          next = next.update({
            filter: (from) => from !== lineFrom,
          });
        } else {
          next = next.update({
            add: [markerDotInstance.range(lineFrom)],
            sort: true,
          });
        }
      } else if (effect.is(invertMarkersEffect)) {
        const markedStarts = new Set<number>();
        const iter = next.iter();
        while (iter.value) {
          markedStarts.add(iter.from);
          iter.next();
        }
        const builder = new RangeSetBuilder<GutterMarker>();
        for (let ln = 1; ln <= tr.state.doc.lines; ln++) {
          const from = tr.state.doc.line(ln).from;
          if (!markedStarts.has(from)) {
            builder.add(from, from, markerDotInstance);
          }
        }
        next = builder.finish();
      }
    }
    return next;
  },
});

const markerGutterExtension = gutter({
  class: "cm-marker-gutter",
  markers: (view) => view.state.field(markerField),
  initialSpacer: () => markerDotInstance,
  domEventHandlers: {
    mousedown(view, line) {
      view.dispatch({ effects: toggleMarkerEffect.of({ pos: line.from }) });
      return true;
    },
  },
});

// ---------------------------------------------------------------------------
// Cursor Indicator Gutter (small right-pointing triangle next to active line)
// ---------------------------------------------------------------------------

class CursorIndicatorMarker extends GutterMarker {
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-cursor-indicator-arrow";
    el.innerHTML = `<svg viewBox="0 0 10 10" width="9" height="9"><polygon points="2,1 9,5 2,9" fill="currentColor"/></svg>`;
    return el;
  }
}

const cursorIndicatorMarkerInstance = new CursorIndicatorMarker();

const cursorIndicatorGutterExtension = gutter({
  class: "cm-cursor-indicator-gutter",
  lineMarker(view, line) {
    const head = view.state.selection.main.head;
    const activeFrom = view.state.doc.lineAt(head).from;
    return line.from === activeFrom ? cursorIndicatorMarkerInstance : null;
  },
  lineMarkerChange(update) {
    return update.selectionSet || update.docChanged;
  },
  initialSpacer: () => cursorIndicatorMarkerInstance,
});

// ---------------------------------------------------------------------------
// Search helpers
// ---------------------------------------------------------------------------

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

const graphemeSegmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;

function countGraphemes(text: string): number {
  if (!text) return 0;
  if (graphemeSegmenter) {
    let n = 0;
    for (const _ of graphemeSegmenter.segment(text)) n++;
    return n;
  }
  let n = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    n++;
  }
  return n;
}

/** Returns UTF-16 code-unit length of the next `count` grapheme clusters starting at `offset` in `lineText`. */
function graphemeSpanLength(lineText: string, offset: number, count: number): number {
  if (count <= 0 || offset >= lineText.length) return 0;
  const tail = lineText.slice(offset);
  if (graphemeSegmenter) {
    let seen = 0;
    let totalLen = 0;
    for (const seg of graphemeSegmenter.segment(tail)) {
      totalLen += seg.segment.length;
      seen++;
      if (seen >= count) break;
    }
    return totalLen;
  }
  let seen = 0;
  let pos = 0;
  while (pos < tail.length && seen < count) {
    const cp = tail.codePointAt(pos)!;
    pos += cp > 0xffff ? 2 : 1;
    seen++;
  }
  return pos;
}

const MAX_PREVIEW_CHARS = 240;

function buildPreviewSnippet(lineText: string, matchFrom: number, matchTo: number): string {
  const trimmed = lineText.trim();
  if (trimmed.length <= MAX_PREVIEW_CHARS) return trimmed;
  let winStart = Math.max(0, matchFrom - 80);
  // Avoid splitting a surrogate pair at winStart
  if (winStart > 0 && winStart < lineText.length) {
    const code = lineText.charCodeAt(winStart);
    if (code >= 0xdc00 && code <= 0xdfff) winStart--;
  }
  let winEnd = Math.min(lineText.length, Math.max(winStart + MAX_PREVIEW_CHARS, matchTo));
  if (winEnd > winStart && winEnd < lineText.length) {
    const code = lineText.charCodeAt(winEnd - 1);
    if (code >= 0xd800 && code <= 0xdbff) winEnd++;
  }
  const snippet = lineText.slice(winStart, winEnd).trim();
  return `${winStart > 0 ? "…" : ""}${snippet}${winEnd < lineText.length ? "…" : ""}`;
}

function findAllMatchRanges(
  text: string,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean
): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  if (!query) return ranges;

  if (caseSensitive) {
    const qlen = query.length;
    let pos = 0;
    while (pos <= text.length - qlen) {
      const idx = text.indexOf(query, pos);
      if (idx === -1) break;
      const end = idx + qlen;
      if (wholeWord) {
        const beforeOk = idx === 0 || !isWordChar(text[idx - 1]);
        const afterOk = end >= text.length || !isWordChar(text[end]);
        if (!beforeOk || !afterOk) {
          pos = idx + 1;
          continue;
        }
      }
      ranges.push({ from: idx, to: end });
      pos = end;
    }
    return ranges;
  }

  const haystack = text.toLowerCase();
  const needle = query.toLowerCase();
  const qlen = needle.length;

  // Fast path: in UTF-16, no Unicode character shrinks under .toLowerCase()
  // (only expanding chars like Turkish İ U+0130 -> i\u0307 increase length),
  // so equal length guarantees exact 1:1 index alignment with `text`.
  if (haystack.length === text.length) {
    let pos = 0;
    while (pos <= haystack.length - qlen) {
      const idx = haystack.indexOf(needle, pos);
      if (idx === -1) break;
      const end = idx + qlen;
      if (wholeWord) {
        const beforeOk = idx === 0 || !isWordChar(text[idx - 1]);
        const afterOk = end >= text.length || !isWordChar(text[end]);
        if (!beforeOk || !afterOk) {
          pos = idx + 1;
          continue;
        }
      }
      ranges.push({ from: idx, to: end });
      pos = end;
    }
    return ranges;
  }

  // Exact path for documents containing length-expanding case folds (e.g. İ):
  // map every lowered UTF-16 index back to its original [start, end) span in `text`.
  const origStart = new Int32Array(haystack.length);
  const origEnd = new Int32Array(haystack.length);
  let lowerIdx = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const lowerChunk = text.slice(i, i + step).toLowerCase();
    for (let k = 0; k < lowerChunk.length && lowerIdx < haystack.length; k++) {
      origStart[lowerIdx] = i;
      origEnd[lowerIdx] = i + step;
      lowerIdx++;
    }
    i += step;
  }

  let pos = 0;
  while (pos <= haystack.length - qlen) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    const end = idx + qlen;
    const origFrom = origStart[idx];
    const origTo = origEnd[end - 1];
    if (wholeWord) {
      const beforeOk = origFrom === 0 || !isWordChar(text[origFrom - 1]);
      const afterOk = origTo >= text.length || !isWordChar(text[origTo]);
      if (!beforeOk || !afterOk) {
        pos = idx + 1;
        continue;
      }
    }
    ranges.push({ from: origFrom, to: origTo });
    pos = end;
  }
  return ranges;
}

function invertCase(s: string): string {
  let out = "";
  for (const ch of s) {
    const up = ch.toUpperCase();
    const lo = ch.toLowerCase();
    out += ch === up ? lo : up;
  }
  return out;
}

function capitalizeText(s: string): string {
  return s.replace(/(^|[\s\p{P}])([\p{L}])/gu, (_m, sep: string, ch: string) => {
    return sep + ch.toUpperCase();
  });
}

// ---------------------------------------------------------------------------
// SifreliEditor
// ---------------------------------------------------------------------------

// Shared CodeMirror 6 Compartment tokens so EditorStates can move freely
// between primary and secondary split-view panes while remaining reconfigurable.
const lineNumbersComp = new Compartment();
const cursorIndicatorComp = new Compartment();
const fontComp = new Compartment();
const readOnlyComp = new Compartment();
const wordWrapComp = new Compartment();
const whitespaceComp = new Compartment();
const tabSizeComp = new Compartment();
const overwriteComp = new Compartment();

const overwriteModeFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

export class SifreliEditor {
  private static readonly viewRegistry = new WeakMap<EditorView, SifreliEditor>();
  public readonly view: EditorView;
  private readonly callbacks: EditorCallbacks;
  private showLineNumbers: boolean;
  private showCursorIndicator: boolean;
  private showWhitespace: boolean;
  private tabUseSpaces: boolean;
  private tabSpacesCount: number;
  private fontFamily: string;
  private fontSizePt: number;
  private overwriteMode = false;

  constructor(
    container: HTMLElement,
    initialText: string,
    opts: {
      showLineNumbers: boolean;
      showCursorIndicator: boolean;
      showWhitespace: boolean;
      tabUseSpaces: boolean;
      tabSpacesCount: number;
      fontFamily: string;
      fontSizePt: number;
    },
    callbacks: EditorCallbacks
  ) {
    this.showLineNumbers = opts.showLineNumbers;
    this.showCursorIndicator = opts.showCursorIndicator;
    this.showWhitespace = opts.showWhitespace;
    this.tabUseSpaces = opts.tabUseSpaces;
    this.tabSpacesCount = Math.max(1, Math.min(16, Math.floor(opts.tabSpacesCount) || 6));
    this.fontFamily = opts.fontFamily;
    this.fontSizePt = opts.fontSizePt;
    this.callbacks = callbacks;

    this.view = new EditorView({
      state: this.createState(initialText),
      parent: container,
    });
    SifreliEditor.viewRegistry.set(this.view, this);
  }

  private fontExtension(): Extension {
    return EditorView.theme({
      "&": {
        fontFamily: `"${this.fontFamily}", monospace`,
        fontSize: `${this.fontSizePt}pt`,
      },
      ".cm-scroller": {
        fontFamily: `"${this.fontFamily}", monospace`,
      },
    });
  }

  public createState(
    text: string,
    readOnly = false,
    wordWrap = false
  ): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        history(),
        drawSelection(),
        EditorState.allowMultipleSelections.of(true),
        EditorView.contentAttributes.of({
          spellcheck: "false",
          autocorrect: "off",
          autocapitalize: "off",
        }),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        markerField,
        markerGutterExtension,
        cursorIndicatorComp.of(
          this.showCursorIndicator ? cursorIndicatorGutterExtension : []
        ),
        lineNumbersComp.of(this.showLineNumbers ? lineNumbers() : []),
        fontComp.of(this.fontExtension()),
        readOnlyComp.of(EditorState.readOnly.of(readOnly)),
        wordWrapComp.of(wordWrap ? EditorView.lineWrapping : []),
        whitespaceComp.of(
          this.showWhitespace ? highlightWhitespace() : []
        ),
        tabSizeComp.of(EditorState.tabSize.of(this.tabSpacesCount)),
        overwriteComp.of(overwriteModeFacet.of(this.overwriteMode)),
        EditorState.transactionFilter.of((tr) => {
          if (
            !tr.startState.facet(overwriteModeFacet) ||
            !tr.docChanged ||
            !tr.isUserEvent("input.type") ||
            tr.isUserEvent("input.type.compose") ||
            tr.startState.readOnly
          ) {
            return tr;
          }
          const specs: ChangeSpec[] = [];
          let modified = false;
          tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
            if (fromA === toA && inserted.lines === 1 && inserted.length > 0) {
              const line = tr.startState.doc.lineAt(fromA);
              const offsetInLine = fromA - line.from;
              const insertedGraphemes = countGraphemes(inserted.toString());
              const overwriteLen = graphemeSpanLength(
                line.text,
                offsetInLine,
                insertedGraphemes
              );
              if (overwriteLen > 0) {
                specs.push({
                  from: fromA,
                  to: fromA + overwriteLen,
                  insert: inserted,
                });
                modified = true;
                return;
              }
            }
            specs.push({ from: fromA, to: toA, insert: inserted });
          });
          if (!modified) return tr;
          const changes = tr.startState.changes(specs);
          const cursorAfter = new Map<number, number>();
          changes.iterChanges((fromA, _toA, _fromB, toB) => {
            cursorAfter.set(fromA, toB);
          });
          const ranges = tr.startState.selection.ranges.map((r) =>
            EditorSelection.cursor(
              cursorAfter.get(r.head) ?? changes.mapPos(r.head, 1)
            )
          );
          return {
            changes,
            selection: EditorSelection.create(
              ranges,
              tr.startState.selection.mainIndex
            ),
            userEvent: "input.type",
            scrollIntoView: tr.scrollIntoView,
          };
        }),
        keymap.of([
          {
            key: "Insert",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              ed.toggleOverwriteMode();
              return true;
            },
          },
          {
            key: "Mod-c",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              void ed.copy();
              return true;
            },
          },
          {
            key: "Mod-x",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              void ed.cut();
              return true;
            },
          },
          { key: "Mod-d", run: cmCopyLineDown },
          { key: "Alt-d", run: cmDeleteLine },
          { key: "Mod-Shift-ArrowUp", run: cmMoveLineUp },
          { key: "Mod-Shift-ArrowDown", run: cmMoveLineDown },
          {
            key: "Mod-u",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              ed.convertSelection("upper");
              return true;
            },
          },
          {
            key: "Alt-u",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              ed.convertSelection("capitalize");
              return true;
            },
          },
          {
            key: "Mod-l",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              ed.convertSelection("lower");
              return true;
            },
          },
          {
            key: "Mod-k",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              if (!ed) return false;
              ed.convertSelection("invert");
              return true;
            },
          },
          {
            key: "Tab",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              return ed ? ed.handleTabKey(view) : false;
            },
          },
          {
            key: "Shift-Tab",
            run: (view) => {
              const ed = SifreliEditor.viewRegistry.get(view);
              return ed ? ed.handleShiftTabKey(view) : false;
            },
          },
          ...defaultKeymap,
          ...historyKeymap.filter((b) => b.key !== "Mod-u" && b.key !== "Alt-u"),
        ]),
        EditorView.updateListener.of((update) => {
          const ed = SifreliEditor.viewRegistry.get(update.view);
          if (!ed) return;
          if (update.docChanged) {
            ed.callbacks.onDocChanged();
          }
          if (update.docChanged || update.selectionSet) {
            ed.emitCursor(update.state);
          }
        }),
      ],
    });
  }

  public setState(
    state: EditorState,
    readOnly = false,
    wordWrap = false
  ): void {
    this.view.setState(state);
    this.view.dispatch({
      effects: [
        cursorIndicatorComp.reconfigure(
          this.showCursorIndicator ? cursorIndicatorGutterExtension : []
        ),
        lineNumbersComp.reconfigure(
          this.showLineNumbers ? lineNumbers() : []
        ),
        fontComp.reconfigure(this.fontExtension()),
        readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
        wordWrapComp.reconfigure(
          wordWrap ? EditorView.lineWrapping : []
        ),
        whitespaceComp.reconfigure(
          this.showWhitespace ? highlightWhitespace() : []
        ),
        tabSizeComp.reconfigure(EditorState.tabSize.of(this.tabSpacesCount)),
        overwriteComp.reconfigure(overwriteModeFacet.of(this.overwriteMode)),
      ],
    });
    this.emitCursor(this.view.state);
  }

  public setTabSettings(useSpaces: boolean, spacesCount: number): void {
    this.tabUseSpaces = useSpaces;
    this.tabSpacesCount = Math.max(1, Math.min(16, Math.floor(spacesCount) || 6));
    this.view.dispatch({
      effects: tabSizeComp.reconfigure(
        EditorState.tabSize.of(this.tabSpacesCount)
      ),
    });
  }

  private handleTabKey(view: EditorView): boolean {
    if (view.state.readOnly) return true;
    const state = view.state;
    const doc = state.doc;
    const unit = this.tabUseSpaces ? " ".repeat(this.tabSpacesCount) : "\t";

    const isMultiLine = state.selection.ranges.some((r) => {
      if (r.empty) return false;
      const endPos =
        r.to > r.from && r.to === doc.lineAt(r.to).from ? r.to - 1 : r.to;
      return doc.lineAt(r.from).number < doc.lineAt(endPos).number;
    });

    if (!isMultiLine) {
      view.dispatch(
        state.changeByRange((range) => ({
          changes: { from: range.from, to: range.to, insert: unit },
          range: EditorSelection.cursor(range.from + unit.length),
        })),
        { scrollIntoView: true }
      );
      return true;
    }

    const lineNums = new Set<number>();
    for (const r of state.selection.ranges) {
      const startLn = doc.lineAt(r.from).number;
      const endPos =
        r.to > r.from && r.to === doc.lineAt(r.to).from ? r.to - 1 : r.to;
      const endLn = doc.lineAt(endPos).number;
      for (let ln = startLn; ln <= endLn; ln++) {
        lineNums.add(ln);
      }
    }
    const changes: ChangeSpec[] = Array.from(lineNums)
      .sort((a, b) => a - b)
      .map((ln) => ({ from: doc.line(ln).from, insert: unit }));
    if (changes.length > 0) {
      view.dispatch({ changes, scrollIntoView: true });
    }
    return true;
  }

  private handleShiftTabKey(view: EditorView): boolean {
    if (view.state.readOnly) return true;
    const state = view.state;
    const doc = state.doc;
    const lineNums = new Set<number>();
    for (const r of state.selection.ranges) {
      const startLn = doc.lineAt(r.from).number;
      const endPos =
        r.to > r.from && r.to === doc.lineAt(r.to).from ? r.to - 1 : r.to;
      const endLn = doc.lineAt(endPos).number;
      for (let ln = startLn; ln <= endLn; ln++) {
        lineNums.add(ln);
      }
    }
    const changes: ChangeSpec[] = [];
    for (const ln of Array.from(lineNums).sort((a, b) => a - b)) {
      const line = doc.line(ln);
      if (line.text.startsWith("\t")) {
        changes.push({ from: line.from, to: line.from + 1, insert: "" });
      } else {
        let remove = 0;
        while (
          remove < this.tabSpacesCount &&
          remove < line.text.length &&
          line.text[remove] === " "
        ) {
          remove++;
        }
        if (remove > 0) {
          changes.push({ from: line.from, to: line.from + remove, insert: "" });
        }
      }
    }
    if (changes.length > 0) {
      view.dispatch({ changes, scrollIntoView: true });
    }
    return true;
  }

  public setShowWhitespace(show: boolean): void {
    this.showWhitespace = show;
    this.view.dispatch({
      effects: whitespaceComp.reconfigure(
        show ? highlightWhitespace() : []
      ),
    });
  }

  public setWordWrap(enabled: boolean): void {
    this.view.dispatch({
      effects: wordWrapComp.reconfigure(
        enabled ? EditorView.lineWrapping : []
      ),
    });
  }

  public setReadOnly(readOnly: boolean): void {
    this.view.dispatch({
      effects: readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }

  public isReadOnly(): boolean {
    return this.view.state.readOnly;
  }

  public getState(): EditorState {
    return this.view.state;
  }

  public getText(): string {
    return this.view.state.doc.toString();
  }

  public focus(): void {
    this.view.focus();
  }

  public setLineNumbers(show: boolean): void {
    this.showLineNumbers = show;
    this.view.dispatch({
      effects: lineNumbersComp.reconfigure(show ? lineNumbers() : []),
    });
  }

  public setCursorIndicator(show: boolean): void {
    this.showCursorIndicator = show;
    this.view.dispatch({
      effects: cursorIndicatorComp.reconfigure(
        show ? cursorIndicatorGutterExtension : []
      ),
    });
  }

  public setFont(family: string, sizePt: number): void {
    this.fontFamily = family;
    this.fontSizePt = sizePt;
    this.view.dispatch({
      effects: fontComp.reconfigure(this.fontExtension()),
    });
    this.updateBlockCursorWidth();
  }

  public setBlockCursor(enabled: boolean): void {
    this.view.dom.parentElement?.classList.toggle("block-cursor", enabled);
    if (enabled) {
      this.updateBlockCursorWidth();
    }
  }

  public isOverwriteMode(): boolean {
    return this.overwriteMode;
  }

  public setOverwriteMode(enabled: boolean): void {
    if (this.overwriteMode === enabled) return;
    this.overwriteMode = enabled;
    this.view.dispatch({
      effects: overwriteComp.reconfigure(overwriteModeFacet.of(enabled)),
    });
    this.view.dom.parentElement?.classList.toggle("overwrite-mode", enabled);
    if (enabled) {
      this.updateBlockCursorWidth();
    }
    this.callbacks.onOverwriteChanged?.(enabled);
  }

  public toggleOverwriteMode(): void {
    this.setOverwriteMode(!this.overwriteMode);
  }

  public updateBlockCursorWidth(): void {
    const cw = this.view.defaultCharacterWidth;
    if (cw > 2) {
      this.view.dom.parentElement?.style.setProperty(
        "--block-cursor-w",
        `${cw}px`
      );
    }
  }

  public getGutterWidth(): number {
    const g = this.view.dom.querySelector(".cm-gutters") as HTMLElement | null;
    return g ? g.getBoundingClientRect().width : 0;
  }

  public getScrollLeft(): number {
    return this.view.scrollDOM.scrollLeft;
  }

  public getCharWidth(): number {
    return this.view.defaultCharacterWidth || 8;
  }

  public getCursorCoordsX(): number | null {
    const pos = this.view.state.selection.main.head;
    const coords = this.view.coordsAtPos(pos);
    if (!coords) return null;
    const hostRect = this.view.dom.parentElement?.getBoundingClientRect();
    if (!hostRect) return null;
    return coords.left - hostRect.left;
  }

  public getCurrentCol(): number {
    const state = this.view.state;
    const pos = state.selection.main.head;
    const lineObj = state.doc.lineAt(pos);
    return pos - lineObj.from + 1;
  }

  /** Visual 1-based column expanding tab stops and counting grapheme clusters as 1 column. */
  public getVisualCol(): number {
    const state = this.view.state;
    const pos = state.selection.main.head;
    const lineObj = state.doc.lineAt(pos);
    const before = state.sliceDoc(lineObj.from, pos);
    const tabW = Math.max(1, this.tabSpacesCount || 6);
    let col0 = 0;
    if (graphemeSegmenter) {
      for (const seg of graphemeSegmenter.segment(before)) {
        if (seg.segment === "\t") {
          col0 = Math.floor(col0 / tabW) * tabW + tabW;
        } else {
          col0 += 1;
        }
      }
    } else {
      for (let i = 0; i < before.length; ) {
        const cp = before.codePointAt(i)!;
        if (cp === 9) {
          col0 = Math.floor(col0 / tabW) * tabW + tabW;
        } else {
          col0 += 1;
        }
        i += cp > 0xffff ? 2 : 1;
      }
    }
    return col0 + 1;
  }

  // -------------------------------------------------------------------------
  // Edit Operations
  // -------------------------------------------------------------------------

  public undo(): void {
    cmUndo(this.view);
    this.view.focus();
  }

  public redo(): void {
    cmRedo(this.view);
    this.view.focus();
  }

  public duplicateCurrentLine(): void {
    if (this.view.state.readOnly) return;
    cmCopyLineDown(this.view);
    this.view.focus();
  }

  public deleteCurrentLine(): void {
    if (this.view.state.readOnly) return;
    cmDeleteLine(this.view);
    this.view.focus();
  }

  public moveLineUp(): void {
    if (this.view.state.readOnly) return;
    cmMoveLineUp(this.view);
    this.view.focus();
  }

  public moveLineDown(): void {
    if (this.view.state.readOnly) return;
    cmMoveLineDown(this.view);
    this.view.focus();
  }

  private transformLines(fn: (lines: string[]) => string[]): boolean {
    if (this.view.state.readOnly) return false;
    const state = this.view.state;
    const doc = state.doc;
    const main = state.selection.main;
    const selStartLine = doc.lineAt(main.from).number;
    const selEndPos =
      main.to > main.from && main.to === doc.lineAt(main.to).from
        ? main.to - 1
        : main.to;
    const selEndLine = doc.lineAt(selEndPos).number;
    const useSelection = !main.empty && selEndLine > selStartLine;

    const firstNum = useSelection ? selStartLine : 1;
    const lastNum = useSelection ? selEndLine : doc.lines;
    const firstLine = doc.line(firstNum);
    const lastLine = doc.line(lastNum);

    const originalLines: string[] = [];
    for (let ln = firstNum; ln <= lastNum; ln++) {
      originalLines.push(doc.line(ln).text);
    }
    const nextLines = fn(originalLines);
    const prevText = doc.sliceString(firstLine.from, lastLine.to);
    const nextText = nextLines.join("\n");
    if (nextText === prevText) {
      this.view.focus();
      return false;
    }

    this.view.dispatch({
      changes: { from: firstLine.from, to: lastLine.to, insert: nextText },
      selection: useSelection
        ? EditorSelection.range(firstLine.from, firstLine.from + nextText.length)
        : EditorSelection.cursor(Math.min(main.head, firstLine.from + nextText.length)),
    });
    this.view.focus();
    return true;
  }

  public sortLines(descending = false): boolean {
    const dir = descending ? -1 : 1;
    return this.transformLines((lines) =>
      [...lines].sort(
        (a, b) =>
          a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) *
          dir
      )
    );
  }

  public removeDuplicateLines(): boolean {
    return this.transformLines((lines) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const line of lines) {
        if (!seen.has(line)) {
          seen.add(line);
          out.push(line);
        }
      }
      return out;
    });
  }

  public removeEmptyLines(): boolean {
    return this.transformLines((lines) =>
      lines.filter((line) => line.trim().length > 0)
    );
  }

  public trimTrailingWhitespace(): boolean {
    return this.transformLines((lines) =>
      lines.map((line) => line.replace(/[ \t]+$/g, ""))
    );
  }

  public selectAll(): void {
    cmSelectAll(this.view);
    this.view.focus();
  }

  private async writeClipboardText(text: string): Promise<boolean> {
    try {
      await invoke("cmd_copy_sensitive_text", { text });
      return true;
    } catch {
      // Fallback if Win32 clipboard command is unavailable
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        return document.execCommand("copy");
      } catch {
        return false;
      }
    }
  }

  private collectSelectionOrLines(): {
    text: string;
    hasSelection: boolean;
    lineNums: number[];
  } {
    const state = this.view.state;
    const nonEmpty = state.selection.ranges.filter((r) => !r.empty);
    if (nonEmpty.length > 0) {
      return {
        text: nonEmpty.map((r) => state.sliceDoc(r.from, r.to)).join("\n"),
        hasSelection: true,
        lineNums: [],
      };
    }
    const seen = new Set<number>();
    const lineNums: number[] = [];
    for (const r of state.selection.ranges) {
      const ln = state.doc.lineAt(r.head).number;
      if (!seen.has(ln)) {
        seen.add(ln);
        lineNums.push(ln);
      }
    }
    lineNums.sort((a, b) => a - b);
    const text =
      lineNums.map((ln) => state.doc.line(ln).text).join("\n") + "\n";
    return { text, hasSelection: false, lineNums };
  }

  public async copy(): Promise<void> {
    const { text } = this.collectSelectionOrLines();
    await this.writeClipboardText(text);
    this.view.focus();
  }

  public async cut(): Promise<void> {
    if (this.view.state.readOnly) return;
    const startDoc = this.view.state.doc;
    const { text, hasSelection, lineNums } = this.collectSelectionOrLines();
    const copied = await this.writeClipboardText(text);
    if (!copied || this.view.state.doc !== startDoc || this.view.state.readOnly) {
      this.view.focus();
      return;
    }
    if (hasSelection) {
      this.view.dispatch(this.view.state.replaceSelection(""));
    } else if (lineNums.length === 1) {
      cmDeleteLine(this.view);
    } else if (lineNums.length > 1) {
      const doc = this.view.state.doc;
      const lineSet = new Set(lineNums);
      const changes: ChangeSpec[] = lineNums.map((ln) => {
        const line = doc.line(ln);
        if (line.to < doc.length) {
          return { from: line.from, to: line.to + 1, insert: "" };
        }
        if (line.from > 0 && !lineSet.has(ln - 1)) {
          return { from: line.from - 1, to: line.to, insert: "" };
        }
        return { from: line.from, to: line.to, insert: "" };
      });
      this.view.dispatch({ changes });
    }
    this.view.focus();
  }

  public async paste(): Promise<void> {
    if (this.view.state.readOnly) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text !== undefined) {
        this.insertTextAtCursors(text);
      }
    } catch {
      document.execCommand("paste");
    }
    this.view.focus();
  }

  public convertSelection(
    mode: "upper" | "lower" | "invert" | "capitalize"
  ): void {
    if (this.view.state.readOnly) return;
    const state = this.view.state;
    const transform = (s: string): string => {
      switch (mode) {
        case "upper":
          return s.toUpperCase();
        case "lower":
          return s.toLowerCase();
        case "invert":
          return invertCase(s);
        case "capitalize":
          return capitalizeText(s.toLowerCase());
      }
    };

    let changed = false;
    const tr = state.changeByRange((range) => {
      if (range.empty) return { range };
      const selected = state.sliceDoc(range.from, range.to);
      const converted = transform(selected);
      if (converted !== selected) changed = true;
      return {
        changes: { from: range.from, to: range.to, insert: converted },
        range: EditorSelection.range(range.from, range.from + converted.length),
      };
    });
    if (changed) {
      this.view.dispatch(tr);
    }
    this.view.focus();
  }

  public insertTextAtCursors(text: string): void {
    if (this.view.state.readOnly) return;
    const state = this.view.state;
    const tr = state.changeByRange((range) => ({
      changes: { from: range.from, to: range.to, insert: text },
      range: EditorSelection.cursor(range.from + text.length),
    }));
    this.view.dispatch(tr);
    this.view.focus();
  }

  public getCharacterStats(): CharacterStats {
    const state = this.view.state;
    const main = state.selection.main;
    const isSelection = !main.empty;
    const from = isSelection ? main.from : 0;
    const to = isSelection ? main.to : state.doc.length;

    let chars = 0;
    let utf8Bytes = 0;
    let words = 0;
    let lines = 1;
    let inWord = false;
    let pendingHighSurrogate = false;

    const iter = state.doc.iterRange(from, to);
    while (!iter.next().done) {
      if (iter.lineBreak) {
        if (pendingHighSurrogate) {
          chars++;
          utf8Bytes += 3;
          pendingHighSurrogate = false;
        }
        chars++;
        utf8Bytes++;
        lines++;
        inWord = false;
        continue;
      }
      const chunk = iter.value;
      for (let i = 0; i < chunk.length; i++) {
        const code = chunk.charCodeAt(i);
        if (pendingHighSurrogate) {
          pendingHighSurrogate = false;
          if (code >= 0xdc00 && code <= 0xdfff) {
            chars++;
            utf8Bytes += 4;
            if (!inWord) {
              words++;
              inWord = true;
            }
            continue;
          }
          // Unpaired high surrogate followed by non-low-surrogate
          chars++;
          utf8Bytes += 3;
          if (!inWord) {
            words++;
            inWord = true;
          }
        }
        if (code >= 0xd800 && code <= 0xdbff) {
          pendingHighSurrogate = true;
          continue;
        }
        chars++;
        if (code <= 0x7f) {
          utf8Bytes += 1;
          const isWs =
            code === 0x20 ||
            code === 0x09 ||
            code === 0x0a ||
            code === 0x0d ||
            code === 0x0b ||
            code === 0x0c;
          if (isWs) {
            inWord = false;
          } else if (!inWord) {
            words++;
            inWord = true;
          }
        } else {
          utf8Bytes += code <= 0x7ff ? 2 : 3;
          const isWs = /\s/.test(chunk[i]);
          if (isWs) {
            inWord = false;
          } else if (!inWord) {
            words++;
            inWord = true;
          }
        }
      }
    }
    if (pendingHighSurrogate) {
      chars++;
      utf8Bytes += 3;
      if (!inWord) words++;
    }

    return {
      isSelection,
      chars,
      utf8Bytes,
      words,
      lines: isSelection ? lines : state.doc.lines,
    };
  }

  // -------------------------------------------------------------------------
  // Navigation & Selection Helpers
  // -------------------------------------------------------------------------

  public getCurrentLineNumber(): number {
    return this.view.state.doc.lineAt(this.view.state.selection.main.head).number;
  }

  public getLineCount(): number {
    return this.view.state.doc.lines;
  }

  public getSelectedText(): string {
    const main = this.view.state.selection.main;
    if (main.empty) return "";
    return this.view.state.sliceDoc(main.from, main.to);
  }

  public getWordUnderCursor(): { word: string; from: number; to: number } | null {
    const state = this.view.state;
    const main = state.selection.main;
    if (!main.empty) {
      const sel = state.sliceDoc(main.from, main.to);
      if (!sel.includes("\n")) {
        return { word: sel, from: main.from, to: main.to };
      }
    }
    const wordRange = state.wordAt(main.head);
    if (!wordRange) return null;
    const word = state.sliceDoc(wordRange.from, wordRange.to).trim();
    if (!word) return null;
    return { word, from: wordRange.from, to: wordRange.to };
  }

  public jumpToLocation(lineNum: number, col = 0, length = 0): void {
    const doc = this.view.state.doc;
    const clampedLine = Math.max(1, Math.min(lineNum, doc.lines));
    const lineObj = doc.line(clampedLine);
    const start = Math.min(lineObj.from + Math.max(0, col), lineObj.to);
    const end = Math.min(start + Math.max(0, length), doc.length);

    this.view.dispatch({
      selection: EditorSelection.range(start, end),
      effects: EditorView.scrollIntoView(start, { y: "center" }),
    });
    this.view.focus();
  }

  // -------------------------------------------------------------------------
  // Markers
  // -------------------------------------------------------------------------

  public toggleMarker(): void {
    const pos = this.view.state.selection.main.head;
    this.view.dispatch({ effects: toggleMarkerEffect.of({ pos }) });
  }

  public clearAllMarkers(): void {
    this.view.dispatch({ effects: clearMarkersEffect.of() });
  }

  public invertMarkers(): void {
    this.view.dispatch({ effects: invertMarkersEffect.of() });
  }

  public getMarkerLines(): MarkerEntry[] {
    const doc = this.view.state.doc;
    const set = this.view.state.field(markerField);
    const result: MarkerEntry[] = [];
    const iter = set.iter();
    while (iter.value) {
      const lineObj = doc.lineAt(Math.min(iter.from, doc.length));
      result.push({
        line: lineObj.number,
        text: buildPreviewSnippet(lineObj.text, 0, 0),
      });
      iter.next();
    }
    return result;
  }

  public nextMarker(): boolean {
    const markers = this.getMarkerLines();
    if (markers.length === 0) return false;
    const curLine = this.getCurrentLineNumber();
    const target = markers.find((m) => m.line > curLine) ?? markers[0];
    this.jumpToLocation(target.line, 0, 0);
    return true;
  }

  public previousMarker(): boolean {
    const markers = this.getMarkerLines();
    if (markers.length === 0) return false;
    const curLine = this.getCurrentLineNumber();
    const reversed = [...markers].reverse();
    const target = reversed.find((m) => m.line < curLine) ?? markers[markers.length - 1];
    this.jumpToLocation(target.line, 0, 0);
    return true;
  }

  // -------------------------------------------------------------------------
  // Find & Replace
  // -------------------------------------------------------------------------

  public findInView(query: string, opts: SearchOptions): boolean {
    if (!query) return false;
    const docText = this.getText();
    const matches = findAllMatchRanges(
      docText,
      query,
      opts.caseSensitive,
      opts.wholeWord
    );
    if (matches.length === 0) return false;

    const main = this.view.state.selection.main;
    let target: { from: number; to: number } | undefined;

    if (opts.backward) {
      const searchBefore = main.from;
      for (let i = matches.length - 1; i >= 0; i--) {
        if (matches[i].from < searchBefore) {
          target = matches[i];
          break;
        }
      }
      if (!target && opts.wrap) {
        target = matches[matches.length - 1];
      }
    } else {
      const searchAfter = main.to;
      target = matches.find((m) => m.from >= searchAfter);
      if (!target && opts.wrap) {
        target = matches[0];
      }
    }

    if (!target) return false;
    this.view.dispatch({
      selection: EditorSelection.range(target.from, target.to),
      effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    });
    return true;
  }

  public replaceCurrentMatch(
    query: string,
    replacement: string,
    opts: SearchOptions
  ): boolean {
    if (this.view.state.readOnly) return false;
    if (!query) return false;
    const main = this.view.state.selection.main;
    const selected = main.empty
      ? ""
      : this.view.state.sliceDoc(main.from, main.to);
    const isMatch = opts.caseSensitive
      ? selected === query
      : selected.toLowerCase() === query.toLowerCase();

    if (!main.empty && isMatch) {
      this.view.dispatch({
        changes: { from: main.from, to: main.to, insert: replacement },
        selection: EditorSelection.cursor(main.from + replacement.length),
      });
    }
    return this.findInView(query, { ...opts, backward: false });
  }

  public replaceAllInCurrent(
    query: string,
    replacement: string,
    opts: { caseSensitive: boolean; wholeWord: boolean }
  ): number {
    if (this.view.state.readOnly) return 0;
    const matches = findAllMatchRanges(
      this.getText(),
      query,
      opts.caseSensitive,
      opts.wholeWord
    );
    if (matches.length === 0) return 0;
    const changes: ChangeSpec[] = matches.map((m) => ({
      from: m.from,
      to: m.to,
      insert: replacement,
    }));
    this.view.dispatch({ changes });
    return matches.length;
  }

  public static replaceAllInState(
    state: EditorState,
    query: string,
    replacement: string,
    opts: { caseSensitive: boolean; wholeWord: boolean }
  ): { state: EditorState; count: number } {
    const matches = findAllMatchRanges(
      state.doc.toString(),
      query,
      opts.caseSensitive,
      opts.wholeWord
    );
    if (matches.length === 0) return { state, count: 0 };
    const changes: ChangeSpec[] = matches.map((m) => ({
      from: m.from,
      to: m.to,
      insert: replacement,
    }));
    const tr = state.update({ changes });
    return { state: tr.state, count: matches.length };
  }

  public static findLineMatchesInText(
    text: string,
    query: string,
    caseSensitive: boolean,
    wholeWord: boolean,
    maxCollect = Infinity
  ): Array<{ line: number; col: number; length: number; preview: string }> {
    const results: Array<{
      line: number;
      col: number;
      length: number;
      preview: string;
    }> = [];
    if (!query || maxCollect <= 0) return results;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      const lineMatches = findAllMatchRanges(
        lineText,
        query,
        caseSensitive,
        wholeWord
      );
      for (const m of lineMatches) {
        if (results.length >= maxCollect) {
          return results;
        }
        results.push({
          line: i + 1,
          col: m.from,
          length: m.to - m.from,
          preview: buildPreviewSnippet(lineText, m.from, m.to),
        });
      }
    }
    return results;
  }

  public static countAndCollectLineMatchesInText(
    text: string,
    query: string,
    caseSensitive: boolean,
    wholeWord: boolean,
    maxCollect: number
  ): {
    hits: Array<{ line: number; col: number; length: number; preview: string }>;
    totalMatches: number;
  } {
    const hits: Array<{
      line: number;
      col: number;
      length: number;
      preview: string;
    }> = [];
    let totalMatches = 0;
    if (!query) return { hits, totalMatches };
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      const lineMatches = findAllMatchRanges(
        lineText,
        query,
        caseSensitive,
        wholeWord
      );
      totalMatches += lineMatches.length;
      if (hits.length < maxCollect) {
        for (const m of lineMatches) {
          if (hits.length >= maxCollect) break;
          hits.push({
            line: i + 1,
            col: m.from,
            length: m.to - m.from,
            preview: buildPreviewSnippet(lineText, m.from, m.to),
          });
        }
      }
    }
    return { hits, totalMatches };
  }

  private emitCursor(state: EditorState): void {
    const hasSel = state.selection.ranges.some((r) => !r.empty);
    this.view.dom.classList.toggle("has-selection", hasSel);
    const pos = state.selection.main.head;
    const lineObj = state.doc.lineAt(pos);
    const line = lineObj.number;
    const col = pos - lineObj.from + 1;
    this.callbacks.onCursorChanged(line, col, state.doc.length);
  }
}
