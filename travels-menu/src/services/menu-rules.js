"use strict";

const { readFileSync } = require("node:fs");
const C = require("./v15-contract");

const MENU_CONTRACT = "menu-v3";
const STREAM_PROTOCOL = "menu-stream-v3";
const TAX_BASES = ["before", "after", "unknown"];
const DIMENSIONS = 8, OPTIONS = 32, COMBINATIONS = 256, EVENT_BYTES = 64 * 1024;
const object = properties => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const list = (items, maxItems) => ({ type: "array", items, ...(maxItems === undefined ? {} : { maxItems }) });
const values = (...items) => ({ enum: items });
const nullable = schema => ({ anyOf: [schema, { type: "null" }] });
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const ref = text(128), label = text(512), line = text(2048);
const language = { original_label: label, chinese_label: nullable(label) };
const refs = list(ref, COMBINATIONS);
const option = object({ source_ref: ref, ...language });
const optionGroup = object({ source_ref: ref, ...language, overrides_ref: nullable(ref), options: { ...list(option, OPTIONS), minItems: 1 } });
const scope = object({ kind: values("all_group", "explicit_set", "unknown"), subject_refs: refs, unresolved_source_refs: refs });
const priceFact = object({
  fact_ref: ref, kind: values("absolute", "addition", "range", "unknown"),
  amount: nullable({ type: "string", pattern: "^(0|[1-9][0-9]{0,11})(\\.[0-9]{0,5}[1-9])?$" }),
  printed_currency: nullable({ type: "string", pattern: "^[A-Z]{3}$" }),
  raw_text: line, tax_basis: values(...TAX_BASES), option_refs: list(ref, DIMENSIONS), base_ref: nullable(ref),
});
const clause = object({ clause_ref: ref, kind: values("text", "price", "options"), original: line, chinese: nullable(line),
  scope, price_facts: list(priceFact), option_groups: list(optionGroup, DIMENSIONS) });
const item = object({
  source_ref: ref, original_name: label, chinese_name: nullable(label), chinese_state: values("known", "unavailable"),
  original_spec_text: nullable(line), chinese_spec_text: nullable(line), explanation: nullable(line),
  price_facts: list(priceFact), option_groups: list(optionGroup, DIMENSIONS),
  shared_applications: list(object({ clause_ref: ref, state: values("applies", "not_applies", "unknown"), raw_text: nullable(line) })),
  combination_rule: object({ kind: values("cartesian", "explicit"), tuples: list(list(ref, DIMENSIONS), COMBINATIONS) }),
});
const title = nullable(object({ original: nullable(label), chinese: nullable(label), state: values("known", "unavailable"), clauses: list(clause) }));
const currency = list(object({ code: { type: "string", pattern: "^[A-Z]{3}$" }, raw_text: line }), 32);
const section = object({ original_title: nullable(label), chinese_title: nullable(label), clauses: list(clause), items: list(item) });
const modelSchema = object({ menu_title: title, currency_evidence: currency, sections: list(section) });
const systemPrompt = `Read the supplied menu photo and return exactly one JSON object matching the schema below. Emit menu_title and currency_evidence first, then sections in reading order. Complete the titles and clauses before their items. Keep independently printed price or option clauses separate from ordinary descriptive text when the source permits it. Preserve the original language and punctuation and provide faithful Chinese translations separately. A dish's printed note belongs in original_spec_text and its translation in chinese_spec_text. Write a short, useful Chinese explanation for a reliably identified dish, distinct from printed facts. Do not assert unprinted restaurant-specific details.

Give printed price facts, currency only when supported, and the tax status stated by the menu. Report both printed prices when both exist. For a printed surcharge report its base_ref and the exact affected choices. Never calculate a tax or use another item's amount. Keep conditional or unresolvable evidence explicit. Use all_group only for clear group-wide scope, explicit_set for named objects, otherwise unknown. For separate evidence that a clause applies or does not apply to an item, report it in shared_applications with the printed basis. An independent item price does not establish the scope of a group clause.

Report ordered single-choice option groups only for choices offered by the menu. Keep same-priced alternatives. Use overrides_ref only for a printed replacement of a shared choice group. Use cartesian only when the menu clearly permits every combination, with tuples empty. Otherwise list only evidenced valid tuples, with one option per group in order. For no choices use explicit with one empty tuple. Do not turn portions, descriptive notes or conditions with undetermined choices into buttons; preserve them as text. Use unique short source, clause and fact references within the image and refer only to the printed objects they represent.

${JSON.stringify(modelSchema)}`;

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if (Object.hasOwn(descriptor, "value")) freeze(descriptor.value);
    }
    Object.freeze(value);
  }
  return value;
}

// Production entries are trusted code registrations. Adding a rule bundle
// appends an entry and retains the old normalizer module and its definition.
// Incidental edits to stream or Record wiring do not replace an existing ID.
function createBundle({ prompt, schema, normalizerVersion, normalizerFile, contract = MENU_CONTRACT, stream = STREAM_PROTOCOL }) {
  const manifest = freeze({
    contract, stream,
    prompt_digest: C.hash(prompt), schema_digest: C.hash(schema),
    normalizer_version: normalizerVersion, digest_version: "menu-canonical-v3.1",
    implementation_digest: C.hash(readFileSync(normalizerFile, "utf8")),
  });
  const properties = schema.properties;
  const sectionSchema = properties.sections.items;
  let boundNormalizer;
  return freeze({
    id: C.hash(manifest), manifest, systemPrompt: prompt, modelSchema: schema,
    item: sectionSchema.properties.items.items, title: properties.menu_title,
    currency: properties.currency_evidence, section: sectionSchema,
    // Load lazily so the normalizer can import the shared contract constants.
    get normalizer() {
      if (!boundNormalizer) {
        if (C.hash(readFileSync(normalizerFile, "utf8")) !== manifest.implementation_digest) C.fail("MENU_RULE_IMPLEMENTATION_CHANGED");
        boundNormalizer = Object.freeze(require(normalizerFile));
      }
      return boundNormalizer;
    },
  });
}

function createRegistry(entries, defaultID) {
  const bundles = new Map();
  for (const entry of entries) {
    if (bundles.has(entry.id)) C.fail("DUPLICATE_MENU_RULE_BUNDLE");
    bundles.set(entry.id, entry);
  }
  function resolveBundle(id) {
    const bundle = bundles.get(id);
    if (!bundle) C.fail("UNKNOWN_MENU_RULE_BUNDLE");
    return bundle;
  }
  resolveBundle(defaultID);
  return Object.freeze({
    resolveBundle,
    activeBundle: (env = process.env) => resolveBundle(env.MENU_ACTIVE_RULE_BUNDLE_ID ?? defaultID),
  });
}

const initial = createBundle({ prompt: systemPrompt, schema: modelSchema,
  normalizerVersion: "menu-normalize-v3.1", normalizerFile: require.resolve("./menu-normalize-v3.1") });
const v32 = createBundle({ prompt: systemPrompt, schema: modelSchema,
  normalizerVersion: "menu-normalize-v3.2", normalizerFile: require.resolve("./menu-normalize-v3.2") });
const current = createBundle({ prompt: systemPrompt, schema: modelSchema,
  normalizerVersion: "menu-normalize-v3.3", normalizerFile: require.resolve("./menu-normalize") });
const v41 = createBundle({ prompt: systemPrompt, schema: modelSchema, contract: "menu-v4", stream: "menu-stream-v4",
  normalizerVersion: "menu-normalize-v4.1", normalizerFile: require.resolve("./menu-normalize-v4") });
const v42 = createBundle({ prompt: systemPrompt, schema: modelSchema, contract: "menu-v4", stream: "menu-stream-v4",
  normalizerVersion: "menu-normalize-v4.2", normalizerFile: require.resolve("./menu-normalize-v4.2") });
const typedClausePrompt = systemPrompt.replace(
  "Keep independently printed price or option clauses separate from ordinary descriptive text when the source permits it.",
  "Use separate clauses for shared pricing, choices and descriptive notes, even on the same printed line. In a price clause, put the printed price facts together and set option_groups to []. In an options clause, record the choices and set price_facts to []. A text clause has both lists empty. When a price depends on a choice, use its option reference in the price fact."
);
const v4 = createBundle({ prompt: typedClausePrompt, schema: modelSchema, contract: "menu-v4", stream: "menu-stream-v4",
  normalizerVersion: "menu-normalize-v4.3", normalizerFile: require.resolve("./menu-normalize-v4.3") });
const priceScope = createBundle({ prompt: typedClausePrompt, schema: modelSchema, contract: "menu-v4", stream: "menu-stream-v4",
  normalizerVersion: "menu-v4-price-scope", normalizerFile: require.resolve("./menu-price-scope") });
const factContract = require("./menu-fact-contract");
function factBundle(prompt, outputFile, vocabulary, orderingFile = "menu-fact-ordering", extras = []) {
  const modules = ["menu-facts-output", "menu-fact-ordering", "menu-printed-price", "menu-projection-v5", ...extras];
  const manifest = freeze({
    contract: "menu-v5", stream: "menu-stream-v5", vocabulary,
    prompt_digest: C.hash(prompt), vocabulary_digest: C.hash(factContract.vocabulary),
    digest_version: "menu-image-projection-v5",
    modules: Object.fromEntries(modules.map(name => {
      const file = name === "menu-facts-output" ? outputFile : name === "menu-fact-ordering" ? orderingFile : name;
      return [name, C.hash(readFileSync(require.resolve("./" + file), "utf8"))];
    }))
  });
  return freeze({id:C.hash(manifest), manifest, systemPrompt:prompt});
}
const factsV50 = factBundle(factContract.systemPrompt, "menu-facts-output-v5.0", "fact-print-v1");
const factsV51 = factBundle(factContract.namePrompt, "menu-facts-output-v5.1", "fact-print-v1.1");
const facts = factBundle(factContract.namePrompt, "menu-facts-output-v5.2", "fact-print-v1.1", "menu-fact-ordering-live", ["menu-fact-light-choices"]);
// Freeze the provider request alongside the deployed reader. Existing batches keep their original ID.
const qwenReading = require("./menu-qwen-reading");
const qwenManifest = freeze({...facts.manifest, prompt_digest:C.hash(qwenReading.prompt),
  request:{image:qwenReading.imageInstruction, response_format:qwenReading.format, max_tokens:32768}});
const qwenFacts = freeze({id:C.hash(qwenManifest), manifest:qwenManifest, systemPrompt:qwenReading.prompt});
const qwenOrderReading = require("./menu-qwen-order-reading");
const qwenOrderManifest = freeze({...qwenManifest, prompt_digest:C.hash(qwenOrderReading.prompt),
  request:{...qwenManifest.request, image:qwenOrderReading.imageInstruction, thinking_budget:512}});
const qwenOrderFacts = freeze({id:C.hash(qwenOrderManifest), manifest:qwenOrderManifest, systemPrompt:qwenOrderReading.prompt});
const quickReading = require("./menu-quick-reading");
const quickV1Manifest = freeze({...qwenManifest, prompt_digest:C.hash(quickReading.legacyPrompt),
  modules:{...qwenManifest.modules,"menu-quick-output":C.hash(readFileSync(require.resolve("./menu-quick-output-v1"),"utf8"))},
  request:{...qwenManifest.request, image:quickReading.imageInstruction, response_format:quickReading.format}});
const quickFactsV1 = freeze({id:C.hash(quickV1Manifest),manifest:quickV1Manifest,systemPrompt:quickReading.legacyPrompt});
const quickManifest = freeze({...quickV1Manifest,modules:{...quickV1Manifest.modules,
  "menu-quick-output":C.hash(readFileSync(require.resolve("./menu-quick-output"),"utf8")),
  "menu-quick-stream":C.hash(readFileSync(require.resolve("./menu-quick-stream"),"utf8"))}});
const quickFactsV2 = freeze({id:C.hash(quickManifest),manifest:quickManifest,systemPrompt:quickReading.legacyPrompt});
const introManifest = freeze({...quickManifest,prompt_digest:C.hash(quickReading.prompt)});
const quickFactsV3 = freeze({id:C.hash(introManifest),manifest:introManifest,systemPrompt:quickReading.prompt});
const headingManifest = freeze({...introManifest, modules:{...introManifest.modules,
  "menu-quick-heading-price":C.hash(readFileSync(require.resolve("./menu-quick-heading-price"),"utf8"))}});
const quickFacts = freeze({id:C.hash(headingManifest),manifest:headingManifest,systemPrompt:quickReading.prompt});
const astraReading = require("./menu-astra-reading");
const astraBase = factBundle(astraReading.prompt, "menu-facts-output", "fact-print-v1.1",
  "menu-fact-ordering-live", ["menu-fact-light-choices","menu-astra-ordering"]);
const astraManifest = freeze({...astraBase.manifest,
  request:{preset:"astra_high",image:"Read the attached menu and return JSON.",max_output_tokens:32768,service_tier:"default"}});
const astraFacts = freeze({id:C.hash(astraManifest),manifest:astraManifest,systemPrompt:astraReading.prompt});
// Bind each tested provider request and reader to a new ID. Saved batches resolve
// their original bundle and do not silently switch model or image detail.
function tierBundle(base, reader, preset, model, request) {
  const manifest = freeze({...base.manifest, reader,
    modules: {...base.manifest.modules, "menu-tier-output": C.hash(readFileSync(require.resolve("./menu-tier-output"), "utf8"))},
    request: {preset, model, image: "Return JSON with title:{text,zh}, currency, and groups containing a dishes array.", ...request}});
  return freeze({id: C.hash(manifest), manifest, systemPrompt: base.systemPrompt});
}
const qualifiedTiers = new Map([
  tierBundle(quickFacts, "quick", "deepseek_flash_off", "deepseek-flash", {max_tokens: 12000}),
  tierBundle(quickFacts, "quick", "terra_off", "gpt-6.1-terra", {image_detail: "high", max_output_tokens: 12000, service_tier: "default"}),
  tierBundle(astraFacts, "advanced", "sol_high", "gpt-6.2-sol", {image_detail: "original", max_output_tokens: 32768, service_tier: "default"}),
  tierBundle(astraFacts, "advanced", "luna_low", "gpt-6-luna", {image_detail: "original", max_output_tokens: 32768, service_tier: "default"}),
  tierBundle(astraFacts, "advanced", "qwen_max_low", "qwen4-max", {max_completion_tokens: 16384}),
].map(bundle => [bundle.manifest.request.preset, bundle]));
const tierIDs = new Set([...qualifiedTiers.values()].map(bundle => bundle.id));
function initialFactBundle(preset) {
  if (qualifiedTiers.has(preset)) return qualifiedTiers.get(preset);
  if (preset === "qwen_flash_off") return quickFacts;
  if (preset === "astra_high") return astraFacts;
  return facts;
}
const isFactBundle = id => tierIDs.has(id) || id === astraFacts.id || id === quickFacts.id || id === quickFactsV3.id || id === quickFactsV2.id || id === quickFactsV1.id || id === qwenOrderFacts.id || id === qwenFacts.id || id === facts.id || id === factsV51.id || id === factsV50.id;
const registry = createRegistry([initial, v32, current, v41, v42, v4, priceScope, factsV50, factsV51, facts, qwenFacts, qwenOrderFacts, quickFactsV1, quickFactsV2, quickFactsV3, quickFacts, astraFacts, ...qualifiedTiers.values()], current.id);
const isV4Bundle = id => id === v41.id || id === v42.id || id === v4.id || id === priceScope.id;
const supported = v => v === MENU_CONTRACT || v === "menu-v4" || v === "menu-v5";
const protocolFor = id => registry.resolveBundle(id).manifest;


const isBundleID = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

module.exports = { initialFactBundle, astraFacts, quickFacts, quickFactsV3, quickFactsV2, quickFactsV1, qwenOrderFacts, qwenFacts, facts, factsV51, factsV50, isFactBundle, priceScope, v4, v42, v41, isV4Bundle, supported, protocolFor, isBundleID, MENU_CONTRACT, STREAM_PROTOCOL, DIMENSIONS, OPTIONS, COMBINATIONS, EVENT_BYTES,
  initial, createBundle, createRegistry, registry, ...registry };
