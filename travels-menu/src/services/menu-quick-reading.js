"use strict";

// Fast reading needs printed labels and prices, but no interactive option model.
const string = {type:"string"};
const optional = {anyOf:[string,{type:"null"}]};
const object = (properties,required=[]) => ({type:"object",properties,required,additionalProperties:false});
const list = items => ({type:"array",items});
const note = {note:optional,note_zh:optional};
const rate = object({text:string,zh:optional,price_text:optional,...note},["text"]);
const terms = {price_text:optional,...note,sizes:list(rate)};
const dish = object({name:string,zh:optional,intro:optional,...terms,mark:optional,at:optional},["name","zh","intro"]);
const group = object({name:optional,zh:optional,...terms,dishes:list(dish)},["dishes"]);
const schema = object({title:object({text:string,zh:optional},["text"]),currency:optional,groups:list(group),
  footer:list(object({...terms,printed:optional,targets:object({mark:string,name:string,group:string,at:string})}))},["groups"]);
const format = {type:"json_schema",json_schema:{name:"quick_menu",strict:true,schema}};
const layout = "Read the menu in its printed order for a Chinese-speaking traveller. Return one JSON object with title, currency if evident, and groups of dishes. Follow the rows, columns and panels. Each independently printed listing is one dish, even when the name repeats. Keep its notes on that occurrence. A group heading covers its listings.";
const cards = "A pictured card or panel is itself one main dish when it has its own name and its own prices, even if no smaller dishes are listed under it. Emit that card as one dish inside a group, so the group's dishes array contains it. Do not leave such a card as a group with an empty dishes array. Put the card title only in name and zh. Put a sentence about what the set includes in note and note_zh. When the card prints a price grid, add one sizes entry per cell: text joins that cell's row label and column label, zh translates those labels, and price_text is only that cell's printed amount. When a pictured dish prints several labeled prices, such as one price per filling or meat, add one sizes entry per labeled price. Read these pictured cards before the dense text columns underneath them. A short category label that introduces a column of smaller lines stays a group, and those lines are its dishes.";
const legacyNames = "Transcribe the printed characters of each group or dish name into name before translating it. Use the section and cuisine to interpret the name in Simplified Chinese in zh; preserve an unfamiliar spelling in the original. For each recognisable dish add intro, one useful Chinese sentence beyond the name. Distinguish typical culinary knowledge from this restaurant’s printed details. If the translation or introduction is uncertain, use null for that field.";
const notes = "Keep only the name in name and zh. Put remarks about preparation, serving conditions and same-price alternatives in note and note_zh, even when printed beside the name. Record a shared note once on its group. Treat a remark as a choice only when the menu offers alternatives within the same listing. Choices that have different printed prices belong in sizes, not in note.";
const prices = "Copy a single printed price expression in full into price_text, including its unit, tax wording and conditions. Every dish that prints one price must keep that amount in price_text. Put a shared price on the group and individual exceptions on their dish. If the price depends on a size, filling, meat or other choice, list every printed alternative in sizes with text, zh and its own printed price_text, preserving any table labels. Keep those priced alternatives together there. Use sizes only when one dish prints more than one price. Never drop a printed price, and never put differently priced choices only in note. Leave the amounts as printed. Keep a distant footnote with its printed target.";
const legacyPrompt = [layout,legacyNames,notes,prices].join("\n\n");
const names = "Transcribe each group and dish name as printed in name. Translate the name alone into Simplified Chinese in zh, using the section and cuisine for context. Preserve unfamiliar spellings in name; use null for zh if you cannot translate reliably.";
const introductions = "For each dish, write intro as one short Simplified Chinese sentence that helps a traveller decide what to order. Add a useful detail beyond the name, such as its main ingredient, cut, usual preparation or texture. Use the menu or reliable culinary knowledge; describe typical features as typical. Judge intro independently of zh. Use null for intro only when the dish is unidentifiable or no useful detail can be stated reliably.";
const prompt = [layout,cards,names,introductions,notes,prices].join("\n\n");
const imageInstruction = "Read the whole image from top to bottom, including large pictured cards. Each pictured card with its own name and price grid is one dish, not an empty section. Return one JSON menu object.";
module.exports = {prompt,legacyPrompt,imageInstruction,format};
