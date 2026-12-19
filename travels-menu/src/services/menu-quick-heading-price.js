"use strict";
const {FactOutput: QuickOutput} = require("./menu-quick-intro-diagnostic");
const {hasSchedule} = require("./menu-quick-stream");
const {price, codeFor} = require("./menu-printed-price");
const C = require("./v15-contract");

// Only an independently delimited, per-unit price is a group rate. The existing
// money parser must consume the entire expression, including any tax pair.
const leadingUnit = /^(?:(?:一|1)\s*(?:串|本|份|件|個|个|皿|枚)|每(?:串|份|件|个|個)|(?:per|each)\s+(?:skewer|serving|portion|piece|slice)\b)/iu;
const trailingUnit = /(?:\beach|\bper\s+(?:skewer|serving|portion|piece|slice))$/iu;
const moneyMark = /\p{Sc}|円|日元|人民币|人民幣|英镑|英鎊|(?:JPY|GBP|CNY|RMB|EUR|USD)(?![a-z])/iu;
const alternatives = /\s*[（(]([\p{L}\p{M}]+(?:\s*[・／/]\s*[\p{L}\p{M}]+)+)[）)]\s*$/u;
// Free text is not a choice declaration. Strip a list from a price only
// when every complete label independently identifies a culinary flavour.
const flavours = new Set([
  "salt","sauce","mild","spicy","sweet","sour","salty","smoky",
  "塩","塩味","たれ","タレ","醤油","味噌","甘口","辛口",
  "盐","鹽","盐味","鹽味","酱汁","醬汁","酱油","醬油","甜味","辣味","微辣"
]);
function flavourList(note) {
  return note.normalize("NFKC").toLowerCase().split(/[・/]/u).every(label=>flavours.has(label.trim()));
}
const separator = /\s*[|｜:：·•—]\s*|\s+/gu;
const economic = /\p{Sc}|\p{N}|円|税|稅|[+%％~～]|\b(?:from|starting|only|extra|plus|except|minimum|members?|surcharge|discount|after|before|over|under)\b|限定|追加|以上|以下|起价|起價|起步|から/iu;
function* headingClauses(label) {
  if (typeof label !== "string" || label.length > 512 || !moneyMark.test(label)) return;
  const note = alternatives.exec(label);
  if (note && !flavourList(note[1])) return;
  const line = (note ? label.slice(0,note.index) : label).trim();
  for (const boundary of line.matchAll(separator)) {
    const title = line.slice(0,boundary.index).trim();
    const raw = line.slice(boundary.index + boundary[0].length).trim();
    if (!title || /[()（）]/u.test(title) || economic.test(title) || !moneyMark.test(raw)) continue;
    // Without punctuation, cutting after an arbitrary multi-word prefix
    // could detach a price condition in an unfamiliar language.
    if (!boundary[0].trim() && /\s/u.test(title)) continue;
    const normalized = raw.normalize("NFKC");
    if (!leadingUnit.test(normalized) && !trailingUnit.test(normalized)) continue;
    yield {title,raw,note:note?.[1] ?? null};
  }
}
function parts(label, currency) {
  for (const clause of headingClauses(label)) {
    const amount = price(clause.raw,currency);
    if (amount.kind === "fixed" && amount.printed_currency) return {...clause,amount};
  }
  return null;
}

function split(group, currency) {
  // The quick schema has one original name. Aliases and translated-only
  // strings are left to the normal identity and conflict checks.
  if (group.original_title != null || group.chinese_title != null) return null;
  const original = parts(group.name,currency);
  if (!original) return null;
  const zh = parts(group.zh,currency);
  if (typeof group.zh === "string" && (moneyMark.test(group.zh) || /\p{Nd}/u.test(group.zh))) {
    if (!zh || original.amount.amount !== zh.amount.amount ||
        original.amount.printed_currency !== zh.amount.printed_currency ||
        (zh.amount.tax_basis !== "unknown" && original.amount.tax_basis !== zh.amount.tax_basis))
      return null;
  }
  const noteOnly = !zh && typeof group.zh === "string" && alternatives.exec(group.zh);
  if (!zh && typeof group.zh === "string" && /[()（）]/u.test(group.zh) &&
      (!noteOnly || !flavourList(noteOnly[1]) || /[()（）]/u.test(group.zh.slice(0,noteOnly.index)))) return null;
  return {name:original.title, zh:zh?.title ?? (noteOnly ? group.zh.slice(0,noteOnly.index).trim() : group.zh),
    price_text:original.raw, note:original.note, note_zh:zh?.note ?? (noteOnly ? noteOnly[1] : null)};
}

class FactOutput extends QuickOutput {
  heading(root, gi, group) {
    const currency = codeFor(typeof root.currency === "string" ? root.currency : "",null);
    this.headingCache ??= new Map();
    const old = this.headingCache.get(gi);
    if (old && old.name === group.name && old.zh === group.zh && old.currency === currency &&
        old.original === group.original_title && old.chinese === group.chinese_title) return old.parsed;
    const parsed = split(group,currency);
    this.headingCache.set(gi,{name:group.name,zh:group.zh,currency,original:group.original_title,
      chinese:group.chinese_title,parsed});
    return parsed;
  }

  holdAmbiguousFooter(f, index, rows, groupOnly) {
    const path = ["footer",index];
    this.unassignedFooter(f,path);
    const blocked = {};
    if (f.price_text != null || hasSchedule(f)) blocked.price_text = {};
    if (f.choices != null) blocked.choices = {};
    if (!Object.keys(blocked).length) return;
    // A group-only restriction masks inherited prices, keeping individually
    // priced dishes and all unrelated sections outside its scope.
    const term = {owner:groupOnly ? "group" : "page",path,value:blocked};
    for (const row of rows) {
      const key = row.gi+"/"+row.j;
      if (!this.footerTerms.has(key)) this.footerTerms.set(key,[]);
      this.footerTerms.get(key).push(term);
      this.earlyFooterRows.add(key);
    }
  }

  applyFooters(root, footers, emit) {
    if (!Array.isArray(footers) || !footers.slice(this.footerCount).some(f=>f?.targets?.group))
      return super.applyFooters(root,footers,emit);

    const rawNames = new Map(this.rowsForFooter.map(row=>[row.gi,row.anchor.group]));
    const byTitle = new Map(), possibleTitles = new Map();
    for (const [gi,g] of root.groups.entries()) {
      // Include empty groups, which have no row in the footer index.
      const raw = rawNames.has(gi) ? rawNames.get(gi) : g.name?.original ?? g.name?.text ?? g.name ?? g.original_title;
      if (typeof raw === "string") rawNames.set(gi,raw.trim());
      const splitName = this.heading(root,gi,g)?.name;
      // A possible section name can rule out uniqueness before the page
      // declares its currency. It never authorizes a price or a footer owner.
      if (!splitName) {
        for (const {title} of headingClauses(g.name)) {
          if (!possibleTitles.has(title)) possibleTitles.set(title,new Set());
          possibleTitles.get(title).add(gi);
        }
      }
      for (const label of [rawNames.get(gi),splitName]) {
        if (!label) continue;
        if (!byTitle.has(label)) byTitle.set(label,new Set());
        byTitle.get(label).add(gi);
      }
    }
    return this.sharedRevision(root,()=>{
      const resolved = footers.slice();
      for (let i=this.footerCount;i<footers.length;i++) {
        const f = footers[i], target = f?.targets?.group;
        const verified = byTitle.get(target);
        if (!verified) continue;
        const tentative = possibleTitles.get(target);
        const groups = tentative ? new Set([...verified,...tentative]) : verified;
        let gi;
        if (groups.size === 1) [gi] = groups;
        else {
          const rows = this.rowsForFooter.filter(row=>groups.has(row.gi));
          const selectors = Object.entries(f.targets).filter(([key])=>key !== "group");
          const compatible = rows.filter(row=>selectors.every(([key,value])=>
            row.anchor[key] == null || row.anchor[key] === value));
          if (!selectors.length || compatible.length !== 1 || !verified.has(compatible[0].gi) ||
              !selectors.every(([key,value])=>typeof value === "string" && compatible[0].anchor[key] === value)) {
            this.holdAmbiguousFooter(f,i,compatible.length ? compatible : rows,!selectors.length);
            resolved[i] = null;
            continue;
          }
          gi = compatible[0].gi;
        }
        const raw = rawNames.get(gi);
        if (raw && raw !== target) resolved[i] = {...f,targets:{...f.targets,group:raw}};
      }
      return super.applyFooters(root,resolved,emit);
    });
  }

  render(root, gi, group, j, dish, closed, footer = [], newRow = false) {
    const parsed = this.heading(root,gi,group);
    if (!parsed) return super.render(root,gi,group,j,dish,closed,footer,newRow);
    // Use the ordinary group pricing level. Individual prices, unreadable
    // terms, tables and footer disputes still take their usual precedence.
    const term = {owner:"group",path:["groups",gi,"name"],
      value:{price_text:parsed.price_text,note:parsed.note,note_zh:parsed.note_zh}};
    // A preceding footnote may quote the complete heading. Hold provisional
    // prices for that target just as for a footnote quoting the clean name.
    if (!this.rowsForFooter && Array.isArray(root.footer) && root.footer.some(f=>f?.targets?.group === group.name))
      root = {...root,footer:root.footer.map(f=>f?.targets?.group === group.name
        ? {...f,targets:{...f.targets,group:parsed.name}} : f)};
    return super.render(root,gi,{...group,name:parsed.name,zh:parsed.zh},j,dish,closed,[...footer,term],newRow);
  }

  patch(changes, seq) {
    // The derived term is not a new model field. Bind its receipt to the
    // source name before hashing the projection, including on partial streams.
    for (const [index,e] of changes.evidence.entries()) {
      const path = e.source_path;
      if (path.length !== 4 || path[0] !== "groups" || path[2] !== "name" ||
          !["note","price_text"].includes(path[3])) continue;
      const actual = path.slice(0,3);
      const id = C.hash(["menu-print-evidence-v5",this.ctx.call_id,actual,e.kind,e.original,e.chinese,null]);
      this.headingRefs ??= new Map();
      this.headingRefs.set(e.evidence_id,id);
      const evidence = {...e,source_path:actual,evidence_id:id};
      changes.evidence[index] = evidence;
      this.evidence.set(id,evidence);
    }
    if (this.headingRefs?.size) {
      const remap = ids => ids.map(id=>this.headingRefs.get(id) ?? id);
      for (const item of changes.items) {
        item.ordering = {...item.ordering,combinations:item.ordering.combinations.map(c=>({...c,
          price_evidence_ids:remap(c.price_evidence_ids),evidence_ids:remap(c.evidence_ids)}))};
      }
      for (const issue of changes.issues) if (issue.resolution)
        issue.resolution = {...issue.resolution,evidence_ids:remap(issue.resolution.evidence_ids)};
    }
    super.patch(changes,seq);
  }
}
module.exports = {FactOutput};
