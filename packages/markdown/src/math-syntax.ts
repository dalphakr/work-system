// remark-stringify declares `toMarkdownExtensions` on unified's Data. Apps
// that only parse, such as the server, need the declaration too.
/// <reference types="remark-stringify" />
import { mathFromMarkdown, mathToMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type {
  Code,
  Construct,
  Event,
  Extension,
  Previous,
  Resolver,
  State,
  Token,
  TokenizeContext,
  Tokenizer,
} from "micromark-util-types";
import type { Processor } from "unified";

// Adapted from micromark-extension-math 3.1.0 `lib/math-text.js` (MIT).
// Single-dollar math follows 상세 기획 11: the opening `$` can't be followed by
// whitespace and the closing `$` can't follow whitespace. A closing `$` that
// runs into a letter or digit doesn't close either, so `[$a](x) [$b](y)` stays
// two skill links and `$5 and $10` stays text. `$$…$$` keeps the stock rules.

const dollarSign = 36;
const space = 32;

const lineEnding = (code: Code) => code !== null && code < -2;
const alphanumeric = (code: Code) =>
  code !== null &&
  ((code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122));

// A `$` glued to the end of a word doesn't open math either.
const previous: Previous = function (this: TokenizeContext, code) {
  return (
    !alphanumeric(code) &&
    (code !== dollarSign || this.events.at(-1)?.[1].type === "characterEscape")
  );
};

const tokenizeSingleDollarMath: Tokenizer = function (
  this: TokenizeContext,
  effects,
  ok,
  nok,
) {
  const opens = previous.call(this, this.previous);
  let afterSpace = false;
  let closing: Token | undefined;
  let closingSize = 0;

  const start: State = (code) => {
    if (!opens) return nok(code);
    effects.enter("mathText");
    effects.enter("mathTextSequence");
    effects.consume(code);
    return afterOpen;
  };

  const afterOpen: State = (code) => {
    if (
      code === null ||
      code === dollarSign ||
      code === space ||
      code === -2 ||
      lineEnding(code)
    )
      return nok(code);
    effects.exit("mathTextSequence");
    return between(code);
  };

  const between: State = (code) => {
    if (code === null) return nok(code);
    if (code === dollarSign && !afterSpace) {
      closing = effects.enter("mathTextSequence");
      closingSize = 0;
      return sequenceClose(code);
    }
    if (code === space) {
      effects.enter("space");
      effects.consume(code);
      effects.exit("space");
      afterSpace = true;
      return between;
    }
    if (lineEnding(code)) {
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      afterSpace = true;
      return between;
    }
    effects.enter("mathTextData");
    effects.consume(code);
    afterSpace = code === -2;
    return data;
  };

  const data: State = (code) => {
    if (
      code === null ||
      code === space ||
      code === dollarSign ||
      lineEnding(code)
    ) {
      effects.exit("mathTextData");
      return between(code);
    }
    effects.consume(code);
    afterSpace = code === -2;
    return data;
  };

  const sequenceClose: State = (code) => {
    if (code === dollarSign) {
      effects.consume(code);
      closingSize++;
      return sequenceClose;
    }
    if (closingSize === 1 && !alphanumeric(code)) {
      effects.exit("mathTextSequence");
      effects.exit("mathText");
      return ok(code);
    }
    // A longer run or a `$` glued to a word is part of the formula.
    if (closing) closing.type = "mathTextData";
    afterSpace = false;
    return data(code);
  };

  return start;
};

// Same as the stock resolver: merge spaces, line endings and data.
const resolveMathText: Resolver = (events) => {
  let tailExitIndex = events.length - 4;
  const headEnterIndex = 3;
  let enter: number | undefined;
  const at = (index: number): Event => {
    const event = events[index];
    if (!event) throw new Error("Missing math text event");
    return event;
  };

  let index = headEnterIndex - 1;
  tailExitIndex++;
  while (++index <= tailExitIndex) {
    if (enter === undefined) {
      if (index !== tailExitIndex && at(index)[1].type !== "lineEnding")
        enter = index;
    } else if (index === tailExitIndex || at(index)[1].type === "lineEnding") {
      at(enter)[1].type = "mathTextData";
      if (index !== enter + 2) {
        at(enter)[1].end = at(index - 1)[1].end;
        events.splice(enter + 2, index - enter - 2);
        tailExitIndex -= index - enter - 2;
        index = enter + 2;
      }
      enter = undefined;
    }
  }
  return events;
};

const singleDollarMath: Construct = {
  name: "mathText",
  tokenize: tokenizeSingleDollarMath,
  resolve: resolveMathText,
  previous,
};

/** Micromark extensions for 상세 기획 11 math: `$$` blocks and inline, and `$…$`. */
export function workMath(): Extension[] {
  return [
    math({ singleDollarTextMath: false }),
    { text: { [dollarSign]: singleDollarMath } },
  ];
}

/** `remark-math` with the 상세 기획 11 delimiter rules for single-dollar math. */
export function remarkWorkMath(this: Processor) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(...workMath());
  data.fromMarkdownExtensions ??= [];
  data.fromMarkdownExtensions.push(mathFromMarkdown());
  data.toMarkdownExtensions ??= [];
  data.toMarkdownExtensions.push(
    mathToMarkdown({ singleDollarTextMath: false }),
  );
}
