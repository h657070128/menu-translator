"use strict";
const {JSONParser, TokenType} = require("@streamparser/json");
const C = require("./v15-contract");
const M = require("./menu-contract");
const P = require("./menu-projection-v5");
const {text, terms, listParts, makeOrdering, alternatives} = require("./menu-fact-ordering");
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

function scoped(value, path, owner) {
  const node = terms(value, path);
  const kind = path[0] === "footer" ? "footer" : owner === "page" ? "local" : owner;
  const known = vocabulary[kind] ?? [];
  const qualifier =
      Object.keys(node.value)
          .some(
              k => !known.includes(k) &&
                  /price|amount|tax|currenc|condition|unless|minimum|maximum|limit|qualif|scope|except|surcharge|eligible|require|applies|add.?on|discount/i
                      .test(k));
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
    this.groupIDs = new Map();
    this.dishIDs = new Map();
    this.evidence = new Map();
    this.root = null;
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
    this.parser.onValue = ({value, key, stack}) => {
      if (!stack.length) this.root = value;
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
  patch(changes, seq) {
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
    const seq = this.allocate(), ctx = this.ctx, origin = P.origin(ctx, seq);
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
    const labels = shared.flatMap(n => Array.isArray(n.value.choices) ? n.value.choices : []);
    const commonChoices = labels.map(q => alternatives(q)).filter(Boolean);
    const bilingual = commonChoices.map(options => options.map(o => o.original).join(" / "));
    const translated = commonChoices.filter(options => options.every(o => o.chinese))
                           .map(options => options.map(o => o.chinese).join(" / "));
    const note = (ns, k) => ns.map(n => text(n.value[k])).filter(Boolean);
    const original_description = [...note(shared, "note"), ...bilingual].join(" · ") || null;
    const chinese_description = [...note(shared, "note_zh"), ...translated].join(" · ") || null;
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
      if (text(d.note)) evidence("dish", [...dp, "note"], "note", text(d.note), text(d.note_zh));
      for (const n of shared)
        if (text(n.value.note))
          evidence("group", [...n.path, "note"], "note", text(n.value.note), text(n.value.note_zh));
      const priceLineage = new Map();
      const ordering = makeOrdering({
        priceLineage,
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
      });
      if (!ordering.combinations.some(c => c.available))
        evidence("dish", [...dp, "order_by_name"], "other", name, null);
      const item = {
        ...record,
        original_name: name,
        chinese_name: label.chinese ?? previous?.chinese_name ?? null,
        original_spec_text: text(d.note),
        chinese_spec_text: text(d.note) ? text(d.note_zh) : null,
        explanation: text(d.intro) ?? previous?.explanation ?? null,
        display_note: {original: text(d.note), chinese: text(d.note) ? text(d.note_zh) : null},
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
  finish(trusted) {
    let valid = true;
    try {
      if (!this.parser.isEnded) this.parser.end();
    } catch {
      valid = false;
    }
    const root = this.root;
    valid = valid && root && typeof root === "object" && Array.isArray(root.groups) &&
        root.groups.every(g => g && Array.isArray(g.dishes));
    if (valid) {
      const feet = new Map(), rows = root.groups.flatMap((g, gi) => g.dishes.map((d, j) => ({d, g, gi, j})));
      const unresolved = [];
      for (const [i, f] of (Array.isArray(root.footer) ? root.footer : []).entries()) {
        const targets = rows.filter(x => x.d && matches(f?.targets, x.d, x.g));
        const groupOnly = f?.targets && Object.keys(f.targets).length === 1 && text(f.targets.group) &&
            root.groups.filter(g => printedName(g, "group").original === f.targets.group).length === 1;
        if (targets.length === 1 || groupOnly && targets.length) {
          for (const match of targets) {
            const k = match.gi + "/" + match.j;
            feet.set(k, [...(feet.get(k) ?? []), scoped(f, ["footer", i], groupOnly ? "group" : "dish")]);
          }
        } else if (f && (f.price_text != null || f.choices != null))
          unresolved.push({f, i});
      }
      for (const {f, i} of unresolved) {
        const literal = text(f.printed ?? f.price_text ?? f.note), seq = this.allocate(), changes = P.arrays(),
              origin = P.origin(this.ctx, seq);
        const path = ["footer", i], field = f.price_text != null ? "price_facts" : "option_groups";
        if (literal)
          changes.evidence.push({
            evidence_id: C.hash(["menu-print-unassigned", this.ctx.call_id, path, literal]),
            origin,
            source_path: path,
            owner: {kind: "page", group_id: null, dish_id: null, combination_ids: null},
            kind: "other",
            original: literal,
            chinese: null
          });
        const target =
            {group_id: null, dish_id: null, field, affected_combination_ids: null, source_path: path};
        changes.issues.push({
          issue_id: C.hash(["menu-print-unassigned", this.ctx.call_id, path, field]),
          origin,
          target,
          reason_code: "INVALID_VALUE",
          resolution: null
        });
        this.patch(changes, seq);
        const affected = rows.filter(x => !f.targets?.group || printedName(x.g, "group").original === f.targets.group);
        for (const row of affected.length ? affected : rows) {
          const k = row.gi + "/" + row.j;
          feet.set(k, [
            ...(feet.get(k) ?? []),
            scoped(f.price_text != null ? {price_text: {}} : {choices: {}}, path, "page")
          ]);
        }
      }
      for (const [gi, g] of root.groups.entries()) {
        if (!g.dishes.length) this.render(root, gi, g, null, null, trusted);
        for (const [j, d] of g.dishes.entries())
          this.render(root, gi, g, j, d, trusted, feet.get(gi + "/" + j), Boolean(this.retry));
      }
      const changes = P.arrays(), title = menuTitle(Object.hasOwn(root, "title") ? root.title : root.menu_title);
      for (const [gi, g] of root.groups.entries()) {
        const id = this.groupIDs.get(gi)?.group_id,
              previous = this.projection?.data.groups.find(v => v.group_id === id);
        if (!previous) continue;
        const items = this.projection.data.items.filter(i => i.group_id === id),
              sources = nodes(g, ["groups", gi], "group");
        const descriptions = k => sources.map(n => text(n.value[k])).filter(Boolean);
        const originalNotes = descriptions("note"), translatedNotes = descriptions("note_zh");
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
module.exports = {FactOutput};
