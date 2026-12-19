"use strict";
const {FactOutput: PrintedMenu, hasSchedule} = require("./menu-quick-stream");
const {alternatives} = require("./menu-fact-light-choices");
const C = require("./v15-contract");
const P = require("./menu-projection-v5");
const {price,codeFor} = require("./menu-printed-price");
const {text} = require("./menu-fact-ordering-live");

const array = value => Array.isArray(value) ? value : [];
function withNotes(base, notes) {
  const seen = new Set((base ?? "").split(" · "));
  const parts = [base];
  for (const note of notes) if (note && !seen.has(note)) { parts.push(note); seen.add(note); }
  return parts.filter(Boolean).join(" · ") || null;
}

// Use printed variant prices as independent witnesses for a single payable
// amount. The existing ordering rules require agreement (including currency
// and tax); a missing or different price must mask a group flat rate.
function variants(value, path) {
  const lines = array(value?.sizes).map((s,i) => ({
    original:text(s?.text), chinese:text(s?.zh), raw:text(s?.price_text),
    note:text(s?.note), chineseNote:text(s?.note_zh), path:[...path,"sizes",i]
  }));
  for (const [i,row] of array(value?.rows).entries())
    for (const [j,cell] of array(row?.cells).entries()) {
      lines.push({original:[text(row?.text),text(cell?.column)].filter(Boolean).join(" / "),
        chinese:text(row?.zh) && [text(row.zh),text(cell?.column)].filter(Boolean).join(" / "),
        raw:text(cell?.price_text),note:text(cell?.note),chineseNote:text(cell?.note_zh),path:[...path,"rows",i,"cells",j]});
    }
  return lines;
}
function choiceNotes(value) {
  return array(value?.choices).flatMap(entry => {
    const options = alternatives(entry);
    if (!options) return [];
    return [{original:options.map(o=>o.original).join(" / "),
      chinese:options.every(o=>o.chinese) ? options.map(o=>o.chinese).join(" / ") : null}];
  });
}
function plain(value) {
  if (!value || typeof value !== "object") return value;
  const {sizes,rows,choices,...rest} = value;
  return rest;
}
function quickGroup(g) {
  const group = plain(g);
  for (const k of ["before","after"]) if (Array.isArray(group[k])) group[k] = group[k].map(plain);
  return group;
}

class FactOutput extends PrintedMenu {
  render(root,gi,g,j,d,closed,footer=[],newRow=false) {
    const gp = ["groups",gi], dp = [...gp,"dishes",j];
    const shared = [{value:g,path:gp},...["before","after"].flatMap(k =>
      array(g[k]).map((value,i)=>({value,path:[...gp,k,i]}))),...footer.filter(f=>f.owner==="group")];
    const own = [{value:d,path:dp},...footer.filter(f=>f.owner==="dish")];
    const scope = own.some(n => hasSchedule(n.value) || n.value?.price_text != null) ? own : shared;
    const ratesFor = nodes => nodes.flatMap(n=>variants(n.value,n.path).map(r=>({...r,owner:n.owner ?? (nodes===own ? "dish":"group")})));
    const currency = codeFor(text(root.currency,64) ?? "",null);
    function commonPrice(rates) {
      const values = rates.map(r=>price(r.raw,currency));
      return values.length>0 && values.every(p=>p.kind==="fixed" && p.amount===values[0].amount &&
        p.printed_currency===values[0].printed_currency && p.tax_basis===values[0].tax_basis);
    }
    const sharedRates = ratesFor(shared), rates = scope===own ? ratesFor(own) : sharedRates;
    const partialTable = scope===shared && this.openGroupSchedules.has(gi);
    const hasRates = partialTable || scope.some(n=>hasSchedule(n.value));
    const samePrice = !partialTable && commonPrice(rates);
    const choices = shared.flatMap(n=>choiceNotes(n.value));
    const notes = own.flatMap(n=>choiceNotes(n.value));
    function captions(rates, showPrice) {
      return rates.map(r=>{
        const label=(name,note)=>name && [name,showPrice && r.raw,note].filter(Boolean).join(" ");
        return {original:label(r.original,r.note),chinese:label(r.chinese,r.chineseNote)};
      });
    }
    if (!this.openGroupSchedules.has(gi) && commonPrice(sharedRates)) choices.push(...captions(sharedRates,false));
    if (scope===own || !samePrice) notes.push(...captions(rates,!samePrice));
    // Display-only data is joined after identity matching. It never changes
    // the printed dish name/note used to match an authenticated retry.
    this.quickGroupNotes ??= new Map();
    this.quickGroupNotes.set(gi,choices);
    this.quickDishNotes = notes;
    const dish = plain(d), group = quickGroup(g);
    const page = array(root.page_before).map(plain);
    const mappedFooter = footer.map(n=>({...n,value:plain(n.value)}));
    const ambiguousFooter = mappedFooter.some(n=>n.owner==="page" && n.value.price_text!=null);
    if (dish && hasRates && !ambiguousFooter) {
      // Several advertised rates are not a cart selection. Only a single,
      // unambiguous price can enter the cart automatically.
      if (samePrice) {
        for (const r of rates) mappedFooter.push({owner:r.owner,path:r.path,value:{price_text:r.raw}});
      } else {
        // No single price applies to an order by name. Mask every fallback for
        // this row, without marking correctly read alternatives as a failure.
        for (const value of [dish,group,...array(group.before),...array(group.after),...page,...mappedFooter.map(f=>f.value)])
          if (value) delete value.price_text;
        this.quickVariable = {rates, path:dp, key:gi+"/"+j};
      }
    }
    try {
      super.render({...root,page_before:page},gi,group,j,dish,closed,mappedFooter,newRow);
    } finally { this.quickDishNotes = []; this.quickVariable = null; }
  }
  patch(changes,seq) {
    for (const group of changes.groups) {
      const extras = this.quickGroupNotes?.get(group.order_key) ?? [];
      if (extras.length) {
        group.original_description = withNotes(group.original_description,extras.map(n=>n.original));
        group.chinese_description = withNotes(group.chinese_description,extras.map(n=>n.chinese));
      }
    }
    if (this.quickVariable && this.retry && !changes.items.length) {
      const prior = this.projection.data.items.find(i=>P.same(i.source_path,this.quickVariable.path));
      if (prior && this.dishIDs.get(this.quickVariable.key)?.dish_id === prior.dish_id && prior.ordering.combinations.some(c=>c.original_price.kind==="fixed")) changes.items.push({...prior});
    }
    for (const dish of changes.items) if (this.quickVariable && P.same(dish.source_path,this.quickVariable.path)) {
      const ids = [];
      for (const r of this.quickVariable.rates) {
        if (!r.raw) continue;
        const path = [...r.path,"price_text"], id=C.hash(["menu-print-evidence-v5",this.ctx.call_id,path,"price",r.raw,null,null]);
        ids.push(id);
        if (!this.evidence.has(id)) {
          const fromGroup = r.owner==="group";
          const e={evidence_id:id,origin:P.origin(this.ctx,seq),source_path:path,
            owner:{kind:fromGroup?"group":"size",group_id:dish.group_id,dish_id:fromGroup?null:dish.dish_id,combination_ids:null},
            kind:"price",original:r.raw,chinese:null};
          this.evidence.set(id,e); changes.evidence.push(e);
        }
      }
      const combinations=dish.ordering.combinations.map(c=>({...c,price_status:"unknown",
        original_price:{kind:"unknown",amount:null,printed_currency:null,raw_text:null,tax_basis:"unknown"},
        price_evidence_ids:ids,evidence_ids:ids}));
      dish.ordering={...dish.ordering,combinations};
    }
    for (const dish of changes.items) if (this.quickDishNotes?.length) {
      dish.display_note = {original:withNotes(dish.display_note.original,this.quickDishNotes.map(n=>n.original)),
        chinese:withNotes(dish.display_note.chinese,this.quickDishNotes.map(n=>n.chinese))};
    }
    super.patch(changes,seq);
  }
}
module.exports = {FactOutput};
