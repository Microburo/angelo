// State shared by the panel modules. One object, because an ES module cannot reassign another module's `let`.
// State that only one module uses stays in that module.

export const S = {
  ctx: { fileKey: null, fileName: "", pageName: "", pageId: null } as any, // from the main thread
  sel: { nodes: [], total: 0 } as any, // the current Figma selection
  targets: [] as any[], // layers added to the note: { id, name, type, w, h, page, pageId }
  files: [] as any[], // attachments: { name, mime, size, data, preview, isImage }
  mentions: [] as any[], // picked @mentions: { kind, id, key, name, sub, library }
  drafts: [] as any[], // the batch
  allItems: [] as any[], // every note the bridge knows
  items: [] as any[], // the ones of this file
  perms: [] as any[], // prompts from Claude Code (permission, question, plan)
  figmaWait: new Set<string>(), // agents waiting for their turn in Figma
  online: false,
  claude: false,
  connState: "", // bridge off / taken by another Angelo / released to another Angelo / on with no Claude watching / Claude ready
  markersOn: true,
  hasCommentsToken: true,
  ready: false, // prefs received from the main thread
  lastSig: "",
  hitId: null as string | null, // the note covering the selected layer
  shownCount: 0,
  quickPending: null as string | null,
  quickSink: null as ((list: any[]) => void) | null,
  pendingAdd: null as (() => void) | null,
  normalSize: { w: 360, h: 640 },
  mini: false,
  miniW: 360, // the minimized window keeps its own width
};
