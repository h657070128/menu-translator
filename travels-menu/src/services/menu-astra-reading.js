"use strict";

// Interactive ordering, based on the qualified printed-menu request.
const prompt = [
  "Read the menu in printed order, following its columns and panels. Return one JSON object with groups, each containing a dishes array. Include title:{text,zh} and currency when visible. Keep independently listed dishes separate, even when names repeat. Record shared facts once on their group and exceptions on the dish or size they concern. Omit unreadable facts.",
  "Use name for the printed heading or dish name alone and zh for its Simplified Chinese translation. Preserve the original spelling. Use the section and cuisine to interpret unfamiliar terms. If the translation is uncertain, keep the original and omit zh. Put descriptive asides and service conditions in note and note_zh, even when printed beside a name. A unit or price alone is not a dish.",
  "Use choices for alternatives the diner can select, including equally priced ones. Record shared choices once at group level. Each independent choice is a list of options with printed text and translation as {text,zh}. If a heading is printed, {choice,alternatives} can preserve it. Keep compound labels and printed surcharges intact. Fixed ingredients, a serving description and alternatives of unclear scope belong in notes.",
  "Copy each full price label into price_text, including units, currency, tax wording and conditions. A panel-wide price belongs to the group even when printed beside the first dish. Use sizes [{text,zh,price_text}] for variants with their own printed prices; do not repeat them in choices. For tables use rows with printed text and cells with column and price_text. For a distant term use footer with its printed anchor in targets (mark, name, group or at).",
  "For each recognisable dish, write intro in brief Simplified Chinese. Give reliable information beyond the name that helps someone order. Distinguish typical features from this restaurant’s printed details. Omit intro if no useful detail is reliable.",
].join("\n\n");
module.exports = {prompt};
