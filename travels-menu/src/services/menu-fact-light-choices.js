"use strict";
const {hash} = require("./v15-contract");
const ordering = require("./menu-fact-ordering-live");

// Named historical facts are read verbatim. A list describes one choice only at
// the printed scope where it occurs. Free text is never an input to this adapter.
function alternatives(entry, minimum = 2) {
  const values = Array.isArray(entry) ? entry : entry?.alternatives;
  if (!Array.isArray(values) || (entry.note != null && typeof entry.note !== "string")) return null;
  const labels = values.map(v => !v || typeof v !== "object" ? v : {text:v.text,zh:v.zh});
  return ordering.alternatives({choice:"choices",alternatives:labels},minimum);
}
// Read the labels first. Only fields with a defined role can authorize ordering.
// An unknown condition on one alternative cannot disqualify its siblings.
function access(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "allowed";
  for (const [key, v] of Object.entries(value)) {
    if (v == null || fields.includes(key) || (key === "reading" && typeof v === "string")) continue;
    if (key !== "available" || ![true,false,"true","false"].includes(v)) return "unresolved";
  }
  return value.available === false || value.available === "false" ? "unavailable" : "allowed";
}
const names = labels => labels.map(label => label.original);
const subset = (left, right) => left.every(name => right.includes(name));
const intersects = (left, right) => left.some(name => right.includes(name));

function makeOrdering(input) {
  const printed = new Map(), byAxis = new Map();
  // A restriction is an existing immutable source fact referenced by the
  // current ordering. Match the printed dimension and member, never a translation.
  const restrictions = new Map(), releaseProofs = new Map();
  const priorAxes = new Map((input.old?.option_groups ?? []).map(axis => [axis.source_ref,{
    heading:axis.original_label,names:axis.options.map(option=>option.original_label)
  }]));
  const keyFor = (path, name, reason) => JSON.stringify([path,name,reason]);
  for (const axis of input.old?.option_groups ?? []) for (const id of axis.source_evidence_ids) {
    const e = input.evidenceAt(id);
    if (e?.kind !== "other") continue;
    const path = e.source_path, slot = path.lastIndexOf("choices");
    if (slot < 0) continue;
    for (const scope of ["axis","member"]) for (const reason of ["unavailable","unresolved"]) {
      const tag = ["menu-choice-restriction",scope,reason];
      if (hash(["menu-print-evidence-v5",e.origin.call_id,path,"other",e.original,null,tag]) !== id) continue;
      const name = scope === "axis" ? null : e.original;
      const dimension = path.slice(0,slot+2);
      restrictions.set(keyFor(dimension,name,reason),{id,axis:axis.source_ref,path:dimension,name});
    }
  }
  function sameDimension(restriction, source, path, fact) {
    // A size-specific condition belongs to that size, even when another size
    // uses identically named options. Its containing size axis only carries the proof.
    if (restriction.path.includes("sizes") || path.includes("sizes"))
      return JSON.stringify(restriction.path) === JSON.stringify(path);
    if (restriction.axis === source) return true;
    const previous = byAxis.get(restriction.axis) ?? priorAxes.get(restriction.axis);
    if (!previous) return false;
    // Distinct printed headings identify independent dimensions. Without both
    // headings, overlapping originals do not prove a restriction has ended.
    if (previous.heading && fact.heading) return previous.heading === fact.heading;
    return intersects(previous.names,fact.names);
  }
  function restricted(owner, path, labelPath, name, scope, value, state, fact) {
    if (state === "allowed" && !restrictions.size) return false;
    const subject = scope === "axis" ? null : name;
    const key = keyFor(path,subject,"unavailable"), unknown = keyFor(path,subject,"unresolved");
    const sizeSlot = path.lastIndexOf("sizes");
    const axis = hash(["axis",sizeSlot < 0 ? path : path.slice(0,sizeSlot+1)]);
    if (state !== "allowed") {
      const id = input.evidence(owner,labelPath,"other",name,null,["menu-choice-restriction",scope,state]);
      restrictions.set(state === "unavailable" ? key : unknown,{id,axis,path,name:subject});
    } else if (restrictions.has(key) && (value?.available === true || value?.available === "true")) {
      const availability = scope === "axis" ? [...path,"available"] : [...labelPath.slice(0,-1),"available"];
      const id = input.evidence(owner,availability,"other",String(value.available),null);
      releaseProofs.set(id,axis);
      restrictions.delete(key);
    }
    return restrictions.has(key) || restrictions.has(unknown) ||
      [...restrictions.values()].some(r => r.name === subject && sameDimension(r,axis,path,fact));
  }
  const levels = input.levels.map(level => [...level]);
  function adapt(node, inherited) {
    if (!node.value || typeof node.value !== "object") return {node, axes: []};
    const axes = [];
    let value = node.value;
    if (Array.isArray(value.choices)) {
      const choices = value.choices.map((entry, index) => {
        const labels = alternatives(entry, 1);
        if (!labels) return entry; // The existing invalid-choice path retains the dish.
        const values = names(labels);
        const heading = Array.isArray(entry) ? null : ordering.text(entry.choice, 512);
        const sameHeading = heading && inherited.find(axis => axis.heading === heading);
        const related = inherited.filter(axis => intersects(values, axis.names));
        let title = sameHeading?.title ?? heading ?? hash(["unlabelled-choice", [...values].sort()]);
        if (!heading || related.some(axis => !axis.heading)) {
          // Without a shared printed heading, only a unique containing list of
          // original values proves that the nearer entry restricts that axis.
          if (related.length > 1 || (related.length && !subset(values, related[0].names))) return null;
          if (related.length) {
            if (sameHeading && sameHeading.title !== related[0].title) return null;
            title = related[0].title;
          } else if (!heading && (inherited.length || values.length === 1)) return null;
        }
        if (inherited.some(axis => axis.title === title && !axis.heading && !related.includes(axis))) return null;
        if (axes.some(axis => (!heading || !axis.heading) &&
            (axis.title === title || intersects(values, axis.names)))) return null;
        const axisAccess = access(entry, ["choice","alternatives","note","note_zh"]);
        const originals = Array.isArray(entry) ? entry : entry.alternatives;
        const path = [...node.path, "choices", index];
        const labelPath = i => [...path,...(Array.isArray(entry) ? [] : ["alternatives"]),i,
          ...(typeof originals[i] === "string" ? [] : ["text"])];
        const owner = node.owner ?? "size";
        const fact = {entry, labels, title, heading, names:values, path, allowed:new Set()};
        const axisBlocked = restricted(owner,path,labelPath(0),values[0],"axis",entry,axisAccess,fact);
        for (const [i,name] of values.entries()) {
          const memberAccess = access(originals[i], ["text","zh"]);
          if (axisAccess === "unresolved" || memberAccess === "unresolved") input.issue("option_groups");
          const blocked = restricted(owner,path,labelPath(i),name,"member",originals[i],memberAccess,fact);
          if (!axisBlocked && !blocked &&
              !inherited.some(a=>a.title===title && a.names.includes(name) && !a.allowed.has(name)))
            fact.allowed.add(name);
        }
        axes.push(fact);
        printed.set(JSON.stringify(path), fact);
        byAxis.set(hash(["axis", path]), fact);
        return {choice:title, alternatives:labels.map(l=>({text:l.original,zh:l.chinese}))};
      });
      value = {...value, choices};
    }
    if (Array.isArray(value.sizes)) {
      const parents = [...axes, ...inherited.filter(axis => !axes.some(a => a.title === axis.title))];
      value = {...value, sizes: value.sizes.map((size, index) => {
        if (!Array.isArray(size?.choices)) return size;
        return adapt({...node, owner:"size", value: size, path: [...node.path, "sizes", index]}, parents).node.value;
      })};
    }
    return {node: value === node.value ? node : {...node, value}, axes};
  }
  // Broader printed evidence first, without changing the price evaluator's
  // precedence (footer override, dish, group, page).
  let inherited = [];
  for (let rank = levels.length - 1; rank >= 0; --rank) {
    const adapted = levels[rank].map(node => adapt(node, inherited));
    const axes = adapted.flatMap(result => result.axes);
    for (const axis of axes) {
      for (const other of axes.filter(a=>a !== axis && a.title === axis.title))
        for (const name of other.names) if (!other.allowed.has(name)) axis.allowed.delete(name);
    }
    levels[rank] = adapted.map(({node, axes: here}, index) => {
      // Separate nearby clauses carry no evidence that two unnamed choices can
      // be ordered together. Explicit lists within one choices array do.
      const conflict = adapted.slice(0, index).some(other => other.axes.some(a =>
        here.some(b => a.title !== b.title && (!a.heading || !b.heading) &&
          ((!a.heading && !b.heading) || intersects(a.names, b.names)))));
      return conflict ? {...node, value: {...node.value, choices: [null]}} : node;
    });
    inherited = [...axes, ...inherited.filter(axis => !axes.some(a => a.title === axis.title))];
  }
  const sourceRefs = new Map();
  // The existing evaluator compares both source_ref and title. Align its private
  // comparison key only for an authenticated position with the exact same
  // original members. Keep retired combinations in old for saved selections.
  let old = input.old;
  if (old && byAxis.size) {
    const option_groups = old.option_groups.flatMap(axis => {
      const now = byAxis.get(axis.source_ref);
      if (!now) return [axis];
      // An unchanged printed heading at its original slot already identifies
      // the axis. Let the evaluator retain surviving members and retire the rest.
      if (now.heading && axis.original_label === now.heading) return [axis];
      const previous = axis.options.map(o => o.original_label);
      if (previous.length !== now.names.length || !subset(previous, now.names)) return [];
      return [{...axis, original_label: now.title}];
    });
    old = {...old, option_groups};
  }
  const result = ordering.makeOrdering({...input, old, levels,
    canSelect(path, original) {
      const fact = printed.get(JSON.stringify(path));
      return !fact || fact.allowed.has(original);
    },
    evidence(owner, path, kind, original, chinese, subvalues) {
    const fact = kind === "choices" && printed.get(JSON.stringify(path));
    if (!fact) return input.evidence(owner, path, kind, original, chinese, subvalues);
    if (fact.heading) return input.evidence(owner, path, kind, fact.heading, chinese, subvalues);
    // The UI can join labels for display. Only actual individual fragments and
    // their original paths may be recorded as printed evidence.
    const refs = fact.labels.map((label, i) => {
      const wrapped = !Array.isArray(fact.entry);
      const location = wrapped ? [...path,"alternatives",i] : [...path,i];
      const original = wrapped ? fact.entry.alternatives[i] : fact.entry[i];
      if (typeof original !== "string") location.push("text");
      return input.evidence(owner, location, kind, label.original, label.chinese, subvalues);
    });
    sourceRefs.set(refs[0], refs);
    return refs[0];
  }});
  if (!byAxis.size) return result;
  const option_groups = result.option_groups.map(axis => {
    const refs = sourceRefs.get(axis.source_evidence_ids[0]);
    if (refs) return {
      ...axis, original_label: null, source_evidence_ids: refs,
      options: axis.options.map((option, i) => ({...option, source_evidence_ids: [refs[i]]}))
    };
    // A priced size may carry an additional list or a local restriction.
    const options = axis.options.map(option => {
      if (!option.source_evidence_ids.some(ref => sourceRefs.has(ref))) return option;
      return {...option, source_evidence_ids: [...new Set(option.source_evidence_ids.flatMap(ref => sourceRefs.get(ref) ?? [ref]))]};
    });
    const current = byAxis.get(axis.source_ref);
    return {...axis, original_label: current ? current.heading : axis.original_label, options};
  });
  for (const axis of option_groups) {
    // A dish may narrow a group choice. Carry the group proof on the actual
    // displayed dimension so an omitted group flag cannot unlock it on retry.
    const current = byAxis.get(axis.source_ref);
    const belongs = r => r.axis === axis.source_ref ||
      (current && sameDimension(r,axis.source_ref,current.path,current));
    const refs = [...restrictions.values()].filter(belongs).map(r=>r.id);
    for (const [id,source] of releaseProofs) if (source===axis.source_ref) refs.push(id);
    if (refs.length) axis.source_evidence_ids = [...new Set([...axis.source_evidence_ids,...refs])];
  }
  return {...result, option_groups};
}
module.exports = {alternatives, makeOrdering};
