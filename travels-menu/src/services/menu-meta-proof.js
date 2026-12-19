"use strict";
const C = require("./v15-contract");
const M = require("./menu-contract");

// Content is hashed at the trusted stream boundary; only this digest is stored.
function digest(context, eventSeq, title) {
  const keys = ["menu_id", "call_id", "image_id", "input_sha256", "preset_id",
    "result_generation_id", "prompt_version_id", "system_prompt_version"];
  return C.hash({ schema: "menu-title-meta-proof-v2",
    ...Object.fromEntries(keys.map(key => [key, context[key]])),
    event_seq: eventSeq, menu_title: title });
}

function observation(raw) {
  if (raw == null) return { schema: "menu-call-observation-v2", metadata: null, relay_terminal: null };
  const value = C.json(raw);
  if (value.schema !== "menu-call-observation-v2") C.fail("MENU_META_PROOF_CONFLICT", 409);
  return value;
}

function merge(raw, eventSeq, hash) {
  if (!Number.isSafeInteger(eventSeq) || eventSeq < 1 || !/^[a-f0-9]{64}$/.test(hash || "")) {
    C.fail("INVALID_MENU_META_PROOF", 422);
  }
  const value = observation(raw);
  const metadata = { schema: "menu-title-meta-proof-v2", event_seq: eventSeq, digest: hash };
  if (value.metadata && C.canonical(value.metadata) !== C.canonical(metadata)) {
    C.fail("MENU_META_PROOF_CONFLICT", 409);
  }
  return { ...value, metadata };
}

function audited(raw, version) {
  if (!raw) return false;
  const value = C.json(raw);
  // Metadata never substitutes for the independent Relay terminal audit.
  return (M.isV2(version) || isHash(version)) ? !!value.relay_terminal?.digest : !!value.digest;
}


const isHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const badV3 = () => C.fail("MENU_V3_PROOF_MISMATCH", 409);
function observationV3(raw) {
  if (raw == null) return { schema: "menu-call-observation-v3", metadata: null, context_proofs: [], final_frontier: null, relay_terminal: null };
  const value = C.json(raw);
  if (value.schema !== "menu-call-observation-v3" || !Array.isArray(value.context_proofs)) badV3();
  return value;
}
function bindV3(batch, call, ctx) {
  if (!call.dispatch_claimed || !isHash(batch.system_prompt_version) ||
      ["menu_id", "preset_id", "result_generation_id", "prompt_version_id", "system_prompt_version"].some(k => batch[k] !== ctx[k]) ||
      call.id !== ctx.call_id || call.image_id !== ctx.image_id || call.input_sha256 !== ctx.input_sha256) badV3();
}
function metadataDigestV3(ctx, seq, title, currency) {
  const { menu_id, call_id, image_id, input_sha256, preset_id, result_generation_id, prompt_version_id, system_prompt_version } = ctx;
  const anchor = title ? [title.context.context_id, title.context.core_digest, title.context.initial_display_digest] : null;
  return C.hash(["menu-meta-proof-v3", menu_id, call_id, image_id, input_sha256, preset_id, result_generation_id,
    prompt_version_id, system_prompt_version, seq, anchor, currency]);
}
function contextProofV3(ctx, seq, value, presentation = value.presentation) {
  const source = presentation.provenance;
  if (source.core_digest !== value.core_digest || source.call_id !== ctx.call_id ||
      source.event_seq !== seq || source.system_prompt_version !== ctx.system_prompt_version ||
      presentation.digest !== M.presentationDigestV3(presentation) ||
      (presentation.revision === 0 && value.initial_display_digest !== presentation.digest)) badV3();
  return {
    context_id: value.context_id, core_digest: value.core_digest, revision: presentation.revision,
    previous_digest: presentation.previous_digest, digest: presentation.digest, event_seq: seq,
    retry_baseline_digest: source.retry_baseline_digest,
  };
}
function proofFieldsV3(event, ctx) {
  if (event.type === "meta.complete") {
    const title = event.menu_title;
    if (title) M.validateContextV3(title, ctx, [], true);
    return { metadata: { event_seq: event.event_seq,
      digest: metadataDigestV3(ctx, event.event_seq, title, event.currency_evidence) },
    proofs: title ? [contextProofV3(ctx, event.event_seq, title.context)] : [] };
  }
  if (event.type === "context.display") return { metadata: null, proofs: [contextProofV3(ctx, event.event_seq, event)] };
  if (event.type !== "item.complete") return { metadata: null, proofs: [] };
  const { group, item } = event;
  const g = group.context;
  M.validateItemV3({ ...item, selections: [] }, ctx.image_id, ctx.preset_id, ctx.result_generation_id);
  if (item.provenance.event_seq !== event.event_seq || item.provenance.call_id !== ctx.call_id ||
      item.provenance.prompt_version_id !== ctx.prompt_version_id || item.provenance.system_prompt_version !== ctx.system_prompt_version ||
      item.group_id !== group.group_id || group.group_id !== g.context_id ||
      group.group_id !== M.groupID(ctx.image_id, ctx.preset_id, ctx.result_generation_id, group.origin) ||
      g.core_digest !== M.contextCoreDigestV3(ctx, group, g) || item.group_anchor.core_digest !== g.core_digest ||
      item.group_anchor.initial_display_digest !== g.initial_display_digest) badV3();
  const proofs = [];
  if (group.origin.call_id === ctx.call_id && group.origin.event_seq === event.event_seq) {
    M.validateContextV3(group, ctx, [item], false);
    proofs.push(contextProofV3(ctx, event.event_seq, g));
  }
  if (!Array.isArray(event.context_updates)) badV3();
  proofs.push(...event.context_updates.map(update => contextProofV3(ctx, event.event_seq, update)));
  return { metadata: null, proofs };
}
function checkProofV3(proof) {
  if (!["context_id", "core_digest", "digest"].every(k => isHash(proof[k])) ||
      !Number.isSafeInteger(proof.revision) || proof.revision < 0 || !Number.isSafeInteger(proof.event_seq) || proof.event_seq < 1 ||
      !(proof.revision === 0 ? proof.previous_digest === null && proof.retry_baseline_digest === null : isHash(proof.previous_digest)) ||
      !(proof.retry_baseline_digest === null || isHash(proof.retry_baseline_digest))) badV3();
  M.shape(proof, ["context_id", "core_digest", "revision", "previous_digest", "digest", "event_seq", "retry_baseline_digest"]);
}
function retryObservationV3(baseline) {
  return { ...observationV3(null), retry_anchor: {
    digest: baseline.digest,
    ...(baseline.issues ? {issues:baseline.issues.filter(i => !i.resolution).map(i => ({
      issue_id:i.issue_id,field:i.target.field,readonly_digest:baseline.items.find(row => row.dish_id === i.target.dish_id)?.provenance.readonly_item_digest ?? null
    }))} : {}),
    contexts: [baseline.menu_title, ...baseline.groups].filter(Boolean).map(({ context }) => ({
      context_id: context.context_id, core_digest: context.core_digest, digest: context.presentation.digest,
      revision: context.presentation.revision, call_id: context.presentation.provenance.call_id,
    })),
  } };
}
function mergeV3(raw, metadata, proofs, verifyOnly = false) {
  const container = structuredClone(observationV3(raw));
  if (metadata !== null) {
    M.shape(metadata, ["event_seq", "digest"]);
    if (!Number.isSafeInteger(metadata.event_seq) || metadata.event_seq < 1 || !isHash(metadata.digest) ||
        ((verifyOnly || container.relay_terminal || container.final_frontier) && !container.metadata) ||
        (container.metadata && C.canonical(container.metadata) !== C.canonical(metadata))) badV3();
    container.metadata = metadata;
  }
  for (const proof of proofs) {
    checkProofV3(proof);
    const same = container.context_proofs.find(p => p.context_id === proof.context_id && p.revision === proof.revision);
    if (same) {
      if (C.canonical(same) !== C.canonical(proof)) badV3();
      continue;
    }
    if (verifyOnly || container.relay_terminal || container.final_frontier) badV3();
    const local = container.context_proofs.findLast(p => p.context_id === proof.context_id);
    const anchor = container.retry_anchor?.contexts.find(p => p.context_id === proof.context_id);
    const parent = local ?? anchor;
    if (proof.retry_baseline_digest !== (anchor ? container.retry_anchor.digest : null) ||
        (parent ? proof.revision !== parent.revision + 1 || proof.previous_digest !== parent.digest ||
          proof.core_digest !== parent.core_digest || (local && proof.event_seq <= local.event_seq) : proof.revision !== 0)) badV3();
    container.context_proofs.push(proof);
  }
  return container;
}
function checkFrontierV3(ctx, frontier) {
  M.shape(frontier, ["entries", "digest"]);
  if (!Array.isArray(frontier.entries) || !isHash(frontier.digest)) badV3();
  let prior = "";
  for (const e of frontier.entries) {
    M.shape(e, ["context_id", "digest", "revision"]);
    if (!isHash(e.context_id) || e.context_id <= prior || !isHash(e.digest) || !Number.isSafeInteger(e.revision) || e.revision < 0) badV3();
    prior = e.context_id;
  }
  const digest = C.hash(["menu-context-frontier-v3", ctx.image_id, ctx.preset_id, ctx.result_generation_id, frontier.entries]);
  if (digest !== frontier.digest) badV3();
}
function acceptFrontierV3(raw, ctx, frontier) {
  const value = structuredClone(observationV3(raw));
  if (frontier === null) {
    if (value.final_frontier !== null) badV3();
    return value;
  }
  checkFrontierV3(ctx, frontier);
  if (value.final_frontier !== null && C.canonical(value.final_frontier) !== C.canonical(frontier)) badV3();
  const heads = new Map();
  for (const { context_id, revision, digest } of [...(value.retry_anchor?.contexts ?? []), ...value.context_proofs]) {
    heads.set(context_id, { context_id, revision, digest });
  }
  if (heads.size !== frontier.entries.length ||
      !frontier.entries.every(e => C.canonical(heads.get(e.context_id) ?? null) === C.canonical(e))) badV3();
  value.final_frontier = frontier;
  return value;
}

function mergeIssue(raw,ctx,event,verifyOnly=false) {
  if (require("./menu-rules").protocolFor(ctx.system_prompt_version).contract !== "menu-v4") badV3();
  const issues = require("./menu-issues");
  if (event.type === "issue.resolved" || event.kind === "repair") {
    const obs = observationV3(raw), r = event.resolution;
    const anchor = obs.retry_anchor?.issues?.find(i => i.issue_id === event.issue_id);
    if (!r || !anchor || r.event_seq !== event.event_seq || anchor.field !== r.field || anchor.readonly_digest !== r.readonly_digest ||
        obs.retry_anchor.digest !== r.baseline_digest) badV3();
    return issues.merge(obs,issues.resolutionProof(event.issue_id,r,ctx),verifyOnly,"issue_repairs");
  }
  if (event.issue?.provenance?.event_seq !== event.event_seq) badV3();
  return issues.merge(observationV3(raw),issues.proof(event.issue,ctx),verifyOnly);
}
module.exports = { mergeIssue, digest, observation, merge, audited, observationV3, bindV3, metadataDigestV3,
  contextProofV3, proofFieldsV3, retryObservationV3, mergeV3, checkFrontierV3, acceptFrontierV3 };
