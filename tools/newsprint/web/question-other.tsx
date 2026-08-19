/** @jsxImportSource preact */
import { render } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

const OtherAnswerForm = (props: {
  onSubmit(answer: string): void;
  onCancel(): void;
  onError?(error: unknown): void;
}) => {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  const submit = (): void => {
    const answer = (input.current?.value ?? value).trim();
    if (answer === "") return;
    try {
      props.onSubmit(answer);
      props.onCancel();
    } catch (error) {
      if (props.onError !== undefined) props.onError(error);
      else throw error;
    }
  };
  return (
    <form className="question-other-form" aria-label="Add and choose another answer" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <input
        ref={input}
        type="text"
        aria-label="Other answer"
        placeholder="Your answer…"
        value={value}
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            submit();
            return;
          }
          if (event.key === "Escape") { event.preventDefault(); props.onCancel(); }
        }}
      />
      <button type="submit" disabled={value.trim() === ""}>Add &amp; choose</button>
      <button type="button" onClick={props.onCancel}>Cancel</button>
    </form>
  );
};

/** Render the unlisted-answer composer into view-dom's presentation-only card slot. */
export const openQuestionOtherForm = (slot: HTMLElement, opts: {
  onSubmit(answer: string): void;
  onError?(error: unknown): void;
}): (() => void) => {
  const close = (): void => { render(null, slot); };
  render(<OtherAnswerForm onSubmit={opts.onSubmit} onCancel={close} onError={opts.onError} />, slot);
  return close;
};
