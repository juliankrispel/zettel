import type { Editor } from "@zettel/editor";
import { connect, createPresence, isPresenceMessage, mountPresenceOverlay } from "@zettel/sync";

// Multiplexes document transactions and ephemeral peer presence over one WebSocket.
export const syncWithPresence = (
  editor: Editor,
  overlayHost: HTMLElement,
  url: string,
  user: { readonly name: string; readonly color: string },
): (() => void) => {
  let socket: WebSocket | undefined;
  let stopped = false;
  const send = (message: string): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(message);
  };
  const link = connect(editor, { send });
  const presence = createPresence(editor, { user, send });
  const stopOverlay = mountPresenceOverlay(presence, overlayHost);
  const open = (): void => {
    socket = new WebSocket(url);
    socket.onopen = () => { link.reconnect(send); presence.broadcast(); };
    socket.onmessage = (event) => {
      const msg = String(event.data);
      if (isPresenceMessage(msg)) presence.receive(msg);
      else link.receive(msg);
    };
    socket.onclose = () => { if (!stopped) setTimeout(open, 1000); };
  };
  open();
  return () => { stopped = true; stopOverlay(); presence.destroy(); link.close(); socket?.close(); };
};
