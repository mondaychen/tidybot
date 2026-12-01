import type { PlanItem } from "@contract";
import { createSignal, onSettled } from "solid-js";
import { basename } from "../format";
import { nameOf } from "./model";

/**
 * A new name for one file, typed in its row, as in Finder. Enter or a click outside saves it,
 * Escape stops. The name is selected without its extension, because the extension stays.
 */
export function NameEdit(props: {
  item: PlanItem;
  /** Null gives the file its old name back. Resolves to false when the server refused it. */
  onRename: (item: PlanItem, name: string | null) => Promise<boolean>;
  /** Editing ends: saved, or stopped. */
  onClose: () => void;
}) {
  let input!: HTMLInputElement;
  const original = () => basename(props.item.file);
  const [busy, setBusy] = createSignal(false);
  // Saving re-renders the row, and the input then loses focus. Don't save that blur again.
  let ended = false;

  const end = () => {
    if (ended) return;
    ended = true;
    props.onClose();
  };
  const save = async () => {
    if (ended || busy()) return;
    const wanted = input.value.trim();
    if (!wanted || wanted === nameOf(props.item)) return end();
    setBusy(true);
    const ok = await props.onRename(props.item, wanted === original() ? null : wanted);
    setBusy(false);
    if (ok) return end();
    // Refused: the page shows why. Keep the name, so the user can fix it.
    input.focus();
  };

  onSettled(() => {
    input.focus();
    const dot = input.value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
  });

  return (
    <input
      ref={input}
      class="name-edit"
      type="text"
      value={nameOf(props.item)}
      aria-label={`New name for ${original()}`}
      title={props.item.newName ? `The extension stays. Old name: ${original()}` : "The extension stays"}
      autocomplete="off"
      spellcheck={false}
      disabled={busy()}
      onKeyDown={(e) => {
        // The list's keys (arrows, C, space) are for rows, not for this field.
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          void save();
        } else if (e.key === "Escape") {
          e.preventDefault();
          end();
        }
      }}
      onBlur={() => void save()}
    />
  );
}
