export function buildKeyboardMapText(): string {
  const sections: Array<[string, Array<[string, string]>]> = [
    [
      "File",
      [
        ["New", "Ctrl+N"],
        ["Open...", "Ctrl+O"],
        ["Reopen Closed Tab", "Ctrl+Shift+T"],
        ["Close", "Ctrl+W"],
        ["Save", "Ctrl+S"],
        ["Save All", "Ctrl+Alt+S"],
        ["Save As...", "Ctrl+Shift+S"],
        ["Print...", "Ctrl+P"],
        ["Exit", "Alt+F4"],
      ],
    ],
    [
      "Edit",
      [
        ["Undo", "Ctrl+Z"],
        ["Redo", "Ctrl+Y"],
        ["Cut", "Ctrl+X"],
        ["Copy", "Ctrl+C"],
        ["Paste", "Ctrl+V"],
        ["Select All", "Ctrl+A"],
        ["Duplicate Current Line", "Ctrl+D"],
        ["Delete Current Line", "Alt+D"],
        ["Move Up Current Line", "Ctrl+Shift+Up"],
        ["Move Down Current Line", "Ctrl+Shift+Down"],
        ["Convert → Upper Case", "Ctrl+U"],
        ["Convert → Lower Case", "Ctrl+L"],
        ["Convert → Invert Case", "Ctrl+K"],
        ["Convert → Capitalize", "Alt+U"],
        ["Insert → Password", "Ctrl+Shift+P"],
        ["Generate Password...", "Ctrl+Alt+P"],
        ["Toggle Insert / Overwrite", "Insert"],
        ["Multi-line / Column Edit", "Alt+Left Drag"],
      ],
    ],
    [
      "Search & Markers",
      [
        ["Find...", "Ctrl+F / Alt+F3"],
        ["Replace...", "Ctrl+H"],
        ["Find Next", "F3"],
        ["Find Previous", "Shift+F3"],
        ["Find Next Word", "Ctrl+F3"],
        ["Find Previous Word", "Ctrl+Shift+F3"],
        ["Find in Files...", "Ctrl+Shift+F"],
        ["Go to Line...", "Ctrl+G"],
        ["Toggle Marker", "Ctrl+F2"],
        ["Clear All Markers", "Ctrl+Shift+F2"],
        ["Next Marker", "F2"],
        ["Previous Marker", "Shift+F2"],
        ["Marker List...", "Alt+F2"],
      ],
    ],
    [
      "View",
      [
        ["Line Number", "Ctrl+Shift+L"],
        ["Ruler", "Alt+Shift+R"],
        ["Cursor Indicator", "Alt+Shift+C"],
        ["Word Wrap", "Alt+Z"],
        ["Larger Font Size", "Ctrl++"],
        ["Smaller Font Size", "Ctrl+-"],
        ["Reset Zoom to 100%", "Ctrl+0"],
        ["Zoom with Wheel", "Ctrl+Mouse Wheel"],
      ],
    ],
    [
      "Tools & Security",
      [
        ["Settings...", "Ctrl+,"],
        ["Lock Editor", "Ctrl+Alt+L"],
      ],
    ],
    [
      "Window",
      [
        ["Split View", "Ctrl+\\"],
        ["Next Tab", "Ctrl+Tab"],
        ["Previous Tab", "Ctrl+Shift+Tab"],
      ],
    ],
    [
      "Help",
      [
        ["Online User Manual", "F1"],
      ],
    ],
  ];

  const lines: string[] = [
    "Sifreli Edit — Keyboard Map",
    "===========================",
    "",
  ];

  for (const [title, rows] of sections) {
    lines.push(`[ ${title} ]`);
    for (const [action, shortcut] of rows) {
      lines.push(`  ${action.padEnd(32, " ")} ${shortcut}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
