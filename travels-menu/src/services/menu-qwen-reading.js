"use strict";

// Constrain only the reading format. IDs, payable prices, combinations and
// whether the whole image is trustworthy are still determined by the service.
const string = {type:"string"};
const maybeText = {anyOf:[string,{type:"null"}]};
const list = items => ({type:"array",items});
const object = (properties,required=[]) => ({type:"object",properties,required});
const label = object({text:string,zh:maybeText},["text"]);
const options = list(object({text:string,zh:maybeText,available:{type:"boolean"}},["text"]));
const axis = object({choice:string,alternatives:options,note:maybeText,note_zh:maybeText,available:{type:"boolean"}},["alternatives"]);
const choices = list({anyOf:[options,axis]});
const row = object({text:string,zh:maybeText,cells:list(object({column:string,price_text:maybeText,note:maybeText,note_zh:maybeText},["column"]))},["text","cells"]);
const common = {note:maybeText,note_zh:maybeText,price_text:maybeText,choices};
const size = object({text:string,zh:maybeText,...common},["text"]);
const dish = object({name:string,zh:maybeText,intro:maybeText,...common,sizes:list(size),rows:list(row),
  serving:maybeText,mark:maybeText,at:maybeText},["name","zh","intro"]);
const group = object({name:maybeText,zh:maybeText,...common,before:list(object(common)),
  after:list(object(common)),at:maybeText,dishes:list(dish)},["dishes"]);
const schema = object({title:object({text:string,zh:maybeText},["text"]),currency:maybeText,groups:list(group),
  page_before:list(object(common)),footer:list(object({...common,printed:maybeText,targets:object({mark:string,name:string,group:string,at:string})}))},["groups"]);
const format = {type:"json_schema",json_schema:{name:"printed_menu",strict:true,schema}};

const prompt = [
  "Read the photographed menu for a traveller. Follow its columns, panels and reading direction. Return JSON with title:{text,zh}, currency when evident, and groups containing dishes in printed order. Each independently printed listing is a dish, including repeated names in separate positions with different notes. Within a panel distinguish its heading, the listings beside or beneath it, and the terms that apply across them.",
  "For each group and dish use {\"name\":\"printed name\",\"zh\":\"Simplified Chinese translation of that name alone\"}. Keep neighbouring dish names, price units, prices, choices and service notes out of both heading fields. Keep each printed note and its translation together in note and note_zh at the same scope. A price label or a serving unit is not a dish. For each recognisable dish write intro, a brief useful Chinese explanation of the dish beyond its name. Typical culinary knowledge is welcome; distinguish it from facts about this restaurant. Use null for an unavailable translation or explanation.",
  "Copy each printed price expression once, in full, into price_text, including the unit, currency, tax wording, parentheses and conditions. Use the layout to locate its scope: a heading or panel price belongs on the group even if the first listing is nearest; a price printed for one dish stays with that dish. Keep exceptions local. For separately priced sizes use sizes with text, zh and price_text; retain row and column labels in price tables. Do not calculate a new price.",
  "When the diner can choose, put the printed alternatives in choices even if they share a price or have no heading. Record a choice shared by the listings once on their group; put a choice specific to a dish on that dish. Use one list per independent choice: {\"choices\":[[{\"text\":\"first printed option\",\"zh\":\"translation\"},{\"text\":\"second printed option\",\"zh\":\"translation\"}]]}. If a choice has a printed heading, keep its printed wording in choice, with its alternatives. Keep compound options and printed surcharges intact. Fixed ingredients, serving information, refill conditions and lists of unclear meaning or scope stay in notes.",
  "For a distant printed term use footer with its printed anchor (mark, name, group or at) in targets. Omit unreadable facts. The server assigns identities and builds order combinations.",
].join("\n\n");
const imageInstruction = "Read all listings in this image in printed order. Return one JSON menu object. For each recognisable dish write name (print), zh (translation of the name alone), and intro (one useful Chinese sentence) together, followed by that listing's optional price, notes or choices. Distinguish a separately printed preparation from a choice offered on one listing. Put each heading's service terms and their translation together under that heading.";
module.exports = {prompt, imageInstruction, format};
