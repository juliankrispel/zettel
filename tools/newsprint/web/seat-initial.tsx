import { useState } from "preact/hooks";
import { initialOf } from "./mention-menu.ts";
import { avatarOf } from "./seat-avatars.ts";

/**
 * A seat's mark contents for the Preact views: its picture when the record holds one (ADR 030),
 * its initial otherwise, and the initial again if the picture fails to decode. The same two forms
 * `paintSeatInitial` draws for the DOM-built shell.
 */
export const SeatInitial = ({ seat }: { readonly seat: string }) => {
  const avatar = avatarOf(seat);
  const [broken, setBroken] = useState<string | null>(null);
  if (avatar === null || broken === avatar) return <>{initialOf(seat)}</>;
  return <img className="seat-avatar" alt="" draggable={false} src={avatar} onError={() => setBroken(avatar)} />;
};
