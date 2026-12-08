import type { Editor } from "@zettel/editor";
import { connect } from "@zettel/sync";

// Keeps `editor` in step with every editor on the relay at `url`, opening the socket again when it
// closes. Returns what stops it.
export const sync = (editor: Editor, url: string): (() => void) => {
  let socket: WebSocket | undefined;
  let stopped = false;
  // What is sent while the socket is not open is dropped; the link sends it again on reconnect.
  const send = (message: string): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(message);
  };
  const link = connect(editor, { send });
  const open = (): void => {
    socket = new WebSocket(url);
    socket.onopen = () => link.reconnect(send);
    socket.onmessage = (event) => link.receive(String(event.data));
    socket.onclose = () => { if (!stopped) setTimeout(open, 1000); };
  };
  open();
  return () => { stopped = true; link.close(); socket?.close(); };
};
