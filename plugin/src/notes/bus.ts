// Notes panel, main-thread side. Messages: UI → main {kind:"notes", type, ...} · main → UI {kind:"notes", type, ...}
// Nothing under plugin/src/notes/ talks to the network: the UI iframe relays notes to the bridge.

export type Post = (message: Record<string, unknown>) => void;

/** `post` goes to the UI iframe; `open` = the panel is shown (the selection is only pushed then). */
export const bus = { post: (() => {}) as Post, open: false };

export const send = (type: string, data: Record<string, unknown> = {}) => bus.post({ kind: "notes", type, ...data });
