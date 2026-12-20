import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/editor/contrib/gotoError/browser/gotoError.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import tm from "vscode-textmate";
import onig from "vscode-oniguruma";
import wasm from "vscode-oniguruma/release/onig.wasm";

globalThis.MonacoEnvironment = {
  getWorker: () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" }),
};
export const language = "stag";

export async function initialise() {
  await onig.loadWASM(wasm.buffer);
  const registry = new tm.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new onig.OnigScanner(patterns),
      createOnigString: (text) => new onig.OnigString(text),
    }),
    loadGrammar: async (scope) => (scope === "source.stag" ? STAG_GRAMMAR : null),
  });
  const grammar = await registry.loadGrammar("source.stag");
  class State {
    constructor(stack) {
      this.stack = stack;
    }
    clone() {
      return this;
    }
    equals(other) {
      return this.stack.equals(other.stack);
    }
  }
  monaco.languages.register({ id: language });
  monaco.languages.setTokensProvider(language, {
    getInitialState: () => new State(tm.INITIAL),
    tokenize(line, state) {
      const result = grammar.tokenizeLine(line, state.stack);
      return {
        tokens: result.tokens.map(({ startIndex, scopes }) => ({ startIndex, scopes: scopes.at(-1) })),
        endState: new State(result.ruleStack),
      };
    },
  });
  monaco.languages.setLanguageConfiguration(language, {
    comments: { blockComment: ["(*", "*)"] },
    brackets: [
      ["[", "]"],
      ["(", ")"],
      ["{", "}"],
    ],
    autoClosingPairs: [
      ["[", "]"],
      ["(", ")"],
      ["{", "}"],
      ['"', '"'],
    ].map(([open, close]) => ({ open, close })),
  });
  monaco.editor.defineTheme("rag", {
    base: "vs",
    inherit: true,
    colors: { "editor.background": "#f9faf7", "editorLineNumber.foreground": "#778982" },
    rules: [
      ["keyword", "834191"],
      ["storage", "834191"],
      ["entity", "0f6855"],
      ["variable", "225493"],
      ["constant", "96510d"],
      ["string", "aa4028"],
      ["comment", "66786e"],
    ].map(([token, foreground]) => ({ token, foreground })),
  });
}
export { monaco };
