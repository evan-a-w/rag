import { monaco, language, initialise } from "./language.mjs";
import { languageNodeLimit } from "../../core/schema.mjs";
import { workspace } from "./workbook.mjs";
await initialise();
export function mount(element, value, { replica, id, jump, feedback }) {
  const editor = monaco.editor.create(element, {
    value,
    language,
    theme: "rag",
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: matchMedia("(pointer: coarse)").matches ? 16 : 14,
    lineHeight: 22,
    lineNumbersMinChars: 3,
    tabSize: 2,
    scrollBeyondLastLine: false,
    ariaLabel: "Source code",
    wordWrap: "on",
    maxTokenizationLineLength: 4096,
    fixedOverflowWidgets: true,
    wordBasedSuggestions: "off",
    padding: { top: 10 },
  });
  const model = editor.getModel();
  let space = workspace(replica.state, id);
  let timer, controller, analysis;
  function show(issues, note = "") {
    feedback.classList.toggle("error", issues.length > 0);
    feedback.textContent = issues[0]?.message ?? note;
    monaco.editor.setModelMarkers(
      model,
      "rag",
      issues.map(({ message, start, end }) => ({
        ...monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
        message,
        severity: monaco.MarkerSeverity.Error,
      })),
    );
  }
  function changed() {
    clearTimeout(timer);
    controller?.abort();
    analysis = undefined;
    show([]);
    timer = setTimeout(async () => {
      const source = model.getValue();
      try {
        analysis = space.analyse(source);
      } catch (error) {
        const loc = error.location;
        if (loc?.id === id && !loc.edited) show([{ ...loc, message: error.message }]);
        else if (error.offset !== undefined)
          show([{ message: error.message, start: error.offset, end: error.offset + 1 }]);
        else show([], error.message);
        return;
      }
      const { issues } = analysis;
      show(issues);
      if (!replica.inspect || !analysis.rows.length) return;
      if (analysis.rows.length > languageNodeLimit) {
        show(issues, "Workbook too large for Stag type checks");
        return;
      }
      controller = new AbortController();
      const { signal } = controller;
      try {
        const result = await replica.inspect({ rows: analysis.rows }, signal);
        if (signal.aborted) return;
        const markers = [...issues];
        for (const d of result.diagnostics) {
          const x = analysis.origins.get(d.range.start.line);
          if (x) markers.push({ ...x, message: d.message });
        }
        show(
          markers,
          result.diagnostics.length ? "Stag found issues elsewhere in this workbook" : "Stag checked",
        );
      } catch {
        if (!signal.aborted) show(issues, "Stag unavailable · local checks only");
      }
    }, 250);
  }
  changed();
  editor.onDidChangeModelContent(changed);
  function parts(pos) {
    const word = model.getWordUntilPosition(pos);
    const before = model.getLineContent(pos.lineNumber).slice(0, word.startColumn - 1);
    return (
      before
        .match(/(?:[A-Za-z_]\w*\.)+$/)?.[0]
        .split(".")
        .slice(0, -1) ?? []
    );
  }
  const suggestions = monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: ["."],
    provideCompletionItems(m, pos) {
      if (m !== model) return;
      const word = model.getWordUntilPosition(pos);
      const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, pos.column);
      return {
        suggestions: space.complete(parts(pos)).map((label) => ({
          label,
          insertText: label,
          kind: monaco.languages.CompletionItemKind.Variable,
          range,
        })),
      };
    },
  });
  function go(pos) {
    const word = model.getWordAtPosition(pos);
    if (!word) return;
    const dest = space.definition([...parts(pos), word.word]);
    if (!dest) return;
    if (dest.id !== id) return jump(dest);
    const target = model.getPositionAt(dest.offset);
    editor.setPosition(target);
    editor.revealPositionInCenter(target);
  }
  editor.addCommand(monaco.KeyCode.F12, () => go(editor.getPosition()));
  editor.onMouseDown(({ event, target }) => {
    if ((event.ctrlKey || event.metaKey) && target.position) go(target.position);
  });
  const hover = monaco.languages.registerHoverProvider(language, {
    async provideHover(m, pos, token) {
      if (m !== model || !controller || controller.signal.aborted || !analysis) return;
      const offset = model.getOffsetAt(pos);
      const span = analysis.spans.find((x) => x.start <= offset && offset < x.end);
      if (!span) return;
      const cancel = new AbortController();
      const listener = token.onCancellationRequested(() => cancel.abort());
      const signal = AbortSignal.any([controller.signal, cancel.signal]);
      try {
        const { hover } = await replica.inspect({ rows: analysis.rows, hover: span.node }, signal);
        if (hover && !signal.aborted) return { contents: [{ value: hover }] };
      } catch {
      } finally {
        listener.dispose();
      }
    },
  });
  editor.onDidDispose(() => {
    clearTimeout(timer);
    controller?.abort();
    suggestions.dispose();
    hover.dispose();
  });
  return {
    focus: () => editor.focus(),
    dispose: () => editor.dispose(),
    getValue: () => model.getValue(),
    reveal(offset) {
      const pos = model.getPositionAt(offset);
      editor.setPosition(pos);
      editor.revealPositionInCenter(pos);
    },
    refreshWorkbook() {
      space = workspace(replica.state, id);
      changed();
    },
  };
}
