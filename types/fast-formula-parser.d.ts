// fast-formula-parser ships no types: what lib/tensor-sheet-calc.ts uses of it.
declare module "fast-formula-parser" {
  type Position = { sheet: string; row: number; col: number };
  type Range = { sheet: string; from: { row: number; col: number }; to: { row: number; col: number } };

  class FormulaError {
    constructor(error: string, message?: string);
    readonly error: string;
    readonly message?: string;
    static readonly DIV0: FormulaError;
    static readonly NA: FormulaError;
    static readonly NAME: FormulaError;
    static readonly NULL: FormulaError;
    static readonly NUM: FormulaError;
    static readonly REF: FormulaError;
    static readonly VALUE: FormulaError;
    static readonly ERROR: FormulaError;
  }

  class FormulaParser {
    constructor(config: {
      functions?: Record<string, (...args: never[]) => unknown>;
      onCell: (position: Position) => unknown;
      onRange: (range: Range) => unknown[][];
    });
    parse(formula: string, position: Position, allowReturnArray?: boolean): unknown;
    static readonly FormulaError: typeof FormulaError;
    static readonly MAX_ROW: number;
    static readonly MAX_COLUMN: number;
  }

  export default FormulaParser;
}
