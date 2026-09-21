declare module 'jieba-wasm' {
  interface TokenizeResult {
    word: string;
    start: number;
    end: number;
  }

  interface JiebaSplitOptions {
    mode: 'Default' | 'All' | 'Search';
    hmm: boolean;
  }

  function cut(text: string, hmm?: boolean): string[];
  function cut_all(text: string, hmm?: boolean): string[];
  function cut_for_search(text: string, hmm?: boolean): string[];
  function tokenize(text: string, mode: string, hmm?: boolean): TokenizeResult[];
  function add_word(word: string): void;
  function with_dict(dictContent: string): void;

  export { cut, cut_all, cut_for_search, tokenize, add_word, with_dict };
}