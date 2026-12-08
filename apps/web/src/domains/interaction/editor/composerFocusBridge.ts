/** Local editor adapters only; entries disappear with their DOM nodes. */
export type ComposerRichSelection = { anchor: number; head: number };
export type ComposerFocusAdapter = {
  capture: () => ComposerRichSelection;
  focus: (selection?: ComposerRichSelection) => void;
};
const adapters = new WeakMap<HTMLElement, ComposerFocusAdapter>();
export function registerComposerFocusAdapter(element: HTMLElement, adapter: ComposerFocusAdapter) {
  adapters.set(element, adapter);
  return () => {
    adapters.delete(element);
  };
}
export function composerFocusAdapter(element: HTMLElement) {
  return adapters.get(element);
}
