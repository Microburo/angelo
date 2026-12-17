// Globals of the bar script (the first <script> of ui.html). Both scripts live in one page and share its
// lexical scope, so the panel bundle reads and assigns them directly. Panel code must not redeclare them.
declare let socket: WebSocket | null;
declare let sizeSent: number;
declare let notesOpen: boolean;
declare function send(frame: Record<string, unknown>): void;
declare function fit(): void;
declare function showStatus(text: string, done: boolean, stay?: number): void;
declare function release(): void;
declare function reconnect(): void;

// What the bar calls on the panel.
interface Window {
  Notes: {
    frame(f: any): boolean;
    main(m: any): void;
    connected(on: boolean, why?: "" | "taken" | "released", where?: string): void;
    quick(text: unknown): Promise<void>;
    attach(files: File[]): Promise<void>;
  };
}
