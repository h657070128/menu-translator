"use strict";

// The recorded trial used the first five paragraphs byte-for-byte.
const trialPrompt =
    "Read this menu for a traveller. Return JSON with groups and their dishes in printed order. Use name for each printed heading or dish name, and zh for its Simplified Chinese translation. Keep a heading separate from its listings. Give the menu title as {text,zh} and the visible currency evidence as currency when available.\n\nPut each fact where it applies: group, dish, or separately priced size. Use note and note_zh for printed notes in their own location. For a recognisable dish, intro is a short, useful Chinese explanation. Keep typical culinary knowledge distinct from what this restaurant claims.\n\nCopy the entire printed price expression once into price_text, including currency, tax wording, parentheses, units and conditions. Keep shared prices with their heading and individual exceptions with their dishes. For differently priced sizes use sizes, each with text, zh and its own price_text. Preserve the relevant row and column labels of a price table. Leave amounts as printed; the program calculates the payable price.\n\nWhere the diner can choose, use choices, one entry per independent choice: {\"choice\":\"printed choice wording\",\"alternatives\":[\"first printed alternative\",\"second printed alternative\"]}. Preserve each distinct alternative as printed, including a compound name or its own printed surcharge. A shared choice belongs with the group. Ingredients and ordinary descriptions stay in notes. If the alternatives or their scope are unclear, keep the visible wording in a note.\n\nKeep uncertain exceptions with their printed context. Omit unreadable or absent fields. The program assigns IDs and constructs order combinations.";
const systemPrompt = trialPrompt +
    "\n\nUse title for the menu title. An alternative may also be {text,zh} for printed wording with its translation. A distant printed term can be recorded in footer with its printed anchor (mark, name, group or at) in targets.";
const namePrompt = systemPrompt.replace(
    "Use name for each printed heading or dish name, and zh for its Simplified Chinese translation.",
    'For each group and dish, put the printed name and its Simplified Chinese translation in separate text fields: {"name":"printed name","zh":"translation"}. Omit zh if unavailable.');
const vocabulary = {
  root: ["title", "currency", "groups", "page_before", "footer"],
  group: ["name", "zh", "note", "note_zh", "price_text", "choices", "before", "after", "at", "dishes"],
  dish: [
    "name", "zh", "intro", "note", "note_zh", "price_text", "choices", "sizes", "rows", "serving", "mark", "at"
  ],
  size: ["text", "zh", "price_text", "note", "choices"],
  row: ["text", "zh", "cells"],
  cell: ["column", "price_text", "note"],
  choice: ["choice", "alternatives", "note"],
  alternative: ["text", "zh"],
  local: ["price_text", "choices", "note"],
  footer: ["printed", "price_text", "choices", "note", "targets"],
  anchor: ["mark", "name", "group", "at"]
};
module.exports = {
  trialPrompt,
  namePrompt,
  systemPrompt,
  vocabulary
};
