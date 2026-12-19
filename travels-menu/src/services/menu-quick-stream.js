"use strict";
// Versioned from the frozen fact reader. A Flash schedule is price evidence
// at group and footer scope as well as at dish scope.
const {JSONParser, TokenType} = require("@streamparser/json");
const C = require("./v15-contract");
const M = require("./menu-contract");
const P = require("./menu-projection-v5");
const {text, terms, listParts, presentPriceRows} = require("./menu-fact-ordering-live");
const {makeOrdering, alternatives} = require("./menu-fact-light-choices");
const {codeFor, denomination, price} = require("./menu-printed-price");

const {vocabulary} = require("./menu-fact-contract");
function collectCurrencies(changes, previous, printedMenuCurrency) {
  const values = new Map((previous?.data.currency_evidence ?? []).map(e => [e.code, e]));
  const raw = text(printedMenuCurrency,64), code = codeFor(raw ?? "",null);
  if (code) values.set(code,{code,raw_text:raw});
  for (const e of changes.evidence) {
    if (e.kind !== "price") continue;
    const found = denomination(e.original);
    if (found && !values.has(found.code)) values.set(found.code,found);
  }
  const updated = [...values.values()];
  if (!P.same(updated,previous?.data.currency_evidence ?? [])) changes.currency_evidence = updated;
}

function economicQualifier(key, known) {
  return !known.includes(key) &&
      /price|amount|tax|currenc|condition|unless|minimum|maximum|limit|qualif|scope|except|surcharge|eligible|require|applies|add.?on|discount/i.test(key);
}
function scoped(value, path, owner) {
  const node = terms(value, path);
  const kind = path[0] === "footer" ? "footer" : owner === "page" ? "local" : owner;
  const known = vocabulary[kind] ?? [];
  const qualifier = Object.keys(node.value).some(key => economicQualifier(key, known));
  // Never strip an unrecognised economic qualifier and then charge the remainder.
  return {
    ...node,
    owner,
    value: qualifier ? {...node.value, price_text: {}, ...(node.value.choices ? {choices: {}} : {})} :
                       node.value
  };
}
function nodes(value, path, owner) {
  const node = scoped(value, path, owner);
  return [
    node, ...["before", "after"].flatMap(k => listParts(node, k).map(n => scoped(n.value, n.path, owner)))
  ];
}
// Only explicit name slots can establish identity. Keep the path of the actual
// printed value for receipts; translations and descriptions are never fallbacks.
function printedName(row, kind) {
  const alias = kind === "group" ? "original_title" : "original_name";
  const translatedAlias = kind === "group" ? "chinese_title" : "chinese_name";
  const originals = [], translations = [row?.zh, row?.[translatedAlias]];
  const name = row?.name;
  if (name != null && typeof name === "object" && !Array.isArray(name)) {
    for (const key of ["text", "original"]) {
      if (Object.hasOwn(name, key)) originals.push({value:name[key], path:["name", key]});
    }
    translations.push(name.zh, name.chinese);
    if (!originals.length) return {reason:"NAME_OBJECT_UNREADABLE"};
  } else if (name != null) {
    originals.push({value:name, path:["name"]});
  }
  if (row?.[alias] != null) originals.push({value:row[alias], path:[alias]});
  if (!originals.length) return {reason:"NAME_MISSING"};
  for (const source of originals) {
    if (typeof source.value !== "string") return {reason:"NAME_TYPE"};
    source.value = text(source.value, 512);
    if (!source.value) return {reason:"NAME_INVALID_TEXT"};
  }
  const first = originals[0];
  if (originals.some(s => s.value !== first.value)) return {reason:"NAME_CONFLICT"};
  const usable = new Set(translations.map(v => text(v, 512)).filter(Boolean));
  return {original:first.value, path:first.path, chinese:usable.size === 1 ? [...usable][0] : null};
}
// These are display facts, independent of the printed identity used on retry.
function displayNotes(node) {
  const notes = [];
  function append(original, chinese, path, scope) {
    original = text(original);
    chinese = text(chinese);
    if (original || chinese) notes.push({original,chinese,path,scope});
  }
  function choiceNotes(value, path, scope) {
    for (const [i,choice] of (Array.isArray(value.choices) ? value.choices : []).entries())
      append(choice?.note,choice?.note_zh,[...path,"choices",i,"note"],scope);
  }
  const v = node.value;
  append(v.note,v.note_zh,[...node.path,"note"]);
  append(v.serving,null,[...node.path,"serving"]);
  choiceNotes(v,node.path);
  for (const size of listParts(node,"sizes")) {
    const original = text(size.value.text,512);
    if (!original) continue;
    const scope = {original,chinese:text(size.value.zh,512)};
    append(size.value.note,size.value.note_zh,[...size.path,"note"],scope);
    choiceNotes(size.value,size.path,scope);
  }
  for (const row of listParts(node,"rows")) {
    const label = text(row.value.text,512);
    if (!label) continue;
    for (const cell of listParts(row,"cells")) {
      const column = text(cell.value.column,512);
      if (column) append(cell.value.note,cell.value.note_zh,[...cell.path,"note"],{
        original:label+" / "+column, chinese:[text(row.value.zh,512) ?? label,column].join(" / ")
      });
    }
  }
  return notes;
}
function noteValues(notes, key) {
  const values = notes.filter(n=>n[key]).map(n =>
    n.scope ? [n.scope[key] ?? n.scope.original,n[key]].join(" — ") : n[key]);
  return [...new Set(values)];
}
function menuTitle(value) {
  const original = text(value?.text, 512);
  return original ? {original, chinese:text(value.zh, 512), state:"known",
    original_description:null, chinese_description:null} : null;
}
function matches(target, row, group) {
  if (!target || typeof target !== "object" || !Object.keys(target).length) return false;
  const observed = {name: printedName(row, "dish").original, at: row.at, mark: row.mark, group: printedName(group, "group").original};
  return Object.entries(target).every(
      ([k, v]) => text(v) !== null && Object.hasOwn(observed, k) && observed[k] === v);
}

function observedTarget(row) {
  return {group:printedName(row.g, "group").original, name:printedName(row.d, "dish").original,
    at:text(row.d?.at), mark:text(row.d?.mark)};
}
// Missing print cannot rule a dish out. Once the index closes, narrow to the
// strongest observed anchors before withdrawing a previously usable price.
function possibleRows(rows, target) {
  let candidates = rows;
  for (const key of ["group","name","at","mark"]) {
    const value = text(target?.[key]);
    if (!value) continue;
    const compatible = candidates.filter(row => !row.anchor[key] || row.anchor[key] === value);
    if (compatible.length || key === "mark") candidates = compatible;
  }
  return candidates;
}
function hasSchedule(value) {
  return [value?.sizes,value?.rows].some(v => v != null && (!Array.isArray(v) || v.length > 0));
}
function hasPrice(value) {
  return value?.price_text != null || hasSchedule(value);
}
function pendingTerms(footer, row) {
  if (!Array.isArray(footer)) return {};
  const hold = {};
  for (const f of footer) {
    if (!f || Object.entries(row.anchor).some(([key, value]) =>
        value && text(f.targets?.[key]) && value !== text(f.targets[key]))) continue;
    const groupOnly = text(f.targets?.group) && Object.keys(f.targets).length === 1;
    if (hasPrice(f) && !(groupOnly && hasPrice(row.d))) hold.price = true;
    if (f.choices != null) hold.choices = true;
  }
  return hold;
}

class FactOutput {
  constructor(ctx, baseline, allocate) {
    this.ctx = ctx;
    this.allocate = allocate;
    this.v3 = true;
    this.v5 = true;
    this.bytes = 0;
    this.events = [];
    this.projection = baseline?.projection_v5 ?? null;
    this.retry = this.projection;
    this.retryEvidence = new Map((this.retry?.data.evidence ?? []).map(e=>[e.evidence_id,e]));
    this.groupIDs = new Map();
    this.dishIDs = new Map();
    this.evidence = new Map();
    this.root = null;
    this.rowsForFooter = null;
    this.footerTerms = new Map();
    this.footerCount = 0;
    this.earlyFooterRows = new Set();
    this.batch = null;
    this.qualifiedGroups = new Set();
    this.openGroupSchedules = new Set();
    this.meta = {};
    this.partial = false;
    this.parser = new JSONParser({keepStack: true});
    const scopes = [];
    this.parser.onToken = ({token, value}) => {
      const last = scopes.at(-1);
      if (token === TokenType.STRING && last?.expectKey) {
        if (last.keys.has(value) || ["__proto__", "prototype", "constructor"].includes(value))
          C.fail("DUPLICATE_JSON_KEY", 422);
        last.keys.add(value);
        last.expectKey = false;
      }
      if (token === TokenType.LEFT_BRACE || token === TokenType.LEFT_BRACKET) {
        if (scopes.length >= 96) C.fail("INVALID_MODEL_JSON", 422);
        scopes.push({
          object: token === TokenType.LEFT_BRACE,
          expectKey: token === TokenType.LEFT_BRACE,
          keys: new Set()
        });
      } else if (token === TokenType.RIGHT_BRACE || token === TokenType.RIGHT_BRACKET)
        scopes.pop();
      else if (token === TokenType.COMMA && last?.object)
        last.expectKey = true;
    };
    this.parser.onValue = ({value, key, stack, parent}) => {
      if (!stack.length) {
        this.root = value;
        // Page-wide references can now be resolved, even if transport EOF is delayed.
        if (!this.retry && this.hasGroups(value)) this.refine(value, true);
      }
      if (!this.retry && stack.length === 1 && key === "groups" && this.hasGroups(parent)) {
        this.indexFooterRows(parent);
        this.applyFooters(parent, parent.footer, true);
      }
      if (!this.retry && this.rowsForFooter && stack.length === 2 && stack[1].key === "footer" && Number.isInteger(key))
        this.applyFooters(stack[1].value, parent, true);
      if (!this.retry && this.rowsForFooter && stack.length === 1 && (key === "currency" || key === "page_before"))
        this.sharedRevision(parent, () => {
          for (const row of this.rowsForFooter) this.renderFooterRow(parent, row);
        });
      // A first option cannot certify a single payable price for a table that
      // is still open. Withdraw the group fallback once, then revise all
      // applicable rows together when the complete schedule arrives.
      if (!this.retry && stack[1]?.key === "groups" && ["sizes","rows"].includes(stack[3]?.key)) {
        const g = stack[3].value;
        const groupIndex = stack[2].key;
        if (!this.openGroupSchedules.has(groupIndex) && Array.isArray(g.dishes)) {
          this.openGroupSchedules.add(groupIndex);
          this.sharedRevision(stack[1].value, () => {
            for (const [j,dish] of g.dishes.entries()) this.render(stack[1].value,groupIndex,g,j,dish,false);
          });
        }
      }
      if (!this.retry && stack.length === 3 && stack[1].key === "groups" && key !== "dishes") {
        const gi = stack[2].key;
        const schedule = key === "sizes" || key === "rows";
        if (schedule) this.openGroupSchedules.delete(gi);
        const qualifier = economicQualifier(key, vocabulary.group);
        const relevant = schedule || vocabulary.group.includes(key) || ["original_title", "chinese_title"].includes(key) ||
            (qualifier && !this.qualifiedGroups.has(gi));
        if (qualifier) this.qualifiedGroups.add(gi);
        if (relevant && Array.isArray(parent.dishes))
          this.sharedRevision(stack[1].value, () => {
            for (const [j, dish] of parent.dishes.entries())
              this.render(stack[1].value, gi, parent, j, dish, false);
          });
      }
      if (!this.retry && stack.length === 1 && key === "currency") {
        const changes = P.arrays();
        collectCurrencies(changes, this.projection, value);
        if (changes.currency_evidence) this.patch(changes, this.allocate());
      }
      if (!this.retry && stack.length === 1 && key === "title") {
        const title = menuTitle(value);
        if (title) this.patch({...P.arrays(), menu_title:title}, this.allocate());
      }
      if (!this.retry && stack.length === 4 && stack[1].key === "groups" && stack[3].key === "dishes" &&
          Number.isInteger(key)) {
        this.render(stack[1].value, stack[2].key, stack[3].value, key, value, false, [], true);
      }
    };
  }
  accountDelta(s) {
    this.bytes += Buffer.byteLength(s);
    if (this.bytes > 2 * 1024 * 1024) C.fail("OUTPUT_LIMIT", 422);
  }
  write(s) {
    this.accountDelta(s);
    try {
      this.parser.write(s);
    } catch (e) {
      if (e.error_code) throw e;
      C.fail("INVALID_MODEL_JSON", 422);
    }
    return this.drain();
  }
  drain() {
    const a = this.events;
    this.events = [];
    return a;
  }
  sharedRevision(root, work) {
    if (this.batch) return work();
    const seq = this.allocate();
    const batch = {seq, groups:new Map(), items:new Map(), evidence:new Map(), issues:new Map()};
    this.batch = batch;
    try { work(); } finally { this.batch = null; }
    const changes = P.arrays();
    for (const key of Object.keys(changes)) changes[key] = [...batch[key].values()];
    collectCurrencies(changes, this.projection, root?.currency);
    if (Object.values(changes).some(values => values.length)) this.patch(changes, seq);
  }
  patch(changes, seq) {
    if (this.batch) {
      for (const [key, id] of Object.entries(P.keys))
        for (const entry of changes[key]) this.batch[key].set(entry[id], entry);
      return;
    }
    if (this.projection && !Object.values(changes).some(x => !Array.isArray(x) || x.length)) return;
    const old = this.projection;
    let next;
    try {
      if (this.partial || Buffer.byteLength(C.canonical(changes)) + 1024 > M.MENU_BYTES)
        C.fail("PAYLOAD_TOO_LARGE", 413);
      next = P.next(this.ctx, old, changes, seq, true);
    } catch (error) {
      if (error.error_code !== "PAYLOAD_TOO_LARGE") throw error;
      const safe = P.arrays(), origin = P.origin(this.ctx, seq);
      const mark = (field, item, ids) => {
        const target = {
          group_id: item?.group_id ?? null,
          dish_id: item?.dish_id ?? null,
          field,
          affected_combination_ids: ids,
          source_path: item?.source_path ?? []
        };
        safe.issues.push({
          issue_id: P.capacityIssueID(origin, target),
          origin,
          target,
          reason_code: field === "stream" ? "MENU_CAPACITY_FULL" : "UNREADABLE_OBJECT",
          resolution: null
        });
      };
      if (!this.partial) mark("stream", null, null);
      this.partial = true;
      for (const item of changes.items) {
        const prior = old?.data.items.find(i => i.dish_id === item.dish_id);
        if (!prior) continue;
        const replacement = new Map(item.ordering.combinations.map(c => [c.combination_id, c]));
        const disable = [], unprice = [];
        for (const c of prior.ordering.combinations.filter(c => c.available)) {
          const n = replacement.get(c.combination_id);
          if (!n?.available)
            disable.push(c.combination_id);
          else if (
              c.price_status === "confirmed" &&
              (n.price_status !== "confirmed" || n.original_price.amount !== c.original_price.amount ||
               n.original_price.printed_currency !== c.original_price.printed_currency))
            unprice.push(c.combination_id);
        }
        if (disable.length) {
          mark("option_groups", prior, disable);
          // When the bounded fallback removes the last selectable variant, certify
          // ordering by the printed name even if the larger replacement cannot fit.
          if (disable.length === prior.ordering.combinations.filter(c => c.available).length &&
              !old.data.evidence.some(e => e.owner.dish_id === prior.dish_id && e.source_path.at(-1) === "order_by_name")) {
            const path = [...prior.source_path, "order_by_name"];
            safe.evidence.push({
              evidence_id: C.hash(["menu-print-evidence-v5", this.ctx.call_id, path, "other", prior.original_name, null, null]),
              origin, source_path: path, kind: "other", original: prior.original_name, chinese: null,
              owner: {kind: "dish", group_id: prior.group_id, dish_id: prior.dish_id, combination_ids: null}
            });
          }
        }
        if (unprice.length) mark("price_facts", prior, unprice);
      }
      if (!safe.issues.length) return;
      changes = safe;
      next = P.next(this.ctx, old, changes, seq);
    }
    this.events.push({
      type: "projection.patch",
      event_seq: seq,
      revision: next.revision,
      previous_digest: old?.digest ?? null,
      digest: next.digest,
      changes
    });
    this.projection = next;
  }
  render(root, gi, g, j, d, closed, footer = [], newRow = false) {
    const seq = this.batch?.seq ?? this.allocate(), ctx = this.ctx, origin = P.origin(ctx, seq);
    const pos = {call_id: ctx.call_id, event_seq: seq}, gp = ["groups", gi], dp = [...gp, "dishes", j];
    const heading = printedName(g, "group");
    let group = this.groupIDs.get(gi);
    if (!group) {
      const hist = this.retry?.data.groups.filter(
                       x => P.same(x.source_path, gp) && x.original_title === (heading.original ?? null)) ??
          [];
      if (!hist.length && this.retry?.data.groups.some(x => P.same(x.source_path, gp) ||
          ((heading.original ?? null) && x.original_title === heading.original))) {
        // The new order does not prove that a different page position is a new group.
        if (!this.groupIDs.has(gi)) {
          const target = {group_id:null, dish_id:null, field:"section", affected_combination_ids:null, source_path:gp};
          const changes = P.arrays();
          changes.issues.push({issue_id:C.hash(["menu-fact-issue-v5",ctx.call_id,target]), origin, target,
            reason_code:"INVALID_VALUE",resolution:null});
          this.patch(changes,seq);
          this.groupIDs.set(gi,null);
        }
        return;
      }
      group = hist.length === 1 ? hist[0] : {
        group_id: M.groupID(ctx.image_id, ctx.preset_id, ctx.result_generation_id, pos),
        origin: pos,
        source_path: gp,
        order_key: gi
      };
      this.groupIDs.set(gi, group);
    }
    const groupID = group.group_id, changes = P.arrays();
    const shared = nodes(g, gp, "group");
    const groupFooters = footer.filter(n=>n.owner === "group");
    const labels = [...shared,...groupFooters].flatMap(n => Array.isArray(n.value.choices) ? n.value.choices : []);
    const commonChoices = labels.map(q => alternatives(q)).filter(Boolean);
    const bilingual = commonChoices.map(options => options.map(o => o.original).join(" / "));
    const translated = commonChoices.filter(options => options.every(o => o.chinese))
                           .map(options => options.map(o => o.chinese).join(" / "));
    const groupNotes = [...shared,...groupFooters].flatMap(displayNotes);
    const original_description = [...noteValues(groupNotes,"original"), ...bilingual].join(" · ") || null;
    const chinese_description = [...noteValues(groupNotes,"chinese"), ...translated].join(" · ") || null;
    const groupValue = {
      ...group,
      original_title: (heading.original ?? null),
      chinese_title: heading.chinese ?? group.chinese_title ?? null,
      original_description: original_description ?? group.original_description ?? null,
      chinese_description: chinese_description ?? group.chinese_description ?? null
    };
    if (!P.same(this.projection?.data.groups.find(x => x.group_id === groupID), groupValue))
      changes.groups.push(groupValue);
    let itemID = null;
    const key = gi + "/" + j;
    function owner(kind, path) {
      return {
        kind,
        group_id: kind === "page" ? null : groupID,
        dish_id: ["dish", "size"].includes(kind) ? itemID : null,
        combination_ids: null
      };
    }
    const evidence = (kind, path, domain, original, chinese, subvalues = null) => {
      const id = C.hash(["menu-print-evidence-v5", ctx.call_id, path, domain, original, chinese, subvalues]);
      if (!this.evidence.has(id)) {
        const v = {
          evidence_id: id,
          origin,
          source_path: path,
          owner: owner(kind, path),
          kind: domain,
          original,
          chinese
        };
        this.evidence.set(id, v);
        changes.evidence.push(v);
      }
      return id;
    };
    const issue = (field, affected = null) => {
      const target =
          {group_id: groupID, dish_id: itemID, field, affected_combination_ids: affected, source_path: dp};
      const issue_id = C.hash(["menu-fact-issue-v5", ctx.call_id, target]);
      if (!this.projection?.data.issues.some(i => i.issue_id === issue_id) &&
          !changes.issues.some(i => i.issue_id === issue_id))
        changes.issues.push({issue_id, target, reason_code: "INVALID_VALUE", origin, resolution: null});
    };
    for (const n of shared) {
      const path = [...n.path,"price_text"];
      const raw = text(n.value.price_text);
      if (n.value.price_text != null && !raw) {
        const target = {group_id:groupID,dish_id:null,field:"section_price",affected_combination_ids:null,source_path:path};
        const id = C.hash(["menu-fact-issue-v5",ctx.call_id,target]);
        if (!this.projection?.data.issues.some(i=>i.issue_id===id))
          changes.issues.push({issue_id:id,origin,target,reason_code:"INVALID_VALUE",resolution:null});
      } else if (closed && this.retry && raw && price(raw, codeFor(text(root?.currency,64) ?? "",null)).kind === "fixed") {
        for (const prior of this.projection.data.issues.filter(i => !i.resolution && i.target.field === "section_price" &&
            i.target.group_id === groupID && P.same(i.target.source_path,path))) {
          const ref = evidence("group",path,"price",raw,null);
          changes.issues.push({...prior,resolution:{...origin,evidence_ids:[ref]}});
        }
      }
    }
    const label = printedName(d, "dish"), name = label.original;
    if (newRow) {
      this.progress?.candidate();
      if (!name) this.progress?.reject(gi, j, label.reason);
    }
    if (j !== null && !name) {
      issue("item");
    }
    if (name) {
      let record = this.dishIDs.get(key);
      if (!record && this.retry) {
        const sameName = this.retry.data.items.filter(
            x => x.group_id === groupID && x.original_name === name && x.original_spec_text === text(d.note));
        const at = sameName.filter(x => P.same(dp, x.source_path));
        if (sameName.length === 1 && at.length === 1)
          record = at[0];
        else if (sameName.length || this.retry.data.items.some(x => P.same(dp, x.source_path) ||
            x.original_name === name)) {
          issue("item");
          this.patch(changes, seq);
          return;
        }
      }
      if (!record)
        record = {
          dish_id: M.rowID({...ctx, event_seq: seq}),
          group_id: groupID,
          origin: pos,
          source_path: dp,
          order_key: this.projection?.data.items.length ?? 0
        };
      this.dishIDs.set(key, record);
      itemID = record.dish_id;
      const own = scoped(d, dp, "dish"),
            page = listParts(terms(root, []), "page_before").map(n => scoped(n.value, n.path, "page"));
      const knownCurrency = codeFor(text(root?.currency, 64) ?? "", null);
      const previous = this.projection?.data.items.find(x => x.dish_id === itemID);
      evidence("dish", [...dp, ...label.path], "identity", name, null);
      const dishNotes = [terms(d,dp),...footer.filter(n=>n.owner==="dish")].flatMap(displayNotes);
      for (const n of dishNotes) if (n.original) evidence(n.scope ? "size" : "dish", n.path, "note", n.original, n.chinese);
      for (const n of groupNotes) if (n.original) evidence("group", n.path, "note", n.original, n.chinese);
      const hold = this.rowsForFooter ? {} : pendingTerms(root?.footer, {d, anchor:observedTarget({d,g})});
      if (hold.price || hold.choices) this.earlyFooterRows.add(key);
      const priceLineage = new Map();
      const ordering = presentPriceRows(makeOrdering({
        priceLineage, hold,
        evidenceAt: id => this.evidence.get(id) ?? this.retryEvidence.get(id),
        dish: itemID,
        levels: [footer.filter(n => n.owner === "page"), [own, ...footer.filter(n => n.owner === "dish")],
                 [...shared, ...footer.filter(n => n.owner === "group")], page],
        currency: knownCurrency,
        confirmed: closed,
        issue,
        evidence,
        old: previous?.ordering,
        repairPrice: comboID => this.retry?.data.issues.some(i => !i.resolution && i.target.field === "price_facts" &&
            i.target.dish_id === itemID && (!i.target.affected_combination_ids || i.target.affected_combination_ids.includes(comboID))),
        retry: !!this.retry
      }));
      if (!ordering.combinations.some(c => c.available))
        evidence("dish", [...dp, "order_by_name"], "other", name, null);
      const item = {
        ...record,
        original_name: name,
        chinese_name: label.chinese ?? previous?.chinese_name ?? null,
        original_spec_text: text(d.note),
        chinese_spec_text: text(d.note) ? text(d.note_zh) : null,
        explanation: text(d.intro) ?? previous?.explanation ?? null,
        display_note: {original: noteValues(dishNotes,"original").join(" · ") || null,
                      chinese: noteValues(dishNotes,"chinese").join(" · ") || null},
        ordering
      };
      if (!P.same(previous, item)) changes.items.push(item);
      if (d.intro != null && !text(d.intro)) issue("explanation");
      if (this.retry && closed) {
        const repair = (problem, refs) => {
          if (refs.length) changes.issues.push({...problem, resolution: {...origin, evidence_ids: refs}});
        };
        for (const problem of this.retry.data.issues.filter(
                 i => !i.resolution && i.target.dish_id === itemID)) {
          const field = problem.target.field;
          if (field === "explanation" && text(d.intro))
            repair(problem, [evidence("dish", [...dp, "intro"], "other", text(d.intro), null)]);
          if (field === "option_groups" && ordering.option_groups.length &&
              ordering.combinations.some(c => c.available) &&
              !changes.issues.some(i => i.target.field === field))
            repair(
                problem,
                ordering.option_groups.flatMap(a => a.source_evidence_ids).filter(id => this.evidence.has(id)));
          if (field === "price_facts") {
            const targets = problem.target.affected_combination_ids;
            const affected = ordering.combinations.filter(c => c.available &&
                (!targets || targets.includes(priceLineage.get(c.combination_id))));
            const covered = new Set(affected.map(c => priceLineage.get(c.combination_id)));
            if (affected.length && (!targets || targets.every(id => covered.has(id))) &&
                affected.every(c => c.price_status === "confirmed"))
              repair(problem, [
                ...new Set(affected.flatMap(c => c.price_evidence_ids).filter(id => this.evidence.has(id)))
              ]);
          }
        }
      }
    }
    collectCurrencies(changes,this.projection,root?.currency);
    this.patch(changes, seq);
  }
  incomplete() {
    const seq = this.allocate(), origin = P.origin(this.ctx, seq), changes = P.arrays();
    const target =
        {group_id: null, dish_id: null, field: "stream", affected_combination_ids: null, source_path: []};
    changes.issues.push({
      issue_id: C.hash(["menu-stream-incomplete", this.ctx.call_id]),
      origin,
      target,
      reason_code: "INCOMPLETE_STREAM",
      resolution: null
    });
    this.patch(changes, seq);
  }
  hasGroups(root) {
    return root && typeof root === "object" && Array.isArray(root.groups) &&
        root.groups.every(group => group && Array.isArray(group.dishes));
  }
  indexFooterRows(root) {
    this.rowsForFooter = root.groups.flatMap((g, gi) => g.dishes.map((d, j) => ({d, g, gi, j, anchor:observedTarget({g,d})})));
  }
  renderFooterRow(root, {g, gi, d, j}) {
    this.render(root, gi, g, j, d, false, this.footerTerms.get(gi + "/" + j));
  }
  applyFooters(root, footers, emit) {
    if (!Array.isArray(footers) || (this.footerCount === footers.length && !this.earlyFooterRows.size)) return;
    this.sharedRevision(root, () => {
      const affectedKeys = new Set(this.earlyFooterRows);
      this.earlyFooterRows.clear();
      while (this.footerCount < footers.length) {
        const i = this.footerCount++, f = footers[i];
        const targets = this.rowsForFooter.filter(row => row.d && matches(f?.targets, row.d, row.g));
        const groupOnly = f?.targets && Object.keys(f.targets).length === 1 && text(f.targets.group) &&
            root.groups.filter(g => printedName(g, "group").original === f.targets.group).length === 1;
        const path = ["footer", i];
        let affected = targets, term;
        if (targets.length === 1 || groupOnly && targets.length) {
          term = scoped(f, path, groupOnly ? "group" : "dish");
        } else {
          if (!f || (!hasPrice(f) && f.choices == null)) continue;
          // Keep every intelligible printed selector; unrelated dishes retain their prices.
          affected = possibleRows(this.rowsForFooter, f.targets);
          this.unassignedFooter(f, path);
          const blocked = {};
          if (hasPrice(f)) blocked.price_text = {};
          if (f.choices != null) blocked.choices = {};
          term = scoped(blocked, path, "page");
        }
        for (const row of affected) {
          const k = row.gi + "/" + row.j;
          if (!this.footerTerms.has(k)) this.footerTerms.set(k, []);
          this.footerTerms.get(k).push(term);
          affectedKeys.add(k);
        }
      }
      if (emit) for (const row of this.rowsForFooter) {
        if (affectedKeys.has(row.gi + "/" + row.j)) this.renderFooterRow(root, row);
      }
    });
  }
  unassignedFooter(f, path) {
    const seq = this.batch?.seq ?? this.allocate(), origin = P.origin(this.ctx, seq), changes = P.arrays();
    const literal = text(f.printed ?? f.price_text ?? f.note);
    if (literal) changes.evidence.push({
      evidence_id: C.hash(["menu-print-unassigned", this.ctx.call_id, path, literal]), origin,
      source_path: path, owner: {kind:"page",group_id:null,dish_id:null,combination_ids:null},
      kind:"other", original:literal, chinese:null
    });
    for (const [key, field] of [["price_text","price_facts"], ["choices","option_groups"]]) {
      if (key === "price_text" ? !hasPrice(f) : f[key] == null) continue;
      const target = {group_id:null,dish_id:null,field,affected_combination_ids:null,source_path:path};
      changes.issues.push({issue_id:C.hash(["menu-print-unassigned",this.ctx.call_id,path,field]),
        origin,target,reason_code:"INVALID_VALUE",resolution:null});
    }
    this.patch(changes, seq);
  }
  refine(root, trusted) {
    if (!this.rowsForFooter) this.indexFooterRows(root);
    const renderRow = ({gi,g,j,d}) =>
      this.render(root, gi, g, j, d, trusted, this.footerTerms.get(gi + "/" + j), Boolean(this.retry));
    if (this.retry) {
      const byPath = new Set(this.retry.data.items.map(item => JSON.stringify(item.source_path)));
      this.sharedRevision(root, () => {
        this.applyFooters(root, root.footer, false);
        for (const row of this.rowsForFooter)
          if (byPath.has(JSON.stringify(["groups",row.gi,"dishes",row.j]))) renderRow(row);
      });
      for (const row of this.rowsForFooter)
        if (!byPath.has(JSON.stringify(["groups",row.gi,"dishes",row.j]))) renderRow(row);
    } else {
      this.applyFooters(root, root.footer, true);
      for (const row of this.rowsForFooter) renderRow(row);
    }
    for (const [gi,g] of root.groups.entries())
      if (!g.dishes.length) this.render(root, gi, g, null, null, trusted);
    const changes = P.arrays(), title = menuTitle(Object.hasOwn(root, "title") ? root.title : root.menu_title);
    for (const [gi, g] of root.groups.entries()) {
      const id = this.groupIDs.get(gi)?.group_id,
            previous = this.projection?.data.groups.find(v => v.group_id === id);
      if (!previous) continue;
      const items = this.projection.data.items.filter(i => i.group_id === id),
            sources = [...nodes(g, ["groups", gi], "group"),
                       ...(this.footerTerms.get(gi + "/0") ?? []).filter(n=>n.owner === "group")];
      const notes = sources.flatMap(displayNotes);
      const originalNotes = noteValues(notes,"original"), translatedNotes = noteValues(notes,"chinese");
      let hasPrintedChoices = false;
      for (const n of sources)
        for (const [index, q] of (Array.isArray(n.value.choices) ? n.value.choices : []).entries()) {
          const labels = alternatives(q);
          if (!labels) continue;
          hasPrintedChoices = true;
          const ref = C.hash(["axis", [...n.path, "choices", index]]);
          const applicable = items.flatMap(
              item => item.ordering.option_groups.filter(a => a.source_ref === ref).map(a => ({a, item})));
          if (!applicable.length ||
              applicable.some(
                  ({a, item}) =>
                      item.ordering.presentation.subtitle_option_group_ids.includes(a.option_group_id)))
            continue;
          originalNotes.push(labels.map(l => l.original).join(" / "));
          if (labels.every(l => l.chinese)) translatedNotes.push(labels.map(l => l.chinese).join(" / "));
        }
      if (hasPrintedChoices) {
        const group = {
          ...previous,
          original_description: originalNotes.join(" · ") || null,
          chinese_description: translatedNotes.join(" · ") || null
        };
        if (!P.same(previous, group)) changes.groups.push(group);
      }
    }
    if (title && !P.same(this.projection?.data.menu_title, title)) changes.menu_title = title;
    collectCurrencies(changes,this.projection,root.currency);
    const seq = this.allocate();
    if (trusted && this.retry) {
      const stream = this.retry.data.issues.filter(i => !i.resolution && i.target.field === "stream");
      if (stream.length &&
          this.retry.data.items.every(i => [...this.dishIDs.values()].some(v => v.dish_id === i.dish_id))) {
        const ids = [...this.evidence].filter(([, e]) => e.kind === "identity").map(([id]) => id);
        if (ids.length)
          for (const prior of stream)
            changes.issues.push({...prior, resolution: {...P.origin(this.ctx, seq), evidence_ids: ids}});
      }
    }
    this.patch(changes, seq);
  }
  finish(trusted) {
    let valid = true;
    try {
      if (!this.parser.isEnded) this.parser.end();
    } catch {
      valid = false;
    }
    valid = valid && this.hasGroups(this.root);
    if (valid && this.retry) this.refine(this.root, trusted);
    if (!valid || !trusted) this.incomplete();
    const p = this.projection,
          image_complete = !!(trusted && valid && p && !p.data.issues.some(i => !i.resolution));
    return {
      json_valid: !!valid,
      image_complete,
      returned_complete_count: this.dishIDs.size,
      events: this.drain(),
      context_frontier: p ? {revision: p.revision, digest: p.digest} : null
    };
  }
}
module.exports = {FactOutput, hasSchedule};
