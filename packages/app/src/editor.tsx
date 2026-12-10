import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder as cmPlaceholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "preact/hooks";

const myharnessHighlight = HighlightStyle.define([
  { tag: [tags.heading, tags.strong], fontWeight: "600", color: "var(--text)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: [tags.keyword, tags.propertyName, tags.definition(tags.propertyName)], color: "var(--tok-key)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--tok-str)" },
  { tag: [tags.number, tags.bool, tags.atom], color: "var(--warn)" },
  { tag: [tags.comment, tags.meta], color: "var(--faint)" },
  { tag: [tags.link, tags.url], color: "var(--tok-key)", textDecoration: "underline" },
  { tag: tags.monospace, fontFamily: "var(--mono)", color: "var(--accent-2)" },
]);

export type Lang = "toml" | "markdown" | "text";

export function Editor(props: { value: string; onChange: (v: string) => void; lang: Lang; onSave?: () => void; placeholder?: string; lineNumbers?: boolean; label?:string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const onChange = useRef(props.onChange);
  const onSave = useRef(props.onSave);
  onChange.current = props.onChange;
  onSave.current = props.onSave;

  useEffect(() => {
    const langExt = props.lang === "toml" ? [StreamLanguage.define(toml)] : props.lang === "markdown" ? [markdown()] : [];
    view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.value,
        extensions: [
          EditorView.contentAttributes.of({"aria-label":props.label??"File contents","aria-multiline":"true"}),
          props.lineNumbers === false ? [] : [lineNumbers(), highlightActiveLineGutter()],
          highlightActiveLine(),
          history(),
          EditorView.lineWrapping,
          syntaxHighlighting(myharnessHighlight),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          props.placeholder ? cmPlaceholder(props.placeholder) : [],
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => { onSave.current?.(); return true; } },
            indentWithTab, ...defaultKeymap, ...historyKeymap,
          ]),
          ...langExt,
          EditorView.updateListener.of((u) => { if (u.docChanged) onChange.current(u.state.doc.toString()); }),
        ],
      }),
    });
    return () => view.current?.destroy();
  }, [props.lang]);

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== props.value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: props.value } });
    }
  }, [props.value]);

  return <div class="editor" ref={host} />;
}
